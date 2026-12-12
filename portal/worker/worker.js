// portugalean service: a remote MCP server (free, no model of its own) and an optional
// question endpoint backed by any OpenAI-compatible model. Cloudflare Worker, ES module.
//
//   POST /mcp   MCP over HTTP. People plug in their own assistant (Claude, …): it calls the
//               tools below and pays for its own model. Costs the project nothing.
//   POST /ask   {question, token?} -> {answer, citations, remaining, model}. Uses the model
//               configured in the environment, with a free daily quota per visitor, higher
//               quotas for access tokens, and a hard daily budget.
//
// Both read the static data the portal publishes (portal/build.py -> lei/data). Every
// citation in an answer is checked against that data before it is returned.
//
// Money: one Durable Object (Ledger) keeps the day's counters. Each question first reserves
// the most it may cost; the model loop stops when it reaches that; the real cost is settled
// afterwards, whether the answer arrived or not. Without the ledger /ask stays closed.

const VERSION = '0.2.0';
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY = 8192;
const MAX_BATCH = 20;
// Article keys as the data names them: 1937, 10-A, b0-art-3 (approving decree), frag-1.
const KEY = /^(?:\d{1,4}(?:-[A-Z]{1,2})?|b\d-art-\d{1,4}(?:-[A-Z]{1,2})?|frag-\d{1,3})$/;
const TOKEN = /\[\[([a-z]+)\/([0-9A-Za-z-]+)(?:#([a-z0-9-]+))?\]\]/g;
const STATUS_PT = { in_force: 'em vigor', revoked: 'revogado', suspended: 'suspenso' };

// ---- data -------------------------------------------------------------------------------

const cache = { index: null, codes: null, at: 0, articles: new Map() };
const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function getJSON(url) {
  const res = await fetch(url, { cf: { cacheTtl: 3600 } });
  return res.ok ? res.json() : null;
}

async function index(env) {
  if (!cache.index || Date.now() - cache.at > 3600e3) {
    const [rows, codes] = await Promise.all([getJSON(`${env.DATA_URL}/search.json`), getJSON(`${env.DATA_URL}/codes.json`)]);
    if (!rows || !codes) throw new Error('portal data unavailable');
    const aliases = [];
    for (const [slug, c] of Object.entries(codes)) for (const a of c.aliases) aliases.push([fold(a), slug]);
    aliases.sort((x, y) => y[0].length - x[0].length);
    cache.index = rows.map((r) => ({ code: r[0], article: r[1], label: r[2], epigrafe: r[3], status: r[4], main: r[5] !== 0, text: fold(r[2] + ' ' + r[3]) }));
    cache.codes = { codes, aliases };
    cache.at = Date.now();
    cache.articles.clear();
  }
  return cache;
}

function articleKey(value) {
  const v = String(value ?? '').trim();
  const m = v.match(/^(?:art(?:igo)?\.?\s*)?(\d{1,4})\s*\.?\s*[º°o]?\s*(?:-\s*([a-z]{1,2}))?$/i);
  const key = m ? m[1] + (m[2] ? '-' + m[2].toUpperCase() : '') : v;
  return KEY.test(key) ? key : null;
}

function codeOf(c, value) {
  if (!value || typeof value !== 'string') return null;
  const v = fold(value).trim();
  if (Object.hasOwn(c.codes.codes, v)) return v;
  const hit = c.codes.aliases.find(([alias]) => alias === v);
  return hit ? hit[1] : null;
}

async function searchLaw(env, { query, code }) {
  const c = await index(env);
  let s = ' ' + fold(String(query ?? '').slice(0, 300)) + ' ';
  let slug = codeOf(c, code);
  if (!slug) {
    for (const [alias, sl] of c.codes.aliases) {
      const re = new RegExp('(^|[^a-z0-9])' + reEsc(alias) + '(?=$|[^a-z0-9])');
      if (re.test(s)) { slug = sl; s = s.replace(re, ' '); break; }
    }
  }
  s = s.replace(/(\d)\.(\d{3})(?!\d)/g, '$1$2'); // 1.069 -> 1069
  const m = s.match(/art(?:igo)?s?\.?\s*º?\s*(\d{1,4})\s*\.?\s*[ºo°]?\s*(?:-\s*([a-z])(?![a-z]))?(?![0-9])/) || s.match(/(?:^|[^a-z0-9])(\d{1,4})\s*\.?\s*[ºo°]?\s*(?:-\s*([a-z])(?![a-z]))?(?![0-9])/);
  let hits;
  if (m) {
    const key = m[1] + (m[2] ? '-' + m[2].toUpperCase() : '');
    hits = c.index.filter((r) => r.article === key && (!slug || r.code === slug));
  } else {
    const words = s.replace(/\b(do|da|de|dos|das|o|a|e|os|as|um|uma|que|para|com|por|no|na)\b/g, ' ').split(/\s+/).filter((w) => w.length > 2);
    const scored = c.index
      .filter((r) => !slug || r.code === slug)
      .map((r) => ({ r, n: words.filter((w) => r.text.includes(w)).length }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n || (b.r.main - a.r.main) || ((a.r.status === 'in_force' ? 0 : 1) - (b.r.status === 'in_force' ? 0 : 1)));
    hits = scored.map((x) => x.r);
  }
  return hits.slice(0, 15).map(({ text, main, ...r }) => r);
}

async function article(env, code, art) {
  const c = await index(env);
  const slug = codeOf(c, code);
  const key = articleKey(art);
  if (!slug || !key) return null;
  const id = `${slug}/${key}`;
  if (!c.articles.has(id)) {
    if (c.articles.size > 2000) c.articles.clear();
    c.articles.set(id, await getJSON(`${env.DATA_URL}/a/${slug}/${key}.json`));
  }
  return c.articles.get(id);
}

function siteUrl(env, rel) {
  return `${env.SITE_URL.replace(/\/$/, '')}/${rel}`;
}

async function getArticle(env, { code, article: art }) {
  const a = await article(env, code, art);
  if (!a) return { error: `Não existe: artigo ${String(art).slice(0, 20)} (${String(code).slice(0, 20)}).` };
  return {
    code: a.code, article: a.key, label: a.label, epigrafe: a.epigrafe, status: a.status,
    version_date: a.version_date, url: siteUrl(env, a.url),
    text: a.text.length > 9000 ? a.text.slice(0, 9000) + ' […]' : a.text,
    units: a.units, cites: a.cites.slice(0, 40), cited_by: a.cited_by.slice(0, 30), cited_by_count: a.cited_by_count,
  };
}

async function checkCitation(env, { code, article: art, numero, alinea }) {
  const a = await article(env, code, art);
  if (!a) return { exists: false, why: 'o artigo não existe neste código' };
  const n = numero == null ? '' : String(numero).trim().replace(/\.?\s*º$/, '');
  const al = alinea == null ? '' : String(alinea).trim().toLowerCase().replace(/\)$/, '');
  let anchor = '';
  if (n && al) anchor = `n-${n}-al-${al}`;
  else if (n) anchor = `n-${n}`;
  else if (al) anchor = `al-${al}`;
  if (anchor && !Object.hasOwn(a.units, anchor)) return { exists: false, why: 'o artigo existe mas não tem esta divisão', article_status: a.status, url: siteUrl(env, a.url) };
  const status = a.status !== 'in_force' ? a.status : anchor ? a.units[anchor] : a.status;
  return { exists: true, status, version_date: a.version_date, label: a.label, url: siteUrl(env, a.url + (anchor ? '#' + anchor : '')) };
}

const TOOLS = [
  {
    name: 'search_law',
    description: 'Find articles of the Portuguese codes in portugalean (Constituição, Código Civil, Penal, Processo Civil, Processo Penal, Trabalho, IRS, IRC, IVA) by number ("1937 CC", "art. 463 do Código do Trabalho") or by words of the heading ("arrendamento").',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, code: { type: 'string', description: 'Optional: cc, cp, cpc, cpp, ct, crp, cirs, circ, civa' } }, required: ['query'] },
    run: searchLaw,
  },
  {
    name: 'get_article',
    description: 'The text of one article as in force on the snapshot date, with its status, the units it has (números, alíneas), the provisions it cites and the provisions that cite it.',
    inputSchema: { type: 'object', properties: { code: { type: 'string' }, article: { type: 'string', description: 'e.g. "1937", "10-A"' } }, required: ['code', 'article'] },
    run: getArticle,
  },
  {
    name: 'check_citation',
    description: 'Whether a citation exists and is in force: code, article, and optionally número and alínea.',
    inputSchema: { type: 'object', properties: { code: { type: 'string' }, article: { type: 'string' }, numero: { type: 'string' }, alinea: { type: 'string' } }, required: ['code', 'article'] },
    run: checkCitation,
  },
];

class ToolError extends Error {}

async function callTool(env, name, args) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new ToolError(`unknown tool ${String(name).slice(0, 40)}`);
  if (args != null && (typeof args !== 'object' || Array.isArray(args))) throw new ToolError('arguments must be an object');
  for (const key of tool.inputSchema.required) {
    if (args?.[key] == null || typeof args[key] === 'object') throw new ToolError(`missing argument ${key}`);
  }
  return tool.run(env, args || {});
}

