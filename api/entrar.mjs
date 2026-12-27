import crypto from 'node:crypto';
import {answer, bySite, listedName, makeToken, problem, readTicket, ready, redis, roleFor} from '../lib/base.mjs';

export const GET = async () => answer({site: bySite});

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
  // A senha do time pode ser curta: 8 erros por endereço e 40 no total, a cada 10 minutos.
  // Passado o total, só a senha de apresentador entra, para um ataque não trancar quem conduz a sala.
  const ip = (req.headers.get('x-forwarded-for') ?? 'local').split(',')[0].trim();
  const slot = 'erros:' + crypto.createHash('sha256').update(ip).digest('hex').slice(0, 24);
  const [mine, all] = (await redis().mget(slot, 'erros:todos')).map(Number);
  if (mine >= 8) return answer({erro: 'Muitas tentativas. Espere 10 minutos.'}, 429);
  const papel = roleFor(senha), known = papel === 'apresentador' ? name : listedName(name);
  if (papel !== 'apresentador' && all >= 40) return answer({erro: 'Muitas tentativas na sala. Espere 10 minutos.'}, 429);
  if (!papel || !known) {
    // A mesma resposta para nome e senha, para não revelar quem está na lista.
    await redis().multi().set(slot, 0, 'EX', 600, 'NX').incr(slot).set('erros:todos', 0, 'EX', 600, 'NX').incr('erros:todos').exec();
    return answer({erro: 'Nome ou senha errados.'}, 401);
  }
  return answer({papel, token: makeToken({id: crypto.randomBytes(6).toString('hex'), nome: known, papel})});
}
