// Vercel serverless function: lê a foto da batida usando a API do Gemini
// (tier gratuito). A chave nunca deve ir pro código do navegador — configure
// GEMINI_API_KEY nas Environment Variables do projeto no dashboard do Vercel.
function extractGeminiText(data) {
  if (typeof data.output_text === 'string' && data.output_text) return data.output_text;
  if (Array.isArray(data.steps)) {
    for (const step of data.steps) {
      const block = (step.content || []).find(c => c.type === 'text' && c.text);
      if (block) return block.text;
    }
  }
  const part = data.candidates?.[0]?.content?.parts?.find(p => typeof p.text === 'string');
  if (part) return part.text;
  return '';
}

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://swjswlooxolztpuziwln.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_ibV7XHO7F3XmnNgHmzNRkA_qhgzLHHR';

// Só quem está logado e tem acesso (teste, assinatura ou vitalício) usa a leitura por IA.
async function checkAccess(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return { status: 401, error: 'Faça login de novo para ler a foto.' };
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/meu_acesso`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: auth, 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (r.status === 401 || r.status === 403) return { status: 401, error: 'Sua sessão expirou. Faça login de novo.' };
  if (r.ok) {
    const acesso = await r.json();
    if (acesso && acesso.tem === false) return { status: 402, error: 'Seu teste grátis terminou. Assine para continuar usando a leitura por foto.' };
  }
  return null;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const denied = await checkAccess(req);
  if (denied) {
    res.status(denied.status).json({ error: denied.error });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    res.status(500).json({ error: 'GEMINI_API_KEY não configurada no servidor.' });
    return;
  }

  const { mimeType, imageBase64, prompt } = req.body || {};
  if (!imageBase64 || !prompt) {
    res.status(400).json({ error: 'Faltam imageBase64 ou prompt no corpo da requisição.' });
    return;
  }

  try {
    const geminiRes = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        model: 'gemini-3.5-flash',
        input: [
          { type: 'text', text: prompt },
          { type: 'image', data: imageBase64, mime_type: mimeType || 'image/jpeg' },
        ],
      }),
    });

    const data = await geminiRes.json();
    if (!geminiRes.ok) {
      res.status(geminiRes.status).json({ error: data.error?.message || 'Erro na API do Gemini', details: data });
      return;
    }

    const extractedText = extractGeminiText(data);
    // Inclui a resposta bruta temporariamente para diagnóstico — remover depois de confirmar o formato.
    res.status(200).json({ text: extractedText, raw: data });
  } catch (err) {
    res.status(500).json({ error: 'Falha ao chamar a API do Gemini', details: String(err) });
  }
}
