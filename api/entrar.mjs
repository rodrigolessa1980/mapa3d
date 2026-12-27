import crypto from 'node:crypto';
import {answer, bySite, listedName, makeToken, problem, readTicket, ready, redis, roleFor} from '../lib/base.mjs';

export const GET = async () => answer({site: bySite, erro: problem});

export async function POST(req) {
  if (!ready) return answer({erro: problem}, 503);
  const {senha, nome, bilhete} = await req.json().catch(() => ({}));
  if (bilhete) {
    const t = readTicket(bilhete);
    // Cada bilhete vale uma vez e por poucos minutos.
    if (!t || !await redis().set('bilhete:' + t.uso, '1', 'EX', 600, 'NX')) return answer({erro: 'Este acesso venceu. Abra o mapa de novo pelo site.'}, 401);
    return answer({papel: 'time', token: makeToken({id: t.id, nome: t.nome, papel: 'time'}, 4)});
  }
  const name = String(nome ?? '').trim().slice(0, 24);
  if (!name || typeof senha !== 'string') return answer({erro: 'Preencha o nome e a senha.'}, 400);
  const papel = roleFor(senha, name), known = papel === 'apresentador' ? name : listedName(name);
  if (!papel || !known) {
    // A mesma resposta para nome e senha, para não revelar quem está na lista.
    return answer({erro: 'Nome ou senha errados.'}, 401);
  }
  return answer({papel, token: makeToken({id: crypto.randomBytes(6).toString('hex'), nome: known, papel})});
}
