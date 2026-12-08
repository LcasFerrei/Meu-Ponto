// Vercel serverless function: assinatura mensal pelo Mercado Pago (API de "preapproval").
//
// Variáveis de ambiente (Vercel → Settings → Environment Variables):
//   MP_ACCESS_TOKEN  obrigatória. Access Token de produção (APP_USR-...) ou de teste (TEST-...)
//                    em mercadopago.com.br/developers → Suas integrações → Credenciais.
//   MP_PRICE         opcional, valor mensal em reais (padrão 14.99).
//   SUPABASE_SERVICE_ROLE_KEY  obrigatória para liberar quem paga: grava a situação da assinatura
//                    na tabela public.assinaturas (Supabase → Project Settings → API Keys → secret).
//
// O navegador manda o token de sessão do Supabase; aqui confirmamos quem é o usuário e
// só mexemos em assinaturas cujo external_reference é o id dele. O id da assinatura fica
// em user_metadata.mp_preapproval_id (gravado pelo app), mas nunca é confiado sem essa checagem.
//
//   GET  /api/assinatura                      → { configured, price, subscription, payments, acesso }
//   POST /api/assinatura { action:'checkout' } → { init_point }  (página de pagamento do Mercado Pago)
//   POST /api/assinatura { action:'cancel' }   → { subscription }

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://swjswlooxolztpuziwln.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_ibV7XHO7F3XmnNgHmzNRkA_qhgzLHHR';
const MP = 'https://api.mercadopago.com';
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function getUser(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) throw new HttpError(401, 'Faça login de novo.');
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_KEY, Authorization: auth } });
  if (!r.ok) throw new HttpError(401, 'Sua sessão expirou. Faça login de novo.');
  return r.json();
}

async function mp(path, token, options = {}) {
  const r = await fetch(MP + path, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new HttpError(r.status === 404 ? 404 : 502, data.message || `Mercado Pago respondeu ${r.status}`);
    err.mp = data;
    throw err;
  }
  return data;
}

// Assinatura mais recente do usuário: a do id salvo na conta, ou a última criada para ele.
async function findSubscription(user, token) {
  const mine = (s) => s && s.external_reference === user.id;
  const savedId = user.user_metadata && user.user_metadata.mp_preapproval_id;
  if (savedId && /^[\w-]+$/.test(savedId)) {
    try {
      const s = await mp(`/preapproval/${savedId}`, token);
      if (mine(s)) return s;
    } catch (e) { if (e.status !== 404) throw e; }
  }
  const found = await mp(`/preapproval/search?payer_email=${encodeURIComponent(user.email)}&limit=50`, token);
  const list = (found.results || []).filter(mine)
    .sort((a, b) => String(b.date_created).localeCompare(String(a.date_created)));
  return list.find((s) => s.status === 'authorized' || s.status === 'paused') || list[0] || null;
}

function publicSubscription(s) {
  if (!s) return null;
  return {
    id: s.id,
    status: s.status, // pending | authorized | paused | cancelled
    amount: s.auto_recurring && s.auto_recurring.transaction_amount,
    start_date: s.auto_recurring && s.auto_recurring.start_date,
    next_payment_date: s.next_payment_date || null,
    date_created: s.date_created,
    last_modified: s.last_modified,
    init_point: s.status === 'pending' ? s.init_point : null,
  };
}

