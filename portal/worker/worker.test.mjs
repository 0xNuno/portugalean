// node --test portal/worker/worker.test.mjs   (needs a built portal: make import references portal)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import worker, { articleKey } from './worker.js';
import { memoryLedger } from './memory-ledger.mjs';

const DATA = new URL('../../build/site/lei/data/', import.meta.url);
try { await access(new URL('search.json', DATA)); } catch {
  console.error('No portal data. Build it first: make import references portal');
  process.exit(1);
}

const tokens = new Map();
const { store, binding } = memoryLedger();
const env = {
  DATA_URL: 'https://data.test', SITE_URL: 'https://site.test/lei', LLM_BASE_URL: 'https://llm.test/v1', LLM_MODEL: 'test-model',
  LLM_API_KEY: 'k', IP_SALT: 'salt', FREE_DAILY: '2', DAILY_BUDGET_USD: '1', PRICE_IN_PER_M: '0,3', PRICE_OUT_PER_M: '1.2',
  LEDGER: binding,
  TOKENS: { get: async (k, t) => (tokens.has(k) ? (t === 'json' ? JSON.parse(tokens.get(k)) : tokens.get(k)) : null) },
};

// The model: first searches, then reads the article, then answers with three citations, one invented.
let script = [];
globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url.startsWith(env.DATA_URL)) {
    try { return new Response(await readFile(fileURLToPath(new URL(decodeURIComponent(url.slice(env.DATA_URL.length + 1)), DATA)))); } catch { return new Response('no', { status: 404 }); }
  }
  if (url === env.LLM_BASE_URL + '/chat/completions') {
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'test-model');
    const message = script.shift();
    if (message === 'fail') return new Response('down', { status: 500 });
    return Response.json({ choices: [{ message }], usage: { prompt_tokens: 4000, completion_tokens: 300 } });
  }
  throw new Error('unexpected fetch ' + url);
};
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const raw = (path, body, headers = {}) => worker.fetch(new Request('https://svc.test' + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }), env);
const post = (path, body, headers) => raw(path, JSON.stringify(body), headers);
const rpc = async (body) => (await post('/mcp', body)).json();
const day = new Date().toISOString().slice(0, 10);

test('mcp: initialize, list, call', async () => {
  const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.result.serverInfo.name, 'portugalean');
  assert.equal((await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } })).result.protocolVersion, '2025-06-18');
  const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(list.result.tools.map((t) => t.name), ['search_law', 'get_article', 'check_citation']);
  const hit = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_law', arguments: { query: 'art. 1937 do Código Civil' } } });
  assert.equal(JSON.parse(hit.result.content[0].text)[0].article, '1937');
  const dotted = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_law', arguments: { query: '1.069 cc' } } });
  assert.equal(JSON.parse(dotted.result.content[0].text)[0].article, '1069');
  const check = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'check_citation', arguments: { code: 'cc', article: '2192', numero: '3' } } });
  assert.equal(JSON.parse(check.result.content[0].text).status, 'revoked');
  const note = await post('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(note.status, 202);
});

test('mcp: malformed input gets JSON-RPC errors, never a crash', async () => {
  assert.equal((await rpc([])).error.code, -32600);
  assert.equal((await rpc(null)).error.code, -32600);
  assert.equal((await rpc({ jsonrpc: '2.0', id: 1 })).error.code, -32600);
  assert.equal((await rpc(Array.from({ length: 21 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'ping' })))).error.code, -32600);
  assert.equal((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nope' } })).error.code, -32602);
  assert.equal((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_article', arguments: { code: 'cc', article: null } } })).error.code, -32602);
  assert.equal((await raw('/mcp', '{')).status, 400);
  assert.equal((await raw('/mcp', 'x'.repeat(9000))).status, 413);
  const traversal = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_article', arguments: { code: 'cc', article: '../ct/3' } } });
  assert.match(JSON.parse(traversal.result.content[0].text).error, /Não existe/);
  const proto = await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'check_citation', arguments: { code: 'cc', article: '1069', numero: 'constructor' } } });
  assert.equal(JSON.parse(proto.result.content[0].text).exists, false);
  assert.equal(articleKey('b0-art-3'), 'b0-art-3');
  assert.equal(articleKey('10.º-A'), '10-A');
  assert.equal(articleKey('../x'), null);
  const pre = await worker.fetch(new Request('https://svc.test/mcp', { method: 'OPTIONS' }), { ...env, ALLOWED_ORIGIN: 'https://site.test' });
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
});

