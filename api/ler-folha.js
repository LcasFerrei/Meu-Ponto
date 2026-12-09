// Vercel serverless function: lê uma folha / cartão de ponto inteiro (várias páginas)
// e devolve as marcações de cada dia em JSON. Usa o Gemini, como /api/ler-ponto.
//
// Corpo: { pages: [{ mimeType, data }], text?: string }
//   pages: imagens (JPEG/PNG em base64) de cada página. PDFs são convertidos em
//          imagens no navegador antes de enviar.
//   text:  texto extraído do PDF, quando houver (ajuda a IA a não errar dígitos).

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://swjswlooxolztpuziwln.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_ibV7XHO7F3XmnNgHmzNRkA_qhgzLHHR';
const MAX_PAGES = 8;

async function checkAccess(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return { status: 401, error: 'Faça login de novo para importar a folha.' };
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/meu_acesso`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: auth, 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (r.status === 401 || r.status === 403) return { status: 401, error: 'Sua sessão expirou. Faça login de novo.' };
  if (r.ok) {
    const acesso = await r.json();
    if (acesso && acesso.tem === false) return { status: 402, error: 'Seu teste grátis terminou. Assine para importar folhas de ponto.' };
  }
  return null;
}

const PROMPT = `Você vai ler uma FOLHA DE PONTO (também chamada de cartão de ponto, espelho de ponto ou relatório de frequência) de um funcionário brasileiro. Ela pode ter várias páginas e o layout muda de empresa para empresa e de sistema para sistema (New Ponto, Senior, TOTVS/Protheus, Secullum, Tangerino, Pontomais, Ahgora, planilhas, documentos escaneados ou fotografados etc.). Leia TODAS as páginas e TODAS as linhas de dias.

Devolva SOMENTE um JSON válido, sem texto antes ou depois e sem crases, neste formato:
{
  "funcionario": "nome ou null",
  "empresa": "nome ou null",
  "periodo": { "inicio": "AAAA-MM-DD ou null", "fim": "AAAA-MM-DD ou null" },
  "saldo_banco_documento": "saldo final do banco de horas como aparece no documento, ex: \\"+24:16\\" ou \\"-03:10\\", ou null",
  "jornada": { "entrada": "HH:MM", "saida_almoco": "HH:MM", "volta_almoco": "HH:MM", "saida": "HH:MM" } ou null,
  "dias": [
    { "data": "AAAA-MM-DD", "entrada": "HH:MM ou null", "saida_almoco": "HH:MM ou null", "volta_almoco": "HH:MM ou null", "saida": "HH:MM ou null", "tipo": null, "obs": "texto curto ou null" }
  ]
}

COMO INTERPRETAR:
1. Datas: converta para AAAA-MM-DD. Ano com 2 dígitos = 20AA. Se a linha só tiver dia (ex: "05"), use o mês/ano do cabeçalho ou da competência.
2. Linhas sem data logo abaixo de um dia (continuação) pertencem ao dia de cima.
3. Colunas de marcação podem se chamar Entrada/Saída, E1 S1 E2 S2, Ent/Sai, "Marcações", "Batidas" etc. Use as marcações REAIS do funcionário, não o horário contratual/previsto (colunas "Horário", "Escala", "Previsto", "Jornada" NÃO são marcações).
4. HORA EXTRA EM COLUNAS SEPARADAS (muito comum): vários sistemas mostram as marcações principais "travadas" no horário contratual e listam o tempo extra à parte, como intervalos início–fim (às vezes numa segunda linha do mesmo dia, ao lado de "Hora Extra"). Reconstrua o horário real:
   - um intervalo extra que TERMINA no horário de entrada (ex: "06:52 07:00" com entrada 07:00) significa que a ENTRADA REAL foi 06:52;
   - um intervalo extra que COMEÇA no horário de saída (ex: "16:30 17:01" com saída 16:30) significa que a SAÍDA REAL foi 17:01.
   Exemplo: marcações "07:00 11:00 12:00 16:30" + extras "06:52 07:00" e "16:30 17:18" → entrada 06:52, saida_almoco 11:00, volta_almoco 12:00, saida 17:18.
5. Dia com apenas 2 marcações: entrada e saida (almoço null). Com mais de 4: a primeira é a entrada, a última é a saída, e o almoço é o par do meio mais próximo do meio-dia.
6. Trabalho em folga, sábado, domingo ou feriado (ex: linha "FOLGA" mas com "07:56 11:00" em alguma coluna de marcação ou de hora extra): registre essas marcações como entrada e saida, com tipo null.
7. Campo "tipo" (só quando o dia inteiro for desse tipo e NÃO houver marcações):
   - "ferias" para férias;
   - "feriado" para feriado (nome de feriado, "FERIADO", "Independência do Brasil" etc.);
   - "atestado" para atestado/abono médico de 1 dia ou falta justificada por atestado;
   - "licenca_medica" para licença médica / afastamento INSS;
   - "folga_banco" para folga compensada / compensação do banco de horas / dia descontado do banco;
   - "folga" para folga comum, DSR, descanso semanal, sábado/domingo sem trabalho, compensado de escala;
   - null para dia trabalhado normal (com marcações) ou falta sem justificativa.
   Ignore justificativas que acompanham dias trabalhados (ex: "HORAS COMPENSADAS DO BH", "Saída Antecipada", "Entrada em Atraso"): o dia continua com tipo null e as marcações reais.
8. "jornada": o horário contratual mais recente que aparece no cabeçalho (entrada, intervalo e saída), ou null.
9. NUNCA invente horários. Se algo estiver ilegível, use null. Não repita a mesma data duas vezes.`;

function extractGeminiText(data) {
  if (typeof data.output_text === 'string' && data.output_text) return data.output_text;
  if (Array.isArray(data.steps)) {
    for (const step of data.steps) {
      const block = (step.content || []).find((c) => c.type === 'text' && c.text);
      if (block) return block.text;
    }
  }
  const part = data.candidates?.[0]?.content?.parts?.find((p) => typeof p.text === 'string');
  return part ? part.text : '';
}

function parseJson(text) {
  const clean = String(text || '').replace(/```json|```/g, '').trim();
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('A IA não devolveu um JSON.');
  return JSON.parse(clean.slice(start, end + 1));
}

const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIPOS = new Set(['ferias', 'feriado', 'atestado', 'licenca_medica', 'folga_banco', 'folga']);
const t = (v) => {
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/^(\d):/, '0$1:');
  return TIME.test(s) ? s : null;
};

// Limpa a resposta: datas e horas válidas, sem dias repetidos.
function normalize(raw) {
  const seen = new Map();
  for (const d of Array.isArray(raw.dias) ? raw.dias : []) {
    if (!d || !DATE.test(d.data)) continue;
    const tipo = TIPOS.has(d.tipo) ? d.tipo : null;
    const day = {
      data: d.data,
      entrada: t(d.entrada), saida_almoco: t(d.saida_almoco), volta_almoco: t(d.volta_almoco), saida: t(d.saida),
      tipo, obs: typeof d.obs === 'string' ? d.obs.slice(0, 80) : null,
    };
    const hasTimes = day.entrada || day.saida || day.saida_almoco || day.volta_almoco;
    if (hasTimes) day.tipo = null; // dia com marcação é dia trabalhado
    if (!hasTimes && !day.tipo) continue; // linha vazia (falta sem nada ou sem leitura)
    // data repetida: fica a leitura com mais horários
    const filled = (x) => ['entrada', 'saida_almoco', 'volta_almoco', 'saida'].filter((k) => x[k]).length;
    const prev = seen.get(day.data);
    if (prev && filled(prev) >= filled(day)) continue;
    seen.set(day.data, day);
  }
  const jornada = raw.jornada && typeof raw.jornada === 'object' ? {
    entrada: t(raw.jornada.entrada), saida_almoco: t(raw.jornada.saida_almoco),
    volta_almoco: t(raw.jornada.volta_almoco), saida: t(raw.jornada.saida),
  } : null;
  return {
    funcionario: typeof raw.funcionario === 'string' ? raw.funcionario : null,
    empresa: typeof raw.empresa === 'string' ? raw.empresa : null,
    periodo: raw.periodo || null,
    saldo_banco_documento: typeof raw.saldo_banco_documento === 'string' ? raw.saldo_banco_documento : null,
    jornada,
    dias: [...seen.values()].sort((a, b) => a.data.localeCompare(b.data)),
  };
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

  const { pages, text } = req.body || {};
  if (!Array.isArray(pages) || !pages.length) {
    res.status(400).json({ error: 'Envie ao menos uma página da folha de ponto.' });
    return;
  }
  if (pages.length > MAX_PAGES) {
    res.status(400).json({ error: `Envie no máximo ${MAX_PAGES} páginas por vez.` });
    return;
  }

  const input = [{ type: 'text', text: PROMPT }];
  if (typeof text === 'string' && text.trim()) {
    input.push({ type: 'text', text: 'Texto extraído do PDF (use junto com as imagens; pode ajudar a ler os números com precisão):\n\n' + text.slice(0, 60000) });
  }
  pages.forEach((p, i) => {
    input.push({ type: 'text', text: `Página ${i + 1}:` });
    input.push({ type: 'image', data: p.data, mime_type: p.mimeType || 'image/jpeg' });
  });

  try {
    const geminiRes = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ model: 'gemini-3.5-flash', input }),
    });
    const data = await geminiRes.json();
    if (!geminiRes.ok) {
      res.status(502).json({ error: data.error?.message || 'Erro na API do Gemini' });
      return;
    }
    let parsed;
    try { parsed = normalize(parseJson(extractGeminiText(data))); }
    catch (e) {
      res.status(422).json({ error: 'Não consegui entender essa folha. Tente uma foto mais nítida ou o PDF original.' });
      return;
    }
    if (!parsed.dias.length) {
      res.status(422).json({ error: 'Não encontrei nenhum dia com marcações nessa folha.' });
      return;
    }
    res.status(200).json(parsed);
  } catch (err) {
    res.status(500).json({ error: 'Falha ao chamar a API do Gemini.', details: String(err) });
  }
}