// ---- MCP over HTTP ------------------------------------------------------------------------

async function mcpOne(msg, env) {
  const invalid = { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid request' } };
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return invalid;
  if (msg.id === undefined) return null; // a notification
  if (msg.id === null || (typeof msg.id !== 'string' && typeof msg.id !== 'number')) return invalid;
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  switch (msg.method) {
    case 'initialize': {
      const asked = msg.params?.protocolVersion;
      return reply({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'portugalean', version: VERSION },
        instructions: 'Portuguese codes, consolidated text from the Diário da República Eletrónico (no legal value; the official text is the Diário da República). Read the article with get_article before relying on it, and cite it with its url.',
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS.map(({ run, ...t }) => t) });
    case 'tools/call': {
      try {
        const result = await callTool(env, msg.params?.name, msg.params?.arguments);
        return reply({ content: [{ type: 'text', text: JSON.stringify(result) }], isError: !!(result && result.error) });
      } catch (err) {
        if (err instanceof ToolError) return fail(-32602, err.message);
        return reply({ content: [{ type: 'text', text: 'a ferramenta falhou' }], isError: true });
      }
    }
    default:
      return fail(-32601, `method not found: ${msg.method.slice(0, 60)}`);
  }
}

async function readJSON(request) {
  if (Number(request.headers.get('content-length') || 0) > MAX_BODY) return { tooBig: true };
  const text = await request.text();
  if (text.length > MAX_BODY) return { tooBig: true };
  try { return { body: JSON.parse(text) }; } catch { return { bad: true }; }
}

async function mcp(request, env) {
  if (request.method !== 'POST') return new Response('Use POST.', { status: 405, headers: { allow: 'POST' } });
  const { body, tooBig, bad } = await readJSON(request);
  if (tooBig) return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'request too large' } }, { status: 413 });
  if (bad) return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }, { status: 400 });
  if (Array.isArray(body) && (!body.length || body.length > MAX_BATCH)) {
    return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: body.length ? `at most ${MAX_BATCH} messages` : 'empty batch' } }, { status: 400 });
  }
  const batch = Array.isArray(body) ? body : [body];
  const out = (await Promise.all(batch.map((m) => mcpOne(m, env)))).filter(Boolean);
  if (!out.length) return new Response(null, { status: 202 });
  return Response.json(Array.isArray(body) ? out : out[0]);
}

