// Liga o mapa à sala: envia o que esta pessoa faz e aplica o que as outras fazem.
const $ = id => document.getElementById(id);
const PART = 2 * 1024 * 1024;

function login() {
  const box = document.createElement('div');
  box.id = 'entrada';
  box.innerHTML = `<form><h2>Mapa tático ao vivo</h2><p>Entre com a senha que você recebeu.</p>
    <label>Seu nome<input id="quem" maxlength="24" autocomplete="nickname" required></label>
    <label>Senha da sala<input id="senha" type="password" autocomplete="current-password" required></label>
    <button>Entrar</button><p id="erro" role="alert"></p></form>`;
  document.body.append(box);
  try { $('quem').value = localStorage.getItem('sala:nome') ?? ''; } catch {}
  ($('quem').value ? $('senha') : $('quem')).focus();
  return new Promise(ok => box.querySelector('form').addEventListener('submit', async e => {
    e.preventDefault();
    $('erro').textContent = '';
    try {
      const r = await fetch('/api/entrar', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({nome: $('quem').value, senha: $('senha').value})});
      const d = await r.json();
      if (!r.ok) throw new Error(d.erro);
      try { localStorage.setItem('sala:nome', $('quem').value); sessionStorage.setItem('sala:token', d.token); } catch {}
      box.remove();
      ok(d.token);
    } catch (x) { $('erro').textContent = x instanceof TypeError || !x.message ? 'Sem conexão com o servidor. Tente de novo.' : x.message; }
  }));
}

