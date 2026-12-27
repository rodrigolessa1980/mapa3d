import {answer, isIn, isLeader, ready, redis, who} from '../lib/base.mjs';

// O arquivo do mapa fica no Redis em pedaços, porque a Vercel limita cada pedido a 4,5 MB.
const PART = 2 * 1024 * 1024, MAX = 8; // até 16 MB
const id = u => (/^[0-9a-f]{64}$/.test(u.searchParams.get('h') ?? '') ? u.searchParams.get('h') : null);
const part = u => (/^[0-7]$/.test(u.searchParams.get('i') ?? '') ? Number(u.searchParams.get('i')) : null);

export async function GET(req) {
  const eu = ready && await who(req);
  if (!eu) return answer({erro: 'Entre com a senha.'}, 401);
  if (!await isIn(eu)) return answer({erro: 'Espere a aprovação de quem apresenta.'}, 403);
  const u = new URL(req.url), h = id(u), i = part(u);
  if (!h || i === null) return answer({erro: 'pedido inválido'}, 400);
  const data = await redis().getBuffer(`mapa:${h}:${i}`);
  if (!data) return answer({erro: 'mapa não encontrado'}, 404);
  return new Response(data, {headers: {'content-type': 'application/octet-stream', 'cache-control': 'private, no-store'}});
}

export async function POST(req) {
  const eu = ready && await who(req);
  if (!eu || !await isLeader(eu)) return answer({erro: 'Só quem apresenta troca o mapa.'}, 403);
  const u = new URL(req.url), h = id(u), i = part(u);
  if (!h) return answer({erro: 'pedido inválido'}, 400);
  if (i !== null) {
    const data = Buffer.from(await req.arrayBuffer());
    if (!data.length || data.length > PART) return answer({erro: 'pedaço inválido'}, 413);
    // Um envio que para no meio some sozinho, mas nunca o mapa que a sala já usa.
    if (JSON.parse(await redis().get('sala:mapa') ?? 'null')?.h === h) return answer({ok: true});
    await redis().set(`mapa:${h}:${i}`, data, 'EX', 3600);
    return answer({ok: true});
  }
  const {nome, tam} = await req.json().catch(() => ({})), partes = Math.ceil(tam / PART);
  if (!(partes >= 1 && partes <= MAX)) return answer({erro: 'O mapa pode ter até 16 MB.'}, 413);
  const keys = Array.from({length: partes}, (_, n) => `mapa:${h}:${n}`);
  if (await redis().exists(...keys) !== partes) return answer({erro: 'envio incompleto'}, 409);
  const mapa = {h, nome: String(nome).slice(0, 120), tam, partes};
  const old = JSON.parse(await redis().get('sala:mapa') ?? 'null');
  const m = redis().multi();
  for (const k of keys) m.persist(k);
  m.set('sala:mapa', JSON.stringify(mapa)).publish('sala', JSON.stringify({t: 'mapa', mapa}));
  if (old && old.h !== h) for (let n = 0; n < old.partes; n++) m.del(`mapa:${old.h}:${n}`);
  await m.exec();
  return answer({mapa});
}
