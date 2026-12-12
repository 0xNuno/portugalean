// Run the service locally: node portal/worker/dev.mjs
// Reads the same variables as the deployed worker from the environment (see README.md).
// With MOCK_MODEL=1 a scripted model answers instead of a real one, so the page can be
// tried end to end without a key. Quotas and the budget run on an in-memory ledger.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import worker from './worker.js';
import { memoryLedger } from './memory-ledger.mjs';

const port = Number(process.env.PORT || 8787);
const env = {
  DATA_URL: process.env.DATA_URL || 'http://127.0.0.1:8765/lei/data',
  SITE_URL: process.env.SITE_URL || 'http://127.0.0.1:8765/lei',
  LLM_BASE_URL: process.env.LLM_BASE_URL,
  LLM_MODEL: process.env.LLM_MODEL,
  LLM_API_KEY: process.env.LLM_API_KEY,
  DAILY_BUDGET_USD: process.env.DAILY_BUDGET_USD || '10',
  PRICE_IN_PER_M: process.env.PRICE_IN_PER_M || '0.3',
  PRICE_OUT_PER_M: process.env.PRICE_OUT_PER_M || '1.2',
  FREE_DAILY: process.env.FREE_DAILY || '50',
  IP_SALT: randomBytes(16).toString('hex'),
  LEDGER: memoryLedger().binding,
  ALLOWED_ORIGIN: '*',
};

if (process.env.MOCK_MODEL) {
  Object.assign(env, { LLM_BASE_URL: 'http://mock.model', LLM_MODEL: 'modelo-de-teste', LLM_API_KEY: 'x' });
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('http://mock.model')) return real(url, init);
    const { messages } = JSON.parse(init.body);
    const tools = messages.filter((m) => m.role === 'tool').length;
    const user = messages.find((m) => m.role === 'user').content;
    const who = (user.match(/\[PESSOA_\d+\]/) || [''])[0];
    const message = tools === 0
      ? { role: 'assistant', content: null, tool_calls: [{ id: '1', type: 'function', function: { name: 'get_article', arguments: '{"code":"cc","article":"2192"}' } }] }
      : { role: 'assistant', content: `Três disposições do Código Civil remetem para o artigo 2192.º: [[cc/953]], [[cc/2195#al-b]] e [[cc/1937#al-d]].\n\nA última aponta para o n.º 3, que está revogado [[cc/2192#n-3]].${who ? ` Isto vale para o caso de ${who}.` : ''}` };
    return Response.json({ choices: [{ message }], usage: { prompt_tokens: 5000, completion_tokens: 200 } });
  };
}

createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const request = new Request(`http://localhost:${port}${req.url}`, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
    const response = await worker.fetch(request, env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
}).listen(port, () => console.log(`portugalean service on http://127.0.0.1:${port} (POST /mcp, POST /ask)`));