export async function start(app) {
  const {net, canvas, camera, controls} = app;
  let token = null;
  try { token = sessionStorage.getItem('sala:token'); } catch {}
  token ||= await login();

  let ws, me = {}, can = false, people = [], map = null, wait = 1000, follow = true, count = 0, loading = Promise.resolve();
  const pending = new Map(), traces = new Map();
  const say = m => { if (ws?.readyState === 1 && me.id) ws.send(JSON.stringify(m)); };
  const auth = () => ({authorization: 'Bearer ' + token});
  net.on = true;

  // ---------- barra da sala ----------
  const bar = document.createElement('button'), list = document.createElement('ul'), track = document.createElement('button');
  bar.id = 'sala'; list.id = 'gente'; list.hidden = true; track.id = 'seguir';
  bar.setAttribute('aria-expanded', 'false');
  document.querySelector('header').append(track, bar);
  document.querySelector('main').append(list);
  bar.addEventListener('click', () => { list.hidden = !list.hidden; bar.setAttribute('aria-expanded', String(!list.hidden)); });
  const setFollow = on => { follow = on; track.setAttribute('aria-pressed', String(on)); track.textContent = on ? 'Seguindo quem apresenta' : 'Seguir quem apresenta'; };
  track.addEventListener('click', () => setFollow(!follow));
  setFollow(true);
  function paint() {
    const on = ws?.readyState === 1 && me.id;
    bar.classList.toggle('ligada', Boolean(on));
    bar.textContent = on ? `Ao vivo: ${people.length} ${people.length === 1 ? 'pessoa' : 'pessoas'}` : 'Reconectando…';
    const lead = me.papel === 'apresentador';
    track.hidden = lead;
    document.body.classList.toggle('time', !lead);
    document.body.classList.toggle('assiste', !can);
    list.replaceChildren(...people.map(p => {
      const li = document.createElement('li'), name = document.createElement('span');
      name.textContent = p.nome + (p.id === me.id ? ' (você)' : '');
      li.append(name);
      if (lead && p.papel !== 'apresentador') {
        const b = document.createElement('button');
        b.textContent = p.pode ? 'Pode riscar' : 'Deixar riscar';
        b.setAttribute('aria-pressed', String(p.pode));
        b.addEventListener('click', () => say({t: 'liberar', id: p.id, pode: !p.pode}));
        li.append(b);
      } else li.append(p.papel === 'apresentador' ? 'Apresenta' : p.pode ? 'Pode riscar' : 'Assiste');
      return li;
    }));
    if (on && !can) app.say(map ? 'Você está assistindo. Arraste para girar e olhar por conta própria.' : 'Esperando quem apresenta abrir o mapa.');
  }

  // ---------- mapa ----------
  const digest = async f => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join('');
  net.map = async f => {
    if (me.papel !== 'apresentador') return;
    if (f.size > 8 * PART) return app.say('Na sala, o mapa pode ter até 16 MB.');
    const h = await digest(f), post = (q, body) => fetch(`/api/mapa?h=${h}${q}`, {method: 'POST', headers: auth(), body});
    const parts = Math.ceil(f.size / PART);
    for (let i = 0; i < parts; i++) {
      app.say(`Enviando o mapa para a sala: ${Math.round(i / parts * 100)}%`);
      const r = await post('&i=' + i, f.slice(i * PART, (i + 1) * PART));
      if (!r.ok) throw new Error('envio do mapa');
    }
    if (map?.h !== h) map = {h, own: true}; // já está na tela: não baixar de novo
    const r = await post('', JSON.stringify({nome: f.name, tam: f.size}));
    if (!r.ok) throw new Error('envio do mapa');
    map = {...(await r.json()).mapa, own: true};
  };
  async function getMap(m) {
    const saved = await app.recall('sala').catch(() => null);
    if (saved?.h === m.h) return saved.file;
    const parts = [];
    for (let i = 0; i < m.partes; i++) {
      app.say(`Baixando o mapa: ${Math.round(i / m.partes * 100)}%`);
      const r = await fetch(`/api/mapa?h=${m.h}&i=${i}`, {headers: auth()});
      if (!r.ok) throw new Error('mapa ' + r.status);
      parts.push(await r.blob());
    }
    const type = /\.png$/i.test(m.nome) ? 'image/png' : /\.jpe?g$/i.test(m.nome) ? 'image/jpeg' : /\.webp$/i.test(m.nome) ? 'image/webp' : '';
    const file = new File(parts, m.nome, {type});
    await app.keep('sala', {h: m.h, file}).catch(() => {});
    return file;
  }
  // Uma troca de mapa por vez; os riscos do estado entram depois que o mapa abre.
  function showMap(m, items) {
    loading = loading.then(async () => {
      if (m && map?.h !== m.h) {
        if (!await app.openFile(await getMap(m), true)) throw new Error('mapa');
        map = m;
        if (seen) onCamera(seen); // abrir o mapa volta a câmera ao início
        app.remote([], app.items().map(i => i.id));
      }
      $('convite').hidden = Boolean(map) || me.papel !== 'apresentador';
      if (items) {
        const now = new Set(items.map(i => i.id));
        app.remote(items, app.items().filter(i => !now.has(i.id)).map(i => i.id));
        for (const p of pending.values()) { app.remote(p.add, p.del); say(p); }
      }
      paint();
    }).catch(e => { console.error(e); app.say('Não consegui abrir o mapa da sala. Recarregue a página.'); });
    return loading;
  }

  // ---------- o que esta pessoa faz ----------
  net.ops = (add, del) => {
    if (!can || !map) return;
    const m = {t: 'ops', n: ++count, h: map.h, add, del};
    pending.set(m.n, m);
    say(m);
  };
  const sent = new Map(); // traço em andamento: quantos números já foram e quando
  net.trace = s => {
    if (!can || s.tool === 'nome') return;
    s.id ??= app.newId();
    const x = sent.get(s.id) ?? {n: 0, at: 0}, now = performance.now();
    clearTimeout(x.timer);
    if (s.p.length <= x.n) return;
    // O último pedaço também precisa sair quando a mão para.
    if (now - x.at < 120) { sent.set(s.id, {...x, timer: setTimeout(() => net.trace(s), 125 - (now - x.at))}); return; }
    const from = Math.max(0, x.n - 3);
    say({t: 'traco', id: s.id, cor: s.cor, laser: Boolean(s.laser), p: s.p.slice(from, from + 900)});
    sent.set(s.id, {n: Math.min(s.p.length, from + 900), at: now});
  };
  net.traceEnd = s => {
    if (!s.id || !sent.has(s.id)) return;
    clearTimeout(sent.get(s.id).timer);
    sent.delete(s.id);
    say({t: 'traco', id: s.id, fim: true});
  };
  let lastCam = '', camAt = 0, camTimer = 0;
  const sendCam = () => {
    camTimer = 0;
    const c = [...camera.position, ...controls.target].map(n => +n.toFixed(2)), local = app.place()?.name ?? '', key = c + local;
    if (key === lastCam) return;
    lastCam = key;
    camAt = performance.now();
    say({t: 'camera', c, local});
  };
  net.frame = () => { if (me.papel === 'apresentador' && !camTimer) camTimer = setTimeout(sendCam, Math.max(0, 200 - (performance.now() - camAt))); };

  // ---------- o que as outras fazem ----------
  function onTrace(m) {
    const old = traces.get(m.id);
    clearTimeout(old?.timer);
    const drop = () => { const x = traces.get(m.id); if (x?.o) app.unline(x.o); traces.delete(m.id); };
    if (m.fim) { if (old) old.timer = setTimeout(drop, old.laser ? 1200 : 150); return; }
    const p = old ? [...old.p, ...m.p] : m.p;
    if (old?.o) app.unline(old.o);
    traces.set(m.id, {p, laser: m.laser, o: p.length >= 6 ? app.line(p, m.cor, m.laser ? 8 : 5) : null, timer: setTimeout(drop, 8000)});
  }
  let seen = null;
  function onCamera(m) {
    seen = m;
    if (!follow || me.papel === 'apresentador') return;
    controls.minDistance = 6;
    app.moveCamera(camera.position.clone().fromArray(m.c), controls.target.clone().fromArray(m.c, 3), 260);
    app.say(m.local ? `Quem apresenta abriu: ${m.local}` : can ? '' : 'Você está assistindo. Arraste para girar e olhar por conta própria.');
  }
  const loose = e => { if (follow && me.papel !== 'apresentador' && e.target === canvas && (e.type === 'wheel' || !can || app.tool() === 'girar' || e.button)) { setFollow(false); app.stopCamera(); } };
  addEventListener('pointerdown', loose, true);
  addEventListener('wheel', loose, {capture: true, passive: true});

  function onMessage(m) {
    if (m.t === 'estado') { me = m.eu; can = me.papel === 'apresentador'; wait = 1000; lastCam = ''; showMap(m.mapa, m.itens); paint(); }
    else if (m.t === 'gente') {
      const more = m.gente.length > people.length;
      people = m.gente;
      const could = can;
      can = me.papel === 'apresentador' || Boolean(people.find(p => p.id === me.id)?.pode);
      if (could && !can) app.pick('girar');
      paint();
      if (!could && can && me.papel !== 'apresentador') { app.pick('risco'); }
      if (more && me.papel === 'apresentador') { lastCam = ''; net.frame(); } // quem chega já vê o mesmo ponto
    }
    else if (m.t === 'ops') loading.then(() => { if (m.h === map?.h) app.remote(m.add, m.del); });
    else if (m.t === 'ok') pending.delete(m.n);
    else if (m.t === 'recusa') { pending.delete(m.n); ws.close(); } // volta ao estado do servidor
    else if (m.t === 'traco') onTrace(m);
    else if (m.t === 'camera') onCamera(m);
    else if (m.t === 'mapa' && !(map?.own && map.h === m.mapa.h)) showMap(m.mapa, null).then(() => ws.close()); // reconecta para buscar os riscos deste mapa
    else if (m.t === 'mapa') ws.close();
    else if (m.t === 'fora') { try { sessionStorage.removeItem('sala:token'); } catch {} location.reload(); }
  }
  // A Vercel encerra cada conexão em alguns minutos: reconectar faz parte do uso normal.
  function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`);
    const mine = ws;
    mine.addEventListener('open', () => mine.send(JSON.stringify({t: 'entrar', token})));
    mine.addEventListener('message', e => { if (mine === ws) onMessage(JSON.parse(e.data)); });
    mine.addEventListener('close', () => {
      const quick = Boolean(me.id);
      me = {...me, id: undefined};
      setTimeout(paint, 1500);
      setTimeout(connect, quick ? 150 : wait);
      wait = Math.min(wait * 2, 15000);
    });
  }
  app.sample();
  $('convite').hidden = true;
  app.say('Entrando na sala…');
  connect();
}