test('ask: answers, checks every citation, counts the quota', async () => {
  script = [
    { role: 'assistant', content: null, tool_calls: [call('a', 'search_law', { query: '2192 cc' })] },
    { role: 'assistant', content: null, tool_calls: [call('b', 'get_article', { code: 'cc', article: '2192' })] },
    { role: 'assistant', content: 'O n.º 3 foi revogado [[cc/2192#n-3]]; a alínea d) do artigo 1937.º ainda o cita [[cc/1937#al-d]]. Ver também [[cc/1937#n-9]] e [[cc/1069#constructor]]. Pergunta de [PESSOA_1].' },
  ];
  const res = await post('/ask', { question: 'O que diz o artigo 2192.º? Pergunta de [PESSOA_1].' }, { 'cf-connecting-ip': '1.2.3.4' });
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.citations['[[cc/2192#n-3]]'].status, 'revoked');
  assert.equal(data.citations['[[cc/1937#al-d]]'].ok, true);
  assert.equal(data.citations['[[cc/1937#n-9]]'].ok, false);
  assert.equal(data.citations['[[cc/1069#constructor]]'].ok, false);
  assert.match(data.answer, /\[PESSOA_1\]/);
  assert.equal(data.remaining, 1);
  // 3 rounds of 4,000 in and 300 out at 0.3 and 1.2 per million: 4,680 micro-dollars, nothing left on hold.
  assert.equal(store.get(`spend:${day}`), 4680);
  assert.equal(store.get(`held:${day}`), 0);
});

test('ask: a failed model is charged but not counted against the visitor', async () => {
  script = [{ role: 'assistant', content: null, tool_calls: [call('a', 'search_law', { query: '2192 cc' })] }, 'fail'];
  const res = await post('/ask', { question: 'Falha?' }, { 'cf-connecting-ip': '9.9.9.9' });
  assert.equal(res.status, 502);
  assert.equal(store.get(`spend:${day}`), 4680 + 1560);
  const ip = [...store.keys()].filter((k) => k.startsWith(`use:${day}:ip:`));
  assert.equal(ip.map((k) => store.get(k)).reduce((a, b) => a + b, 0), 1); // only 1.2.3.4's question
});

test('ask: concurrent questions cannot pass the quota', async () => {
  script = Array.from({ length: 10 }, () => ({ role: 'assistant', content: 'Ok.' }));
  const all = await Promise.all(Array.from({ length: 5 }, () => post('/ask', { question: 'Em paralelo?' }, { 'cf-connecting-ip': '5.5.5.5' })));
  assert.deepEqual(all.map((r) => r.status).sort(), [200, 200, 429, 429, 429]);
});

test('ask: the free quota, access codes and the daily budget', async () => {
  script = [{ role: 'assistant', content: 'Sem citações.' }];
  await post('/ask', { question: 'Olá?' }, { 'cf-connecting-ip': '1.2.3.4' });
  const over = await post('/ask', { question: 'Olá outra vez?' }, { 'cf-connecting-ip': '1.2.3.4' });
  assert.equal(over.status, 429);
  const token = 'premium-test-token';
  tokens.set('token:' + createHash('sha256').update(token).digest('hex'), JSON.stringify({ plan: 'premium', daily: 50 }));
  script = [{ role: 'assistant', content: 'Com código.' }];
  const premium = await (await post('/ask', { question: 'E agora?', token }, { 'cf-connecting-ip': '1.2.3.4' })).json();
  assert.equal(premium.plan, 'premium');
  store.set(`spend:${day}`, 990000); // the next question's hold would pass the 1-dollar budget
  const broke = await post('/ask', { question: 'E agora?', token }, { 'cf-connecting-ip': '1.2.3.4' });
  assert.equal(broke.status, 503);
});

test('ask: refuses to run without its ledger, salt or valid prices, and on bad bodies', async () => {
  for (const missing of [{ LEDGER: undefined }, { IP_SALT: undefined }, { PRICE_IN_PER_M: 'abc' }, { DAILY_BUDGET_USD: '-1' }]) {
    const res = await worker.fetch(new Request('https://svc.test/ask', { method: 'POST', body: '{"question":"x"}' }), { ...env, ...missing });
    assert.equal(res.status, 503, JSON.stringify(missing));
  }
  for (const body of ['null', '[]', '{"question":null}', '{"question":{}}', '{']) assert.equal((await raw('/ask', body)).status, 400, body);
});

test('ledger: a new day forgets the old counters', async () => {
  const { store: s, binding: b } = memoryLedger();
  const book = b.get();
  await book.reserve({ day: '2026-01-01', who: 'x', daily: 5, budget: 100, hold: 1 });
  await book.reserve({ day: '2026-01-02', who: 'x', daily: 5, budget: 100, hold: 1 });
  assert.deepEqual([...s.keys()].filter((k) => k.includes('2026-01-01')), []);
});
