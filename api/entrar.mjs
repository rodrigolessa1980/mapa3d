import crypto from 'node:crypto';
import {answer, bySite, makeToken, readTicket, ready, redis, roleFor} from '../lib/base.mjs';

export const GET = async () => answer({site: bySite});

export async function POST(req) {
  if (!ready) return answer({erro: 'Falta configurar as senhas ou o banco Redis no projeto da Vercel.'}, 503);
  const {senha, nome, bilhete} = await req.json().catch(() => ({}));
  if (bilhete) {
    const t = readTicket(bilhete);
    // Cada bilhete vale uma vez e por poucos minutos.
    if (!t || !await redis().set('bilhete:' + t.uso, '1', 'EX', 600, 'NX')) return answer({erro: 'Este acesso venceu. Abra o mapa de novo pelo site.'}, 401);
    return answer({papel: 'time', token: makeToken({id: t.id, nome: t.nome, papel: 'time'}, 4)});
  }
  const name = String(nome ?? '').trim().slice(0, 24);
  if (!name || typeof senha !== 'string') return answer({erro: 'Preencha o nome e a senha.'}, 400);
  // No máximo 15 senhas erradas por endereço a cada 10 minutos.
  const ip = (req.headers.get('x-forwarded-for') ?? 'local').split(',')[0].trim();
  const slot = 'erros:' + crypto.createHash('sha256').update(ip).digest('hex').slice(0, 24);
  if (Number(await redis().get(slot)) >= 15) return answer({erro: 'Muitas tentativas. Espere 10 minutos.'}, 429);
  const papel = roleFor(senha);
  if (!papel) {
    await redis().multi().incr(slot).expire(slot, 600).exec();
    return answer({erro: 'Senha errada.'}, 401);
  }
  return answer({papel, token: makeToken({id: crypto.randomBytes(6).toString('hex'), nome: name, papel})});
}
