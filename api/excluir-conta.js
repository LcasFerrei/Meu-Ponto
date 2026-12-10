// Vercel serverless function: exclui a conta do usuário e todos os dados dele (LGPD, art. 18).
//
//   POST /api/excluir-conta  (Authorization: Bearer <token de sessão do Supabase>)
//
// Ordem, para nunca apagar a conta deixando uma cobrança ativa:
//   1. cancela no Mercado Pago toda assinatura dele que ainda possa cobrar (se der erro, para aqui);
//   2. apaga as fotos e os anexos do Storage (pasta <id do usuário>/ no bucket "fotos");
//   3. apaga o usuário no Supabase Auth. As tabelas kv_store, backups, assinaturas e uso_ia
//      têm "on delete cascade", então os registros, os backups e o resto saem junto.
//
// Precisa de SUPABASE_SERVICE_ROLE_KEY (Vercel → Environment Variables). MP_ACCESS_TOKEN é usado se existir.

import { HttpError, getUser, mp, openSubscriptions } from './_mercadopago.js';

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://swjswlooxolztpuziwln.supabase.co';
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const BUCKET = 'fotos';

const admin = (extra = {}) => ({ apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, ...extra });

// Lista recursiva dos arquivos de uma pasta do Storage.
async function listFiles(folder) {
  const files = [];
  for (let offset = 0; ; offset += 1000) {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/list/${BUCKET}`, {
      method: 'POST',
      headers: admin({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefix: folder, limit: 1000, offset }),
    });
    if (!r.ok) throw new Error(`Storage list ${r.status}: ${await r.text().catch(() => '')}`);
    const items = await r.json();
    for (const it of items) {
      const path = `${folder}/${it.name}`;
      if (it.id) files.push(path);
      else files.push(...await listFiles(path)); // pasta
    }
    if (items.length < 1000) return files;
  }
}

async function deleteFiles(paths) {
  for (let i = 0; i < paths.length; i += 500) {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}`, {
      method: 'DELETE',
      headers: admin({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefixes: paths.slice(i, i + 500) }),
    });
    if (!r.ok) throw new Error(`Storage delete ${r.status}: ${await r.text().catch(() => '')}`);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
    if (!SERVICE_KEY) throw new HttpError(503, 'A exclusão de conta ainda não foi ativada no servidor. Fale com o suporte.');
    const user = await getUser(req);
    if (!user || !/^[0-9a-f-]{36}$/i.test(user.id || '')) throw new HttpError(401, 'Faça login de novo.');

    // 1. Mercado Pago: cancela antes de qualquer outra coisa
    const token = process.env.MP_ACCESS_TOKEN;
    let canceladas = 0;
    if (token) {
      let abertas;
      try {
        abertas = await openSubscriptions(user, token);
      } catch (e) {
        console.error('excluir-conta: Mercado Pago indisponível', e.message);
        throw new HttpError(502, 'Não conseguimos falar com o Mercado Pago para cancelar sua assinatura. Nada foi apagado. Tente de novo em alguns minutos.');
      }
      for (const s of abertas) {
        try {
          await mp(`/preapproval/${s.id}`, token, { method: 'PUT', body: JSON.stringify({ status: 'cancelled' }) });
          canceladas++;
        } catch (e) {
          console.error('excluir-conta: falha ao cancelar', s.id, e.message);
          throw new HttpError(502, 'Não conseguimos cancelar sua assinatura no Mercado Pago. Nada foi apagado. Tente de novo em alguns minutos.');
        }
      }
    }

    // 2. Fotos e anexos
    try {
      await deleteFiles(await listFiles(user.id));
    } catch (e) {
      console.error('excluir-conta: falha no Storage', e.message);
      throw new HttpError(502, 'Não conseguimos apagar suas fotos agora. Sua conta continua ativa. Tente de novo em alguns minutos.');
    }

    // 3. Conta (e, por cascata, registros, backups, assinatura e uso da IA)
    const r = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${user.id}`, { method: 'DELETE', headers: admin() });
    if (!r.ok && r.status !== 404) {
      console.error('excluir-conta: falha ao apagar usuário', r.status, await r.text().catch(() => ''));
      throw new HttpError(502, 'Suas fotos foram apagadas, mas não conseguimos excluir a conta agora. Tente de novo em alguns minutos.');
    }

    res.status(200).json({ ok: true, assinaturasCanceladas: canceladas });
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500 && !e.status) console.error('excluir-conta', e);
    res.status(status).json({ error: e.status ? e.message : 'Erro inesperado. Tente de novo.' });
  }
}
