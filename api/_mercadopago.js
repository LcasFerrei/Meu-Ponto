// Compartilhado por /api/assinatura e /api/excluir-conta. Arquivos que começam com "_" não viram rota na Vercel.

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://swjswlooxolztpuziwln.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_ibV7XHO7F3XmnNgHmzNRkA_qhgzLHHR';
const MP = 'https://api.mercadopago.com';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Usuário dono do token de sessão que o navegador mandou.
export async function getUser(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) throw new HttpError(401, 'Faça login de novo.');
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_KEY, Authorization: auth } });
  if (!r.ok) throw new HttpError(401, 'Sua sessão expirou. Faça login de novo.');
  return r.json();
}

export async function mp(path, token, options = {}) {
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
export async function findSubscription(user, token) {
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

// Todas as assinaturas do usuário que ainda podem gerar cobrança.
export async function openSubscriptions(user, token) {
  const found = await mp(`/preapproval/search?payer_email=${encodeURIComponent(user.email)}&limit=50`, token);
  const list = (found.results || []).filter((s) => s.external_reference === user.id);
  const savedId = user.user_metadata && user.user_metadata.mp_preapproval_id;
  if (savedId && /^[\w-]+$/.test(savedId) && !list.some((s) => s.id === savedId)) {
    try {
      const s = await mp(`/preapproval/${savedId}`, token);
      if (s.external_reference === user.id) list.push(s);
    } catch (e) { if (e.status !== 404) throw e; }
  }
  return list.filter((s) => s.status !== 'cancelled');
}
