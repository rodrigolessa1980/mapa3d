import http from 'node:http';
import crypto from 'node:crypto';
import {WebSocketServer} from 'ws';
import {allowed, hasKey, isFixed, isOver, listedName, MAX_NAMES, names, newRedis, readToken, ready, redis, sameName, setName, shared, turn} from '../lib/base.mjs';
import {cleanCamera, cleanItem, cleanTrace, okId} from '../lib/regras.mjs';

// Cada instância fala com as próprias conexões; o Redis leva os avisos às outras instâncias.
const HERE = crypto.randomBytes(4).toString('hex'), MAX_ITEMS = 3000, MAX_PEOPLE = 150;
const server = http.createServer((req, res) => { res.statusCode = 426; res.end(); });
const wss = new WebSocketServer({server, maxPayload: 400_000});
const inside = new Set(), waiting = new Set(); // quem espera não recebe nada da sala
let sub, listening;

const send = (c, m) => { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(m)); };
function deliver(m, from) {
  for (const c of inside) {
    if (c.key === from) continue;
    if (m.t === 'gente' && !c.lider) { const {fila, nomes, ...rest} = m; send(c, rest); } else send(c, m);
  }
}
// "de" identifica a conexão de origem, que já tem o próprio risco na tela.
async function tell(m, from) {
  deliver(m, from);
  await redis().publish('sala', JSON.stringify({...m, _de: HERE}));
}
function listen() {
  return listening ??= (async () => {
    sub = newRedis().on('error', e => console.error('redis', e.message));
    // Em fila: uma remoção vale antes do próximo risco.
    let line = Promise.resolve();
    sub.on('message', (_, raw) => {
      line = line.then(async () => {
        const {_de, ...m} = JSON.parse(raw);
        if (_de === HERE) return;
        if (m.t === 'gente' || m.t === 'fim') await refreshRights();
        if (m.t !== 'fim') deliver(m);
      }).catch(e => console.error(e));
    });
    await sub.subscribe('sala');
  })().catch(e => { listening = null; sub.disconnect(); throw e; });
}
async function rights() {
  const [now, list, dono, ok, no, free] = await Promise.all([turn(), names(), redis().get('sala:dono'), redis().smembers('sala:aprovados'), redis().smembers('sala:recusados'), redis().smembers('sala:liberados')]);
  const yes = new Set(ok), out = new Set(no), draw = new Set(free);
  return eu => {
    const key = hasKey(eu, dono), gone = !allowed(eu, list), yesNow = !gone && yes.has(eu.id);
    return {acabou: isOver(eu, now), chave: key, lider: key && eu.id === dono, dentro: key || yesNow, fora: !key && (gone || out.has(eu.id)), pode: key || (yesNow && draw.has(eu.id))};
  };
}
async function people() {
  const all = await redis().hgetall('sala:gente'), now = Date.now(), gone = [], seen = new Map(), of = await rights();
  for (const [k, v] of Object.entries(all)) {
    const p = JSON.parse(v);
    if (now - p.visto > 70_000) gone.push(k); else seen.set(p.id, p);
  }
  if (gone.length) await redis().hdel('sala:gente', ...gone);
  const gente = [], fila = [];
  for (const p of seen.values()) {
    const r = of(p);
    if (r.dentro) gente.push({id: p.id, nome: p.nome, lider: r.lider, chave: r.chave, pode: r.pode});
    else if (!r.fora) fila.push({id: p.id, nome: p.nome});
  }
  for (const f of fila) f.repetido = [...gente, ...fila].some(p => p.id !== f.id && sameName(p.nome, f.nome));
  const list = await names();
  return {gente, fila, nomes: list && [...list.values()].map(nome => ({nome, fixo: isFixed(nome)}))};
}
function over(c) {
  inside.delete(c);
  waiting.delete(c);
  c.lider = c.pode = false;
  send(c, {t: 'fora', fim: true});
  c.ws.close(4001);
}
// Confere no Redis quem pode o quê e move as conexões desta instância entre a espera e a sala.
async function refreshRights() {
  const of = await rights();
  for (const c of [...inside, ...waiting]) {
    const r = of(c.eu);
    if (r.acabou) { over(c); continue; }
    c.lider = r.lider;
    c.pode = r.pode;
    if (r.fora || (inside.has(c) && !r.dentro)) {
      inside.delete(c);
      waiting.delete(c);
      send(c, {t: 'recusado'});
      c.ws.close(4003);
    } else if (r.dentro && waiting.has(c)) await admit(c);
  }
}
const beat = c => redis().hset('sala:gente', c.key, JSON.stringify({id: c.eu.id, nome: c.eu.nome, papel: c.eu.papel, visto: Date.now()}));
// Se um aviso entre instâncias se perder, a pessoa descobre a mudança aqui, em até 25 segundos.
async function catchUp(c) {
  const before = `${c.pode}${c.lider}`;
  await refreshRights();
  if (inside.has(c) && before !== `${c.pode}${c.lider}`) {
    const {gente, ...rest} = await people();
    send(c, {t: 'gente', gente, ...(c.lider && rest)});
  }
}
async function tellPeople() { await refreshRights(); await tell({t: 'gente', ...await people()}); }
const itemsKey = async () => `sala:itens:${JSON.parse(await redis().get('sala:mapa') ?? 'null')?.h ?? 'nenhum'}`;