// Situação de acesso calculada pelo banco (teste de 7 dias, vitalício ou assinatura).
async function getAccess(req) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/meu_acesso`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: req.headers.authorization, 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!r.ok) return null; // script SQL ainda não rodado: o app não bloqueia ninguém
  return r.json();
}

// Grava no banco o que o Mercado Pago diz (só o servidor pode escrever nessa tabela).
async function syncSubscription(user, sub, payments) {
  if (!SERVICE_KEY || !sub) return;
  const paid = payments.filter((p) => ['approved', 'authorized', 'processed'].includes(p.status) && p.date);
  let pagoAte = null;
  if (paid.length) {
    const last = new Date(paid.map((p) => p.date).sort().pop());
    last.setMonth(last.getMonth() + 1);
    last.setDate(last.getDate() + 2); // folga para a próxima cobrança ser processada
    pagoAte = last.toISOString();
  }
  const r = await fetch(`${SUPABASE_URL}/rest/v1/assinaturas?on_conflict=user_id`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({ user_id: user.id, status: sub.status, mp_preapproval_id: sub.id, pago_ate: pagoAte, atualizado_em: new Date().toISOString() }),
  });
  if (!r.ok) console.error('assinatura: falha ao gravar no Supabase', r.status, await r.text().catch(() => ''));
}

async function listPayments(sub, token) {
  if (!sub) return [];
  try {
    const r = await mp(`/authorized_payments/search?preapproval_id=${encodeURIComponent(sub.id)}&limit=24`, token);
    return (r.results || []).map((p) => ({
      id: p.id,
      date: p.debit_date || p.date_created,
      amount: p.transaction_amount,
      status: (p.payment && p.payment.status) || p.status, // approved | rejected | pending | scheduled ...
      status_detail: (p.payment && p.payment.status_detail) || null,
    })).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  } catch (e) {
    return []; // o histórico é um extra: não impede mostrar a assinatura
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const token = process.env.MP_ACCESS_TOKEN;
  const price = Number(process.env.MP_PRICE || 14.99);
  try {
    if (req.method !== 'GET' && req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
    const user = await getUser(req);
    if (!token) {
      if (req.method === 'POST') throw new HttpError(503, 'Os pagamentos ainda não foram ativados.');
      res.status(200).json({ configured: false, price, subscription: null, payments: [], acesso: await getAccess(req) });
      return;
    }

    if (req.method === 'GET') {
      let sub = null, payments = [];
      try {
        sub = await findSubscription(user, token);
        payments = await listPayments(sub, token);
        await syncSubscription(user, sub, payments);
      } catch (e) {
        console.error('assinatura: Mercado Pago indisponível', e.message);
      }
      res.status(200).json({ configured: true, price, subscription: publicSubscription(sub), payments, acesso: await getAccess(req) });
      return;
    }

    const { action } = req.body || {};
    if (action === 'checkout') {
      const current = await findSubscription(user, token);
      if (current && (current.status === 'authorized' || current.status === 'paused')) {
        throw new HttpError(409, 'Você já tem uma assinatura ativa.');
      }
      if (current && current.status === 'pending' && current.init_point) {
        res.status(200).json({ id: current.id, init_point: current.init_point });
        return;
      }
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const created = await mp('/preapproval', token, {
        method: 'POST',
        body: JSON.stringify({
          reason: 'Meu Banco de Horas — assinatura mensal',
          external_reference: user.id,
          payer_email: user.email,
          back_url: `https://${host}/app#assinatura`,
          status: 'pending',
          auto_recurring: { frequency: 1, frequency_type: 'months', transaction_amount: price, currency_id: 'BRL' },
        }),
      });
      res.status(200).json({ id: created.id, init_point: created.init_point });
      return;
    }

    if (action === 'cancel') {
      const current = await findSubscription(user, token);
      if (!current || current.status === 'cancelled') throw new HttpError(404, 'Nenhuma assinatura ativa para cancelar.');
      const updated = await mp(`/preapproval/${current.id}`, token, { method: 'PUT', body: JSON.stringify({ status: 'cancelled' }) });
      await syncSubscription(user, updated, await listPayments(updated, token)); // o mês já pago continua valendo
      res.status(200).json({ subscription: publicSubscription(updated) });
      return;
    }

    throw new HttpError(400, 'Ação desconhecida.');
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error('assinatura:', e.message, e.mp || '');
    res.status(status).json({ error: e.message || 'Erro inesperado.' });
  }
}
