// Compartilhado pelas rotas de IA (/api/ler-ponto e /api/ler-folha).
// Arquivos que começam com "_" não viram rota na Vercel.
//
// Chama public.usar_ia(tipo) no Supabase com o token do usuário: confere se a conta tem
// acesso (teste, assinatura ou vitalício), soma o uso do dia e aplica o limite diário.
// Se não der para confirmar (banco fora do ar, função ainda não criada), NEGA.

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://swjswlooxolztpuziwln.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_ibV7XHO7F3XmnNgHmzNRkA_qhgzLHHR';

const NOMES = { foto: 'leituras de foto', folha: 'importações de folha' };

// Devolve null quando pode seguir, ou { status, error } para responder ao navegador.
export async function autorizarIa(req, tipo) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return { status: 401, error: 'Faça login de novo para usar a leitura por IA.' };

  let r;
  try {
    r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/usar_ia`, {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_tipo: tipo }),
    });
  } catch (e) {
    console.error('usar_ia: sem conexão com o Supabase', e);
    return { status: 503, error: 'Não foi possível verificar seu acesso agora. Tente de novo em instantes.' };
  }

  if (r.status === 401 || r.status === 403) return { status: 401, error: 'Sua sessão expirou. Faça login de novo.' };
  if (!r.ok) {
    console.error('usar_ia: Supabase respondeu', r.status, await r.text().catch(() => ''));
    return { status: 503, error: 'Não foi possível verificar seu acesso agora. Tente de novo em instantes.' };
  }

  const uso = await r.json().catch(() => null);
  if (!uso || uso.permitido !== true) {
    if (uso && uso.motivo === 'sem_acesso') {
      return { status: 402, error: 'Seu teste grátis terminou. Assine para continuar usando a leitura por IA.' };
    }
    if (uso && uso.motivo === 'limite') {
      return { status: 429, error: `Você chegou ao limite de ${uso.limite} ${NOMES[tipo]} por dia. Amanhã libera de novo.` };
    }
    return { status: 503, error: 'Não foi possível verificar seu acesso agora. Tente de novo em instantes.' };
  }
  return null;
}
