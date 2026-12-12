// S1208 SH: a probe for checking the real app from outside (scripts/test-s1208-sh-real.mjs).
// Only the test's own Vite server (probe.config.mjs) has it. The page loads
// /__sh-probe.js, which long-polls /__sh/next for a question, answers it from
// a fixed list (the page allows no eval) and posts the answer to /__sh/result.
// The test asks with POST /__sh/ask {op, args}.
import { readFileSync } from 'node:fs';

// The page's answers: SH's fixed list by default, or another client file.
export function probe(client = new URL('./probe-client.js', import.meta.url)) {
  const queue = [], waiting = [], pending = new Map();
  let seq = 0, lastPoll = 0;
  const json = (res, value) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
  const body = (req) => new Promise((resolve) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => resolve(s ? JSON.parse(s) : {})); });
  const hand = () => { while (queue.length && waiting.length) json(waiting.shift(), queue.shift()); };
  return {
    name: 'grove-sh-probe',
    apply: 'serve',
    transformIndexHtml: () => [{ tag: 'script', attrs: { type: 'module', src: '/__sh-probe.js' }, injectTo: 'head' }],
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? '';
        if (url === '/__sh-probe.js') { res.setHeader('content-type', 'text/javascript'); res.end(readFileSync(client, 'utf8')); return; }
        if (url === '/__sh/status') { json(res, { lastPoll }); return; }
        if (url === '/__sh/next') {
          lastPoll = Date.now();
          waiting.push(res);
          const timer = setTimeout(() => { const i = waiting.indexOf(res); if (i >= 0) { waiting.splice(i, 1); json(res, {}); } }, 15000);
          // A page that goes away (a reload, a quit) must not keep a question.
          res.on('close', () => { clearTimeout(timer); const i = waiting.indexOf(res); if (i >= 0) waiting.splice(i, 1); });
          hand();
          return;
        }
        if (url === '/__sh/result' && req.method === 'POST') {
          const r = await body(req);
          pending.get(r.id)?.(r);
          pending.delete(r.id);
          json(res, {});
          return;
        }
        if (url === '/__sh/ask' && req.method === 'POST') {
          const q = await body(req);
          const id = ++seq;
          // An expired question is forgotten: still queued, it would reach a page that comes back later.
          const timer = setTimeout(() => {
            pending.delete(id);
            const at = queue.findIndex((x) => x.id === id);
            if (at >= 0) queue.splice(at, 1);
            json(res, { error: 'no answer in 20s' });
          }, 20000);
          pending.set(id, (r) => { clearTimeout(timer); json(res, r); });
          queue.push({ id, op: q.op, args: q.args ?? [] });
          hand();
          return;
        }
        next();
      });
    },
  };
}
