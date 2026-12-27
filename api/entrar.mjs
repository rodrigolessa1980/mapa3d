import crypto from 'node:crypto';
import {answer, bySite, listedName, makeToken, names, problem, readTicket, ready, redis, roleFor, turn} from '../lib/base.mjs';

// A tela de entrada avisa se o banco não responde. Um teste por minuto basta, para não gastar a cota do Redis.
let bank, tested = 0;
function bankProblem() {
  if (Date.now() - tested > 60e3) {
    tested = Date.now();
    let late;
    bank = Promise.race([redis().ping(), new Promise((_, no) => { late = setTimeout(no, 5000); })])
      .then(() => '', () => 'O banco Redis não respondeu. Confira a conexão dele na Vercel.')
      .finally(() => clearTimeout(late));
  }
  return bank;
}
export const GET = async () => answer({site: bySite, erro: problem || await bankProblem()});

export async function POST(req) {
  if (!ready) return answer({erro: problem}, 503);
  const {senha, nome, bilhete} = await req.json().catch(() => ({}));
  if (bilhete) {
    const t = readTicket(bilhete);
    // Cada bilhete vale uma vez e por poucos minutos.
    if (!t || !await redis().set('bilhete:' + t.uso, '1', 'EX', 600, 'NX')) return answer({erro: 'Este acesso venceu. Abra o mapa de novo pelo site.'}, 401);
    return answer({papel: 'time', token: makeToken({id: t.id, nome: t.nome, papel: 'time', turno: await turn()}, 4)});
  }
  const name = String(nome ?? '').trim().slice(0, 24);
  if (!name || typeof senha !== 'string') return answer({erro: 'Preencha o nome e a senha.'}, 400);
  const papel = roleFor(senha, name), known = papel === 'apresentador' ? name : listedName(name, await names());
  if (!papel || !known) {
    // A mesma resposta para nome e senha, para não revelar quem está na lista.
    return answer({erro: 'Nome ou senha errados.'}, 401);
  }
  return answer({papel, token: makeToken({id: crypto.randomBytes(6).toString('hex'), nome: known, papel, turno: await turn()})});
}
