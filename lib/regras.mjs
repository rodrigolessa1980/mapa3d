// O servidor só aceita riscos neste formato, venha de quem vier.
const num = (p, min, max) => Array.isArray(p) && p.length >= min && p.length <= max && p.length % 3 === 0 && p.every(n => Number.isFinite(n) && Math.abs(n) < 5000);
export const okId = i => typeof i === 'string' && /^[a-z0-9]{6,16}$/.test(i);
const okColor = c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
export function cleanItem(i) {
  if (!i || !okId(i.id)) return null;
  const {id, t, cor, p, txt} = i;
  if (t === 'risco' || t === 'seta') return okColor(cor) && num(p, 6, 9000) ? {id, t, cor, p} : null;
  if (t === 'pino') return okColor(cor) && num(p, 3, 3) && /^[1-4X]$/.test(txt) ? {id, t, cor, p, txt} : null;
  if (t === 'nome') return num(p, 6, 6) && typeof txt === 'string' && txt.trim() && txt.length <= 28 ? {id, t, p, txt} : null;
  return null;
}
export function cleanTrace(m) {
  if (!okId(m.id)) return null;
  if (m.fim) return {id: m.id, fim: true};
  return okColor(m.cor) && num(m.p, 3, 900) ? {id: m.id, cor: m.cor, laser: Boolean(m.laser), p: m.p} : null;
}
export function cleanCamera(m) {
  if (!Array.isArray(m.c) || m.c.length !== 6 || !m.c.every(n => Number.isFinite(n) && Math.abs(n) < 5000)) return null;
  return {c: m.c, local: typeof m.local === 'string' ? m.local.slice(0, 28) : ''};
}
