import crypto from 'node:crypto';
import Redis from 'ioredis';

const {SENHA_TIME, APRESENTADOR, SEGREDO_SITE, USUARIOS} = process.env;
// Com APRESENTADOR, a senha de quem apresenta pode ser a mesma do time: o nome é que diz quem conduz.
const SENHA_APRESENTADOR = process.env.SENHA_APRESENTADOR || (APRESENTADOR && SENHA_TIME);
const REDIS_URL = process.env.REDIS_URL ?? process.env.KV_URL; // a integração pode usar um nome ou outro
// Com SEGREDO_SITE, o time só entra pelo site que chama a sala, e a senha do time deixa de valer.
export const bySite = Boolean(SEGREDO_SITE);
// Todo o time sabe a senha de quem apresenta, então ela sozinha não dá nenhum direito enquanto alguém conduz a sala.
export const shared = Boolean(SENHA_TIME) && SENHA_TIME === SENHA_APRESENTADOR;

// Só os nomes do que falta, nunca os valores.
const missing = [
  !bySite && !SENHA_TIME && 'SENHA_TIME',
  !process.env.SENHA_APRESENTADOR && !APRESENTADOR && 'SENHA_APRESENTADOR',
  shared && !APRESENTADOR && 'APRESENTADOR (o nome de quem conduz, porque as duas senhas são iguais)',
  !REDIS_URL && 'REDIS_URL',
].filter(Boolean);
export const problem = missing.length ? `Falta criar na Vercel: ${missing.join(', ')}. Depois, faça um novo deploy.`
  : bySite && SEGREDO_SITE.length < 32 ? 'SEGREDO_SITE precisa ter pelo menos 32 caracteres.'
  : '';
export const ready = !problem;

// USUARIOS é opcional: nomes separados por vírgula, ponto e vírgula ou linha. Com ela, a senha do time só vale para esses nomes.
const plain = n => String(n).normalize('NFC').trim().toLowerCase();
const listed = new Map((USUARIOS ?? '').split(/[,;\n]/).map(n => n.trim()).filter(Boolean).map(n => [plain(n), n.slice(0, 24)]));
export const sameName = (a, b) => plain(a) === plain(b);

let main;
export const newRedis = () => new Redis(REDIS_URL, {maxRetriesPerRequest: 3});
export const redis = () => (main ??= newRedis().on('error', e => console.error('redis', e.message)));

// USUARIOS é o ponto de partida. O que quem conduz muda na sala fica em sala:nomes: o nome, se entrou, ou vazio, se saiu.
export const MAX_NAMES = 60;
export async function names() {
  if (bySite || !listed.size) return null; // sem lista, qualquer nome entra
  const now = new Map(listed);
  for (const [k, v] of Object.entries(await redis().hgetall('sala:nomes'))) if (v) now.set(k, v); else now.delete(k);
  return now;
}
export const listedName = (name, now) => (now ? now.get(plain(name)) ?? null : name);
export const isFixed = name => Boolean(APRESENTADOR) && sameName(name, APRESENTADOR);
export const allowed = (eu, now) => eu.papel === 'apresentador' || listedName(eu.nome, now) !== null;
export const setName = (name, on) => redis().hset('sala:nomes', plain(name), on ? name : '');

const sha = t => crypto.createHash('sha256').update(String(t)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
export function roleFor(password, name) {
  if (same(password, SENHA_APRESENTADOR) && (!APRESENTADOR || sameName(name, APRESENTADOR))) return 'apresentador';
  if (!bySite && same(password, SENHA_TIME)) return 'time';
  return null;
}

// Bilhete que o site assina para um membro: base64url(JSON {id, nome, ate}) + "." + HMAC-SHA256 em base64url.
export function readTicket(ticket) {
  const [body, mark, extra] = String(ticket).split('.');
  if (!bySite || !body || !mark || extra !== undefined || !same(mark, crypto.createHmac('sha256', SEGREDO_SITE).update(body).digest('base64url'))) return null;
  try {
    const {id, nome, ate} = JSON.parse(Buffer.from(body, 'base64url'));
    const left = ate - Date.now(), name = String(nome ?? '').trim().slice(0, 24);
    if (!['string', 'number'].includes(typeof id) || id === '' || !name || !(left > 0 && left <= 5 * 60e3)) return null;
    // O mesmo membro tem sempre o mesmo número aqui, então a aprovação vale quando ele volta.
    return {id: sha('membro:' + id).toString('hex').slice(0, 12), nome: name, uso: sha(ticket).toString('hex').slice(0, 32)};
  } catch { return null; }
}

// Trocar qualquer senha ou o nome de quem apresenta derruba todas as entradas antigas.
const key = () => sha(`mapa-tatico\n${SENHA_TIME}\n${SENHA_APRESENTADOR}\n${SEGREDO_SITE}\n${APRESENTADOR}`);
const sign = body => crypto.createHmac('sha256', key()).update(body).digest('base64url');
export function makeToken(data, hours = 12) {
  const body = Buffer.from(JSON.stringify({...data, ate: Date.now() + hours * 3600e3})).toString('base64url');
  return `${body}.${sign(body)}`;
}
export function readToken(token) {
  const [body, mark] = String(token ?? '').split('.');
  if (!body || !mark || !same(mark, sign(body))) return null;
  try {
    const d = JSON.parse(Buffer.from(body, 'base64url'));
    return d.ate > Date.now() ? d : null;
  } catch { return null; }
}
// Cada treino encerrado aumenta o turno, e uma entrada só vale no turno em que foi feita.
export const turn = async () => Number(await redis().get('sala:turno') ?? 0);
export const isOver = (eu, now) => (eu.turno ?? 0) !== now;
export async function who(req) {
  const eu = readToken((req.headers.get('authorization') ?? '').replace(/^Bearer /, ''));
  return eu && !isOver(eu, await turn()) ? eu : null;
}
export const answer = (data, status = 200) => Response.json(data, {status, headers: {'cache-control': 'no-store'}});

// Quem entrou com a senha de apresentador já está aprovado, a menos que o time use a mesma senha: aí, só quem conduz.
export const hasKey = (eu, leader) => eu.papel === 'apresentador' && (!shared || eu.id === leader);
export async function isIn(eu) {
  const [leader, ok, now] = await Promise.all([redis().get('sala:dono'), redis().sismember('sala:aprovados', eu.id), names()]);
  return hasKey(eu, leader) || Boolean(ok && allowed(eu, now));
}
export const isLeader = async eu => eu.papel === 'apresentador' && await redis().get('sala:dono') === eu.id;