// ---- questions -----------------------------------------------------------------------------

const SYSTEM = `És o assistente do portugalean. Respondes a perguntas sobre os códigos portugueses que as ferramentas cobrem (Constituição, Código Civil, Penal, Processo Civil, Processo Penal, Trabalho, IRS, IRC, IVA), com base no texto consolidado do DRE.
Regras:
- Lê os artigos com get_article antes de responder. Nunca cites de memória.
- Cada disposição que mencionares é citada com o marcador [[código/artigo#divisão]], por exemplo [[cc/1937#al-d]], [[cc/2192#n-3]], [[ct/463#n-1-al-e]] ou [[cc/1069]] para o artigo inteiro. As divisões são as que get_article devolve em "units".
- Responde em português europeu, em poucas frases. Diz o que a lei diz; não dês aconselhamento jurídico.
- Se a pergunta não puder ser respondida com estes códigos, di-lo.
- Textos como [PESSOA_1] ou [MORADA_1] substituem dados pessoais: mantém-nos exatamente assim.`;

const today = () => new Date().toISOString().slice(0, 10);

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// "0,3" and "0.3" both read as 0.3; anything else that is not a finite, non-negative number is a misconfiguration.
function money(value, fallback) {
  const n = Number(String(value ?? fallback).trim().replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function settings(env) {
  const s = {
    free: money(env.FREE_DAILY, 5),
    budget: money(env.DAILY_BUDGET_USD, 10),
    priceIn: money(env.PRICE_IN_PER_M, 0.3),
    priceOut: money(env.PRICE_OUT_PER_M, 1.2),
  };
  if (Object.values(s).some((v) => v === null)) return null;
  // The most one question may spend: six rounds, the context growing to ~20k tokens, 1,200 tokens out each.
  s.hold = money(env.MAX_COST_PER_QUESTION_USD, (120000 * s.priceIn + 7200 * s.priceOut) / 1e6);
  return s.hold === null || s.hold <= 0 ? null : s;
}

async function who(env, request, token, free) {
  if (typeof token === 'string' && token && token.length <= 200 && env.TOKENS) {
    const hash = await sha256(token);
    const plan = await env.TOKENS.get(`token:${hash}`, 'json');
    if (plan) return { who: `t:${hash.slice(0, 24)}`, daily: Number(plan.daily) || 100, plan: plan.plan || 'premium' };
  }
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  return { who: `ip:${(await hmac(env.IP_SALT, ip + today())).slice(0, 32)}`, daily: free };
}

function ledger(env) {
  return env.LEDGER.get(env.LEDGER.idFromName('ledger'));
}

// The day's counters, in one Durable Object so that every check-and-count is atomic.
// Amounts are in micro-dollars. reserve() counts the question and holds its maximum cost;
// settle() releases the hold, adds the real cost, and gives the question back if no answer came.
export class Ledger {
  constructor(state) {
    this.storage = state.storage;
    this.queue = Promise.resolve();
  }

  // One operation at a time, whatever the runtime interleaves between storage calls.
  serial(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  reserve(args) {
    return this.serial(() => this.#reserve(args));
  }

  settle(args) {
    return this.serial(() => this.#settle(args));
  }

  async #reserve({ day, who, daily, budget, hold }) {
    const [use, spend, held, last] = await Promise.all(
      [`use:${day}:${who}`, `spend:${day}`, `held:${day}`, 'day'].map((k) => this.storage.get(k)),
    );
    if (last !== day) await this.forget(day);
    if ((use || 0) >= daily) return { ok: false, reason: 'quota', daily };
    if ((spend || 0) + (held || 0) + hold > budget) return { ok: false, reason: 'budget' };
    await this.storage.put({ [`use:${day}:${who}`]: (use || 0) + 1, [`held:${day}`]: (held || 0) + hold, day });
    return { ok: true, remaining: daily - (use || 0) - 1 };
  }

  async #settle({ day, who, hold, cost, refund }) {
    const [use, spend, held] = await Promise.all([`use:${day}:${who}`, `spend:${day}`, `held:${day}`].map((k) => this.storage.get(k)));
    const put = { [`spend:${day}`]: (spend || 0) + cost, [`held:${day}`]: Math.max(0, (held || 0) - hold) };
    if (refund && use) put[`use:${day}:${who}`] = use - 1;
    await this.storage.put(put);
  }

  // Counters of earlier days are deleted when a new day starts.
  async forget(day) {
    for (;;) {
      const keys = [...(await this.storage.list({ limit: 128 })).keys()].filter((k) => k !== 'day' && !k.includes(`:${day}`));
      if (!keys.length) break;
      await this.storage.delete(keys);
    }
  }
}

async function chat(env, messages) {
  const res = await fetch(`${env.LLM_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.LLM_API_KEY}` },
    body: JSON.stringify({
      model: env.LLM_MODEL,
      messages,
      temperature: 0.2,
      max_tokens: 1200,
      tools: TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
    }),
  });
  if (!res.ok) throw new Error(`model ${res.status}`);
  return res.json();
}

// usage is filled in as the model answers, so the caller can charge for it even if this throws.
// The loop stops before a round that could take the cost past the limit (micro-dollars).
async function answer(env, question, usage, { priceIn, priceOut, limit }) {
  const messages = [{ role: 'system', content: SYSTEM }, { role: 'user', content: question }];
  const spent = () => usage.input * priceIn + usage.output * priceOut;
  let last = 0;
  for (let round = 0; round < 6; round++) {
    if (round && spent() + last * 1.5 > limit) break;
    const before = spent();
    const data = await chat(env, messages);
    usage.input += Number(data?.usage?.prompt_tokens) || 0;
    usage.output += Number(data?.usage?.completion_tokens) || 0;
    last = spent() - before;
    const msg = data?.choices?.[0]?.message;
    if (!msg) throw new Error('model returned no message');
    messages.push(msg);
    if (!msg.tool_calls || !msg.tool_calls.length) return { text: String(msg.content || '') };
    for (const call of msg.tool_calls.slice(0, 8)) {
      let result;
      try { result = await callTool(env, call.function?.name, JSON.parse(call.function?.arguments || '{}')); } catch (err) { result = { error: String(err.message || err) }; }
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  return { text: 'Não consegui chegar a uma resposta com segurança. Tente reformular a pergunta.' };
}

// Every [[code/article#unit]] in the answer, checked against the published data.
async function verify(env, text) {
  const out = {};
  for (const m of text.matchAll(TOKEN)) {
    if (Object.hasOwn(out, m[0])) continue;
    if (Object.keys(out).length >= 40) break;
    const [, code, art, unit] = m;
    const a = await article(env, code, art);
    if (!a || (unit && !Object.hasOwn(a.units, unit))) { out[m[0]] = { ok: false }; continue; }
    const status = a.status !== 'in_force' ? a.status : unit ? a.units[unit] : a.status;
    const parts = unit ? unit.split('-') : [];
    const names = [];
    for (let i = 0; i < parts.length; i += 2) names.push(parts[i] === 'n' ? `n.º ${parts[i + 1]}` : parts[i] === 'al' ? `alínea ${parts[i + 1]})` : `${parts[i]} ${parts[i + 1]}`);
    const unitLabel = names.length ? ', ' + names.join(', ') : '';
    out[m[0]] = { ok: true, status, status_pt: STATUS_PT[status] || status, label: `${a.label}${unitLabel} · ${a.code.toUpperCase()}`, url: siteUrl(env, a.url + (unit ? '#' + unit : '')) };
  }
  return out;
}

async function ask(request, env) {
  if (request.method !== 'POST') return Response.json({ error: 'Use POST.' }, { status: 405 });
  const conf = settings(env);
  if (!env.LLM_API_KEY || !env.LLM_BASE_URL || !env.LLM_MODEL || !env.LEDGER || !env.IP_SALT || !conf) {
    return Response.json({ error: 'O serviço de perguntas não está configurado.' }, { status: 503 });
  }
  const { body, tooBig, bad } = await readJSON(request);
  if (tooBig) return Response.json({ error: 'Pedido demasiado grande.' }, { status: 413 });
  if (bad || !body || typeof body !== 'object' || Array.isArray(body)) return Response.json({ error: 'Pedido inválido.' }, { status: 400 });
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  if (!question || question.length > 600) return Response.json({ error: 'A pergunta deve ter entre 1 e 600 caracteres.' }, { status: 400 });

  const day = today();
  const q = await who(env, request, body.token, conf.free);
  const hold = Math.ceil(conf.hold * 1e6);
  const book = ledger(env);
  const r = await book.reserve({ day, who: q.who, daily: q.daily, budget: Math.floor(conf.budget * 1e6), hold });
  if (!r.ok && r.reason === 'quota') return Response.json({ error: `Atingiu o limite de ${q.daily} perguntas por hoje.`, remaining: 0 }, { status: 429 });
  if (!r.ok) return Response.json({ error: 'O orçamento diário do serviço esgotou-se. Volte amanhã, ou use o seu próprio assistente (MCP).' }, { status: 503 });

  const usage = { input: 0, output: 0 };
  let result = null;
  try {
    result = await answer(env, question, usage, { priceIn: conf.priceIn, priceOut: conf.priceOut, limit: hold });
  } catch {
    result = null;
  } finally {
    const cost = Math.ceil(usage.input * conf.priceIn + usage.output * conf.priceOut);
    await book.settle({ day, who: q.who, hold, cost, refund: !result });
  }
  if (!result) return Response.json({ error: 'O modelo não respondeu. A pergunta não conta para o limite.' }, { status: 502 });
  return Response.json({
    answer: result.text,
    citations: await verify(env, result.text),
    remaining: r.remaining,
    plan: q.plan || 'free',
    model: env.LLM_MODEL,
  });
}

// ---- entry ---------------------------------------------------------------------------------

function cors(origin, response) {
  const headers = new Headers(response.headers);
  headers.set('access-control-allow-origin', origin);
  headers.set('access-control-allow-methods', 'POST, OPTIONS');
  headers.set('access-control-allow-headers', 'content-type, authorization, mcp-protocol-version, mcp-session-id');
  if (origin !== '*') headers.set('vary', 'origin');
  return new Response(response.body, { status: response.status, headers });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    // MCP is open to any client; questions only from the portal's own pages.
    const origin = pathname === '/mcp' ? '*' : env.ALLOWED_ORIGIN || '*';
    if (request.method === 'OPTIONS') return cors(origin, new Response(null, { status: 204 }));
    try {
      if (pathname === '/mcp') return cors(origin, await mcp(request, env));
      if (pathname === '/ask') return cors(origin, await ask(request, env));
    } catch {
      return cors(origin, Response.json({ error: 'Erro interno.' }, { status: 500 }));
    }
    return new Response('portugalean: POST /mcp (MCP) or POST /ask (perguntas).', { status: 404 });
  },
};

export { TOOLS, callTool, mcpOne, verify, answer, searchLaw, articleKey };
