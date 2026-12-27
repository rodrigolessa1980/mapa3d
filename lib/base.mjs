import crypto from 'node:crypto';
import Redis from 'ioredis';

const {SENHA_TIME, SENHA_APRESENTADOR} = process.env;
const REDIS_URL = process.env.REDIS_URL ?? process.env.KV_URL; // a integração pode usar um nome ou outro
export const ready = Boolean(SENHA_TIME && SENHA_APRESENTADOR && REDIS_URL && SENHA_TIME !== SENHA_APRESENTADOR);

let main;
export const newRedis = () => new Redis(REDIS_URL, {maxRetriesPerRequest: 3});
export const redis = () => (main ??= newRedis().on('error', e => console.error('redis', e.message)));

const sha = t => crypto.createHash('sha256').update(String(t)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
export function roleFor(password) {
  if (same(password, SENHA_APRESENTADOR)) return 'apresentador';
  if (same(password, SENHA_TIME)) return 'time';
  return null;
}

// Trocar qualquer senha derruba todas as entradas antigas.
const key = () => sha(`mapa-tatico\n${SENHA_TIME}\n${SENHA_APRESENTADOR}`);
const sign = body => crypto.createHmac('sha256', key()).update(body).digest('base64url');
export function makeToken(data) {
  const body = Buffer.from(JSON.stringify({...data, ate: Date.now() + 12 * 3600e3})).toString('base64url');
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
export const who = req => readToken((req.headers.get('authorization') ?? '').replace(/^Bearer /, ''));
export const answer = (data, status = 200) => Response.json(data, {status, headers: {'cache-control': 'no-store'}});
