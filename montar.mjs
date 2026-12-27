// Monta public/ a partir do mapa (mapa/) e da sala (cliente/). Nenhum mapa vai junto: quem apresenta abre o arquivo na sala.
import fs from 'node:fs';
const cut = (s, a, b) => { if (s.split(a).length !== 2) throw new Error('trecho não encontrado: ' + a); return s.replace(a, () => b); };
let html = fs.readFileSync('mapa/index.html', 'utf8');
const at = html.indexOf('// INICIO:'), end = html.lastIndexOf('</script>');
html = html.slice(0, at) + `const {start} = await import('./sala.js');
await start({net, canvas, camera, controls, say, pick, openFile, remote, moveCamera, newId,
  items: () => items, tool: () => tool, place: () => place,
  noMap,
  stopCamera() { flight++; controls.enabled = true; },
  line(p, cor, w) { const o = lineObject(p, cor, w); layer.add(o); draw(); return o; },
  unline(o) { layer.remove(o); dispose(o); draw(); },
  keep: (k, v) => store('readwrite', s => v ? s.put(v, k) : s.delete(k)), recall: k => store('readonly', s => s.get(k))});
` + html.slice(end);
html = cut(html, '</style>', fs.readFileSync('cliente/sala.css', 'utf8') + '</style>');
html = cut(html, 'Ele fica só neste navegador e volta sozinho da próxima vez.', 'Basta uma vez: ele fica guardado na sala, e todos já entram nele.');
html = cut(html, '<title>Mapa tático 3D</title>', '<title>Mapa tático ao vivo</title>\n<meta name="robots" content="noindex">');
html = html.replace(/<meta name="claude:search"[^>]*>\n?/, '');
fs.rmSync('public', {recursive: true, force: true});
fs.cpSync('mapa/vendor', 'public/vendor', {recursive: true});
fs.writeFileSync('public/index.html', html);
fs.copyFileSync('cliente/sala.js', 'public/sala.js');
