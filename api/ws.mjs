import http from 'node:http';
import crypto from 'node:crypto';
import {WebSocketServer} from 'ws';
import {newRedis, readToken, ready, redis} from '../lib/base.mjs';
import {cleanCamera, cleanItem, cleanTrace, okId} from '../lib/regras.mjs';

// Cada instância fala com as próprias conexões; o Redis leva os avisos às outras instâncias.
const HERE = crypto.randomBytes(4).toString('hex'), MAX_ITEMS = 3000;
const server = http.createServer((req, res) => { res.statusCode = 426; res.end(); });
const wss = new WebSocketServer({server, maxPayload: 400_000});
const inside = new Set();
let sub;

const send = (c, m) => { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(m)); };
function deliver(m, from) {
  for (const c of inside) if (c.key !== from) send(c, m);
}
// "de" identifica a conexão de origem, que já tem o próprio risco na tela.
async function tell(m, from) {
  deliver(m, from);
  await redis().publish('sala', JSON.stringify({...m, _de: HERE}));
}
function listen() {
  if (sub) return;
  sub = newRedis().on('error', e => console.error('redis', e.message));
  sub.subscribe('sala').catch(() => {});
  sub.on('message', (_, raw) => {
    const {_de, ...m} = JSON.parse(raw);
    if (_de === HERE) return;
    if (m.t === 'gente') refreshRights().catch(() => {});
    deliver(m);
  });
}
async function people() {
  const all = await redis().hgetall('sala:gente'), now = Date.now(), list = [], gone = [];
  for (const [k, v] of Object.entries(all)) {
    const p = JSON.parse(v);
    if (now - p.visto > 70_000) gone.push(k); else list.push(p);
  }
  if (gone.length) await redis().hdel('sala:gente', ...gone);
  const free = new Set(await redis().smembers('sala:liberados'));
  const seen = new Map();
  for (const p of list) seen.set(p.id, {id: p.id, nome: p.nome, papel: p.papel, pode: p.papel === 'apresentador' || free.has(p.id)});
  return [...seen.values()];
}
async function refreshRights() {
  const free = new Set(await redis().smembers('sala:liberados'));
  for (const c of inside) c.pode = c.eu.papel === 'apresentador' || free.has(c.eu.id);
}
const beat = c => redis().hset('sala:gente', c.key, JSON.stringify({id: c.eu.id, nome: c.eu.nome, papel: c.eu.papel, visto: Date.now()}));
async function tellPeople() { await refreshRights(); await tell({t: 'gente', gente: await people()}); }
const itemsKey = async () => `sala:itens:${JSON.parse(await redis().get('sala:mapa') ?? 'null')?.h ?? 'nenhum'}`;

async function enter(c, m) {
  const eu = readToken(m.token);
  if (!eu) { send(c, {t: 'fora'}); return c.ws.close(4001); }
  c.eu = eu;
  listen();
  await beat(c);
  inside.add(c); // antes de ler o estado, para não perder o que chegar no meio
  await refreshRights();
  const mapa = JSON.parse(await redis().get('sala:mapa') ?? 'null');
  const itens = (await redis().hvals(await itemsKey())).map(v => JSON.parse(v)).sort((a, b) => a.q - b.q).map(({q, ...i}) => i);
  send(c, {t: 'estado', eu: {id: eu.id, papel: eu.papel}, mapa, itens});
  await tellPeople();
}
async function onOps(c, m) {
  const n = Number(m.n), add = Array.isArray(m.add) ? m.add : [], del = Array.isArray(m.del) ? m.del.filter(okId) : [];
  const key = await itemsKey(), good = add.map(cleanItem).filter(Boolean);
  // O mapa pode ter mudado enquanto o risco vinha: nesse caso ele não vale mais.
  if (!c.pode || good.length !== add.length || good.length + del.length > MAX_ITEMS || m.h !== key.split(':')[2] || (good.length && await redis().hlen(key) + good.length > MAX_ITEMS)) return send(c, {t: 'recusa', n});
  const tx = redis().multi();
  if (del.length) tx.hdel(key, ...del);
  good.forEach((i, k) => tx.hset(key, i.id, JSON.stringify({...i, q: Date.now() + k / 1000})));
  tx.expire(key, 180 * 86400);
  await tx.exec();
  send(c, {t: 'ok', n});
  await tell({t: 'ops', h: m.h, add: good, del}, c.key);
}
async function onMessage(c, m) {
  if (!c.eu) return m.t === 'entrar' && !c.trying ? (c.trying = true, enter(c, m)) : undefined;
  if (m.t === 'ops') return onOps(c, m);
  if (m.t === 'traco' && c.pode) { const x = cleanTrace(m); return x && tell({t: 'traco', ...x}, c.key); }
  if (c.eu.papel !== 'apresentador') return;
  if (m.t === 'camera') { const x = cleanCamera(m); return x && tell({t: 'camera', ...x}, c.key); }
  if (m.t === 'liberar' && /^[0-9a-f]{12}$/.test(m.id)) {
    await (m.pode ? redis().sadd('sala:liberados', m.id) : redis().srem('sala:liberados', m.id));
    await redis().expire('sala:liberados', 86400);
    return tellPeople();
  }
}

wss.on('connection', ws => {
  const c = {ws, key: crypto.randomBytes(6).toString('hex'), pode: false, alive: true, busy: Promise.resolve(), count: 0};
  const late = setTimeout(() => { if (!c.eu) ws.close(4001); }, 10_000);
  const limit = setInterval(() => { c.count = 0; }, 1000);
  const pulse = setInterval(() => {
    if (!c.alive) return ws.terminate();
    c.alive = false;
    ws.ping();
    if (c.eu) beat(c).catch(() => {});
  }, 25_000);
  ws.on('pong', () => { c.alive = true; });
  ws.on('message', raw => {
    if (++c.count > 60) return ws.close(4008);
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    // Em fila, para os riscos de uma pessoa chegarem na ordem em que ela fez.
    c.busy = c.busy.then(() => onMessage(c, m)).catch(e => { console.error(e); ws.close(1011); });
  });
  ws.on('error', () => {});
  ws.on('close', () => {
    clearTimeout(late); clearInterval(limit); clearInterval(pulse);
    if (inside.delete(c)) redis().hdel('sala:gente', c.key).then(tellPeople).catch(() => {});
  });
  if (!ready) ws.close(1011);
});

export default server;