// O primeiro com a senha de apresentador conduz a sala. O lugar só vaga 90 segundos depois que ele some,
// e só passa para alguém que também tenha essa senha.
async function lead(c) {
  if (c.eu.papel !== 'apresentador' || isOver(c.eu, await turn())) return false;
  if (await redis().set('sala:dono', c.eu.id, 'EX', 90, 'NX')) {
    // Com a senha igual para todos, quem conduziu continua aprovado se outra pessoa ficar com o lugar.
    if (shared) await redis().multi().sadd('sala:aprovados', c.eu.id).expire('sala:aprovados', 86400).exec();
    return true;
  }
  if (await redis().get('sala:dono') === c.eu.id) await redis().expire('sala:dono', 90);
  return false;
}
async function admit(c) {
  waiting.delete(c);
  inside.add(c); // antes de ler o estado, para não perder o que chegar no meio
  const mapa = JSON.parse(await redis().get('sala:mapa') ?? 'null');
  const itens = (await redis().hvals(await itemsKey())).map(v => JSON.parse(v)).sort((a, b) => a.q - b.q).map(({q, ...i}) => i);
  send(c, {t: 'estado', eu: {id: c.eu.id, chave: hasKey(c.eu, await redis().get('sala:dono'))}, mapa, itens});
}
async function enter(c, m) {
  const eu = readToken(m.token);
  if (!eu) { send(c, {t: 'fora'}); return c.ws.close(4001); }
  await listen();
  if (await redis().hlen('sala:gente') >= MAX_PEOPLE) { send(c, {t: 'cheia'}); return c.ws.close(4013); }
  if (isOver(eu, await turn())) return over(c);
  c.eu = eu;
  await lead(c);
  await beat(c);
  if (c.ws.readyState !== 1) return redis().hdel('sala:gente', c.key);
  waiting.add(c);
  send(c, {t: 'espera'});
  await tellPeople(); // quem já está aprovado entra aqui
}
async function onOps(c, m) {
  const n = Number(m.n), add = Array.isArray(m.add) ? m.add : [], del = Array.isArray(m.del) ? m.del.filter(okId) : [];
  const [key, now] = await Promise.all([itemsKey(), turn()]);
  if (isOver(c.eu, now)) return over(c);
  const good = add.map(cleanItem).filter(Boolean);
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
async function decide(m) {
  const [aprovados, recusados, liberados] = ['sala:aprovados', 'sala:recusados', 'sala:liberados'], tx = redis().multi();
  if (m.acao === 'aprovar') tx.sadd(aprovados, m.id).srem(recusados, m.id);
  else if (m.acao === 'remover') tx.sadd(recusados, m.id).srem(aprovados, m.id).srem(liberados, m.id);
  else if (m.acao === 'liberar') tx.sadd(liberados, m.id);
  else if (m.acao === 'bloquear') tx.srem(liberados, m.id);
  else return;
  for (const k of [aprovados, recusados, liberados]) tx.expire(k, 86400);
  await tx.exec();
  await tellPeople();
}
// Quem conduz muda a lista de quem pode entrar. Tirar um nome também tira da sala quem entrou com ele.
async function editNames(c, m) {
  const nome = String(m.nome ?? '').replace(/[\p{C}\s]+/gu, ' ').trim(), on = m.por === true, list = await names();
  if (!list || !nome || nome.length > 24 || await redis().get('sala:dono') !== c.eu.id) return;
  if (!on && isFixed(nome)) return;
  if (on ? listedName(nome, list) !== null || list.size >= MAX_NAMES : listedName(nome, list) === null) return tellPeople();
  await setName(nome, on);
  await tellPeople();
}
// Encerra o treino: ninguém continua dentro, o lugar de quem conduz fica livre e a jogada some.
// O mapa e os nomes dos locais ficam, porque são a preparação e não a jogada.
async function finish(c) {
  if (await redis().get('sala:dono') !== c.eu.id) return;
  await redis().incr('sala:turno'); // primeiro, para nenhum risco novo entrar durante a limpeza
  const key = await itemsKey(), play = Object.entries(await redis().hgetall(key)).filter(([, v]) => JSON.parse(v).t !== 'nome').map(([id]) => id);
  const tx = redis().multi().del('sala:dono', 'sala:gente', 'sala:aprovados', 'sala:recusados', 'sala:liberados');
  if (play.length) tx.hdel(key, ...play);
  await tx.publish('sala', JSON.stringify({t: 'fim', _de: HERE})).exec();
  await refreshRights();
}
async function onMessage(c, m) {
  if (!c.eu) return m.t === 'entrar' && !c.trying ? (c.trying = true, enter(c, m)) : undefined;
  if (!inside.has(c)) return;
  if (m.t === 'ops') return onOps(c, m);
  if (m.t === 'traco' && c.pode) { const x = cleanTrace(m); return x && tell({t: 'traco', ...x}, c.key); }
  if (m.t === 'assumir' && !shared && c.eu.papel === 'apresentador') { await redis().set('sala:dono', c.eu.id, 'EX', 90); return tellPeople(); }
  if (!c.lider) return;
  if (m.t === 'camera') { const x = cleanCamera(m); return x && tell({t: 'camera', ...x}, c.key); }
  if (m.t === 'encerrar') return finish(c);
  if (m.t === 'nome') return editNames(c, m);
  if (m.t === 'decidir' && typeof m.id === 'string' && /^[0-9a-f]{12}$/.test(m.id) && m.id !== c.eu.id) return decide(m);
}

wss.on('connection', ws => {
  const c = {ws, key: crypto.randomBytes(6).toString('hex'), pode: false, lider: false, alive: true, busy: Promise.resolve(), count: 0};
  const late = setTimeout(() => { if (!c.eu) ws.close(4001); }, 10_000);
  const limit = setInterval(() => { c.count = 0; }, 1000);
  const pulse = setInterval(() => {
    if (!c.alive) return ws.terminate();
    c.alive = false;
    ws.ping();
    if (c.eu) beat(c).then(() => lead(c)).then(took => (took ? tellPeople() : catchUp(c))).catch(() => {});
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
    const was = [inside.delete(c), waiting.delete(c)].includes(true);
    if (was || c.eu) redis().hdel('sala:gente', c.key).then(tellPeople).catch(() => {});
  });
  if (!ready) ws.close(1011);
});

export default server;
