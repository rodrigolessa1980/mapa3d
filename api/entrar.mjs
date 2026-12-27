import crypto from 'node:crypto';
import {answer, makeToken, ready, redis, roleFor} from '../lib/base.mjs';

export async function POST(req) {
  if (!ready) return answer({erro: 'Falta configurar as senhas ou o Redis no projeto da Vercel.'}, 503);
  const {senha, nome} = await req.json().catch(() => ({}));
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
