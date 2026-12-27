// Roda a sala neste computador, sem a Vercel: npm run local
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import * as entrar from './api/entrar.mjs';
import * as mapa from './api/mapa.mjs';
import ws from './api/ws.mjs';
const api = {'/api/entrar': entrar, '/api/mapa': mapa}, types = {'.html': 'text/html', '.js': 'text/javascript', '.txt': 'text/plain'};
const root = path.resolve('public'), port = Number(process.env.PORT ?? 3000);
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host}`), mod = api[u.pathname];
  if (mod) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const run = mod[req.method];
    if (!run) return res.writeHead(405).end();
    const r = await run(new Request(u, {method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined}));
    res.writeHead(r.status, Object.fromEntries(r.headers));
    return res.end(Buffer.from(await r.arrayBuffer()));
  }
  const f = path.join(root, u.pathname === '/' ? 'index.html' : path.normalize(u.pathname));
  if (!f.startsWith(root + path.sep) || !fs.existsSync(f)) return res.writeHead(404).end();
  res.writeHead(200, {'content-type': types[path.extname(f)] ?? 'application/octet-stream'});
  res.end(fs.readFileSync(f));
});
server.on('upgrade', (...a) => ws.emit('upgrade', ...a));
server.listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
