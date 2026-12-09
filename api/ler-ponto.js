// Vercel serverless function: lê a foto do comprovante de UMA batida com o Gemini.
// A chave fica só no servidor (GEMINI_API_KEY nas Environment Variables da Vercel).
//
// Corpo: { tipo: 'entrada' | 'saidaAlmoco' | 'voltaAlmoco' | 'saida', mimeType, imageBase64 }
// Resposta: { text } — o JSON {"data","horario"} devolvido pela IA.
//
// A pergunta para a IA é montada AQUI, a partir do tipo da batida: o navegador não manda
// texto livre, para ninguém usar a chave como um chat de uso geral.

import { autorizarIa } from './_acesso-ia.js';

const LABELS = { entrada: 'Entrada', saidaAlmoco: 'Saída almoço', voltaAlmoco: 'Volta almoço', saida: 'Saída' };
const MIME_OK = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const MAX_BASE64 = 4_000_000; // ~3 MB de imagem; o app já comprime antes de enviar

function buildPrompt(label) {
  return `Você está vendo a foto de um comprovante de registro de ponto, referente a uma única batida do tipo "${label}".
O comprovante pode ser:
(a) uma folha manuscrita, ou
(b) um comprovante impresso de relógio ponto eletrônico (REP), tipo cupom térmico, com linhas como "CNPJ", "PIS", "NSR". A data e a hora da batida aparecem logo depois de uma única letra maiúscula isolada (a letra varia conforme o modelo do relógio — pode ser "D", "A", "V", entre outras), no formato "[LETRA] DD/MM/AA HH:MM" (ex: "D 16/07/26 07:02" ou "A 21/07/26 06:56" significam, respectivamente, dia 16/07/2026 às 07:02 e dia 21/07/2026 às 06:56). Essa letra e a data/hora podem estar na própria linha do PIS (ex: "PIS 020208058855 A 21/07/26 06:56") ou em uma linha separada. Ignore nome, CNPJ, PIS, NSR e códigos hash — o que importa é só a data e a hora que vêm logo após essa letra isolada.

Se houver mais de um comprovante/batida visível na mesma foto, escolha o que corresponde ao tipo pedido ("${label}"): batidas de entrada costumam ser mais cedo no dia, batidas de saída mais tarde.

Extraia:
- data (formato AAAA-MM-DD; se o ano vier com 2 dígitos, ex: "26", converta para 20XX, ex: 2026; se nenhuma data estiver visível, use null)
- horario (o horário desta batida "${label}", formato HH:MM em 24h)

Se estiver ilegível ou ausente, retorne null.
Responda APENAS com um JSON válido, sem markdown, sem crases, sem texto antes ou depois. Formato exato:
{"data":"AAAA-MM-DD ou null","horario":"HH:MM ou null"}`;
}

function extractGeminiText(data) {
  if (typeof data.output_text === 'string' && data.output_text) return data.output_text;
  if (Array.isArray(data.steps)) {
    for (const step of data.steps) {
      const block = (step.content || []).find(c => c.type === 'text' && c.text);
      if (block) return block.text;
    }
  }
  const part = data.candidates?.[0]?.content?.parts?.find(p => typeof p.text === 'string');
  return part ? part.text : '';
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const { tipo, mimeType, imageBase64 } = req.body || {};
  const label = LABELS[tipo];
  if (!label) {
    res.status(400).json({ error: 'Tipo de batida inválido.' });
    return;
  }
  if (typeof imageBase64 !== 'string' || !imageBase64 || imageBase64.length > MAX_BASE64) {
    res.status(400).json({ error: 'Envie uma foto de até 3 MB.' });
    return;
  }
  const mime = MIME_OK.has(mimeType) ? mimeType : 'image/jpeg';

  // Só depois de validar o pedido, para um pedido inválido não gastar o limite do dia.
  const denied = await autorizarIa(req, 'foto');
  if (denied) {
    res.status(denied.status).json({ error: denied.error });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    res.status(500).json({ error: 'A leitura por IA ainda não foi configurada no servidor.' });
    return;
  }

  try {
    const geminiRes = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        model: 'gemini-3.5-flash',
        input: [
          { type: 'text', text: buildPrompt(label) },
          { type: 'image', data: imageBase64, mime_type: mime },
        ],
      }),
    });
    const data = await geminiRes.json().catch(() => ({}));
    if (!geminiRes.ok) {
      console.error('ler-ponto: Gemini respondeu', geminiRes.status, data.error && data.error.message);
      res.status(502).json({ error: 'A leitura por IA falhou. Tente de novo ou digite o horário.' });
      return;
    }
    res.status(200).json({ text: extractGeminiText(data) });
  } catch (err) {
    console.error('ler-ponto: falha ao chamar o Gemini', err);
    res.status(502).json({ error: 'A leitura por IA falhou. Tente de novo ou digite o horário.' });
  }
}
