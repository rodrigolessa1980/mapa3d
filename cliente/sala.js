// Liga o mapa à sala: envia o que esta pessoa faz e aplica o que as outras fazem.
const $ = id => document.getElementById(id);
const PART = 2 * 1024 * 1024;

// O site que chama a sala manda o bilhete depois do #, que o navegador não envia a servidor nenhum.
async function fromSite() {
  const ticket = new URLSearchParams(location.hash.slice(1)).get('bilhete');
  if (!ticket) return null;
  history.replaceState(null, '', location.pathname);
  try {
    const r = await fetch('/api/entrar', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({bilhete: ticket})});
    if (!r.ok) return null;
    const {token} = await r.json();
    try { sessionStorage.setItem('sala:token', token); } catch {}
    return token;
  } catch { return null; }
}

async function login() {
  const {site, erro} = await fetch('/api/entrar').then(r => r.json()).catch(() => ({}));
  const box = document.createElement('div');
  box.id = 'entrada';
  box.innerHTML = `<form><h2>Mapa tático ao vivo</h2><p>${site ? 'Membros entram pelo site, já com o login feito. Aqui, só quem apresenta entra com senha.' : 'Entre com a senha que você recebeu.'}</p>
    <label>Seu nome<input id="quem" maxlength="24" autocomplete="nickname" required></label>
    <label>${site ? 'Senha de apresentador' : 'Senha da sala'}<input id="senha" type="password" autocomplete="current-password" required></label>
    <button>Entrar</button><p id="erro" role="alert"></p></form>`;
  document.body.append(box);
  let ended = false;
  try { ended = sessionStorage.getItem('sala:fim'); sessionStorage.removeItem('sala:fim'); } catch {}
  if (ended) box.querySelector('form p').textContent = 'O treino foi encerrado. Para o próximo, entre de novo.';
  $('erro').textContent = erro ?? '';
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
  let token = await fromSite();
  if (!token) try { token = sessionStorage.getItem('sala:token'); } catch {}
  token ||= await login();

  let ws, me = {}, can = false, lead = false, people = [], queue = [], map = null, wait = 1000, follow = true, count = 0, loading = Promise.resolve();
  const pending = new Map(), traces = new Map();
  const say = m => { if (ws?.readyState === 1 && me.id) ws.send(JSON.stringify(m)); };
  const auth = () => ({authorization: 'Bearer ' + token});
  net.on = true;

  let stop = false;
  const forget = () => { try { sessionStorage.removeItem('sala:token'); } catch {} app.keep('sala', null).catch(() => {}); };
  // Tela por cima do mapa enquanto a pessoa espera ou depois que sai.
  const cover = document.createElement('div');
  cover.id = 'espera'; cover.hidden = true;
  cover.setAttribute('role', 'status');
  document.body.append(cover);
  function hold(title, text, again) {
    cover.hidden = !title;
    if (!title) { me.known = true; return; }
    const h = document.createElement('h2'), p = document.createElement('p'), box = document.createElement('div');
    h.textContent = title; p.textContent = text;
    box.append(h, p);
    if (again) { const b = document.createElement('button'); b.textContent = 'Pedir de novo'; b.addEventListener('click', () => location.reload()); box.append(b); }
    cover.replaceChildren(box);
  }

  // ---------- barra da sala ----------
  const bar = document.createElement('button'), list = document.createElement('ul'), track = document.createElement('button');
  const panel = document.createElement('div');
  bar.id = 'sala'; panel.id = 'gente'; panel.hidden = true; track.id = 'seguir';
  bar.setAttribute('aria-expanded', 'false');
  const state = document.createElement('span'); // o que esta pessoa pode fazer, sempre à vista
  state.id = 'estado'; state.hidden = true;
  const quit = document.createElement('button'), ask = document.createElement('dialog');
  quit.id = 'encerrar'; quit.hidden = true; quit.textContent = 'Encerrar treino';
  ask.id = 'confirma';
  ask.setAttribute('aria-labelledby', 'confirma-titulo');
  ask.innerHTML = `<form method="dialog"><h2 id="confirma-titulo">Encerrar o treino?</h2>
    <p>Todos saem da sala, inclusive você, e a jogada é apagada para sempre. O mapa e os nomes dos locais ficam.</p>
    <button value="nao" autofocus>Continuar o treino</button><button value="sim">Encerrar para todos</button></form>`;
  document.body.append(ask);
  quit.addEventListener('click', () => { ask.returnValue = ''; ask.showModal(); });
  ask.addEventListener('close', () => { if (ask.returnValue === 'sim') say({t: 'encerrar'}); });
  document.querySelector('header').append(track, state, bar, quit);
  document.querySelector('main').append(panel);
  // Lista de quem pode entrar: fica fora de "list", que é refeita a cada aviso e apagaria o que está sendo digitado.
  const team = document.createElement('section');
  team.id = 'time'; team.hidden = true;
  team.innerHTML = `<form><label for="novo-nome">Adicionar pessoa ao time</label>
    <div><input id="novo-nome" maxlength="24" autocomplete="off" autocapitalize="none" placeholder="Nome para entrar" required><button>Adicionar</button></div>
    <p role="status"></p></form><details><summary></summary><ul></ul></details>`;
  panel.append(list, team);
  const field = team.querySelector('input'), told = team.querySelector('p');
  let names = null, asking = '';
  const same = (a, b) => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
  field.addEventListener('keydown', e => e.stopPropagation()); // Ctrl+Z aqui desfaz só o texto
  team.querySelector('form').addEventListener('submit', e => {
    e.preventDefault();
    const nome = field.value.replace(/\s+/g, ' ').trim();
    if (!nome) return;
    if (names?.some(n => same(n.nome, nome))) { told.textContent = `${nome} já está na lista.`; return; }
    if (names?.length >= 60) { told.textContent = 'A lista já tem 60 nomes. Tire um antes.'; return; }
    asking = nome;
    told.textContent = 'Adicionando…';
    say({t: 'nome', nome, por: true});
  });
  function paintNames() {
    team.hidden = !lead || !names;
    if (team.hidden) return;
    if (asking && names.some(n => same(n.nome, asking))) {
      told.textContent = `Pronto: ${asking} já pode entrar com a senha do time.`;
      if (same(field.value.trim(), asking)) field.value = '';
      asking = '';
    }
    team.querySelector('summary').textContent = `Ver quem pode entrar (${names.length})`;
    team.querySelector('ul').replaceChildren(...names.map(n => {
      const li = document.createElement('li'), t = document.createElement('span');
      t.textContent = n.nome;
      li.append(t);
      if (n.fixo) li.append('Conduz a sala');
      else {
        const b = document.createElement('button');
        b.textContent = 'Tirar da lista';
        b.setAttribute('aria-label', `Tirar ${n.nome} da lista`);
        b.addEventListener('click', () => { told.textContent = `${n.nome} saiu da lista.`; say({t: 'nome', nome: n.nome, por: false}); });
        li.append(b);
      }
      return li;
    }));
  }
  bar.addEventListener('click', () => { panel.hidden = !panel.hidden; bar.setAttribute('aria-expanded', String(!panel.hidden)); });
  const setFollow = on => { follow = on; track.setAttribute('aria-pressed', String(on)); track.innerHTML = `${on ? 'Seguindo' : 'Seguir'}<span class="tipos">&nbsp;quem apresenta</span>`; };
  track.addEventListener('click', () => { setFollow(!follow); if (follow && seen) onCamera(seen); });
  setFollow(true);
  function paint() {
    const on = ws?.readyState === 1 && me.id;
    bar.classList.toggle('ligada', Boolean(on));
    bar.classList.toggle('pedidos', queue.length > 0);
    bar.innerHTML = on && queue.length ? `${queue.length} ${queue.length === 1 ? 'pedido' : 'pedidos'} para entrar` : on ? `Ao vivo: ${people.length}<span class="tipos">&nbsp;${people.length === 1 ? 'pessoa' : 'pessoas'}</span>` : 'Reconectando…';
    track.hidden = lead;
    state.hidden = lead || !on;
    state.className = can ? 'pode' : '';
    state.textContent = can ? 'Você pode riscar' : 'Você só assiste';
    quit.hidden = !lead || !on;
    if (quit.hidden && ask.open) ask.close('nao');
    document.body.classList.toggle('time', !lead);
    document.body.classList.toggle('assiste', !can);
    // Ao lado do nome fica o estado; nos botões, só o que acontece ao clicar.
    const row = (name, note, ...buttons) => {
      const li = document.createElement('li'), t = document.createElement('span'), side = document.createElement('div');
      t.textContent = name;
      if (note) {
        const s = document.createElement('small');
        s.textContent = note;
        if (note !== 'Só assiste') s.className = 'pode';
        t.append(s);
      }
      side.append(...buttons);
      li.append(t, side);
      return li;
    };
    const act = (text, id, acao) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.addEventListener('click', () => say({t: 'decidir', id, acao}));
      return b;
    };
    const rows = queue.map(p => row(p.nome + (p.repetido ? ' (nome repetido: confira quem é)' : ''), '', act('Aprovar', p.id, 'aprovar', true), act('Recusar', p.id, 'remover')));
    if (queue.length > 1 && !queue.some(p => p.repetido)) {
      const all = document.createElement('button');
      all.textContent = `Aprovar os ${queue.length}`;
      all.addEventListener('click', () => { for (const p of queue) say({t: 'decidir', id: p.id, acao: 'aprovar'}); });
      rows.push(row('', '', all));
    }
    for (const p of people) {
      const name = p.nome + (p.id === me.id ? ' (você)' : '');
      const note = p.lider ? 'Apresenta' : p.pode ? 'Pode riscar' : 'Só assiste';
      if (lead && !p.chave) rows.push(row(name, note, act(p.pode ? 'Tirar permissão' : 'Deixar riscar', p.id, p.pode ? 'bloquear' : 'liberar'), act('Remover', p.id, 'remover')));
      else rows.push(row(name, note));
    }
    if (me.chave && !lead) {
      const b = document.createElement('button');
      b.textContent = 'Assumir a sala';
      b.addEventListener('click', () => say({t: 'assumir'}));
      rows.push(row('', '', b));
    }
    list.replaceChildren(...rows);
    paintNames();
    if (on && !can) app.say(map ? 'Você está assistindo. Arraste para girar e olhar por conta própria.' : 'Esperando quem apresenta abrir o mapa.');
  }

  // ---------- mapa ----------
  const digest = async f => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join('');
  net.map = async f => {
    if (!lead) return;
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
    if (m && !map) { me.known = true; hold('Abrindo o mapa…', 'Na primeira vez demora um pouco mais.'); }
    loading = loading.then(async () => {
      if (m && map?.h !== m.h) {
        if (!await app.openFile(await getMap(m), true)) throw new Error('mapa');
        map = m;
        if (seen) onCamera(seen); // abrir o mapa volta a câmera ao início
        app.remote([], app.items().map(i => i.id));
      }
      $('convite').hidden = Boolean(map) || !lead;
      if (items) {
        const now = new Set(items.map(i => i.id));
        app.remote(items, app.items().filter(i => !now.has(i.id)).map(i => i.id));
        for (const p of pending.values()) { app.remote(p.add, p.del); say(p); }
      }
      paint();
    }).catch(e => { console.error(e); app.say('Não consegui abrir o mapa da sala. Recarregue a página.'); }).finally(() => { if (!stop) hold(''); });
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
  net.frame = () => { if (lead && !camTimer) camTimer = setTimeout(sendCam, Math.max(0, 200 - (performance.now() - camAt))); };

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
  let seen = null, at = '';
  function onCamera(m) {
    seen = m;
    if (!follow || lead) return;
    controls.minDistance = 6;
    app.moveCamera(camera.position.clone().fromArray(m.c), controls.target.clone().fromArray(m.c, 3), 260);
    if (m.local === at) return;
    at = m.local;
    app.say(m.local ? `Quem apresenta abriu: ${m.local}` : can ? '' : 'Você está assistindo. Arraste para girar e olhar por conta própria.');
  }
  // Quem mexe no mapa ou risca fica com a própria câmera, até tocar em "Seguir quem apresenta".
  const free = () => { if (follow && !lead) { setFollow(false); app.stopCamera(); } };
  const loose = e => { if (e.target === canvas) free(); };
  for (const id of ['topo', 'tres', 'virar']) $(id).addEventListener('click', free, true);
  addEventListener('pointerdown', loose, true);
  addEventListener('wheel', loose, {capture: true, passive: true});

  let shine;
  function news(text) {
    app.say(text);
    $('aviso').className = can ? 'novo pode' : 'novo';
    clearTimeout(shine);
    shine = setTimeout(() => { $('aviso').className = ''; }, 6000);
  }
  function onMessage(m) {
    if (m.t === 'estado') { me = m.eu; if (map || !m.mapa) hold(''); can ||= me.chave; wait = 1000; lastCam = ''; showMap(m.mapa, m.itens); paint(); }
    else if (m.t === 'gente') {
      const more = m.gente.length > people.length;
      const asked = (m.fila?.length ?? 0) > queue.length, could = can, mine = m.gente.find(p => p.id === me.id);
      people = m.gente;
      queue = m.fila ?? [];
      names = m.nomes ?? null;
      lead = Boolean(mine?.lider);
      can = Boolean(mine?.pode);
      if (asked) { panel.hidden = false; bar.setAttribute('aria-expanded', 'true'); }
      if (could && !can) app.pick('girar');
      paint();
      if (could && !can) news('Quem apresenta tirou a sua permissão de riscar.');
      $('convite').hidden = Boolean(map) || !lead;
      if (!could && can && !lead) { app.pick('risco'); news('Agora você pode riscar! ' + $('aviso').textContent); }
      if (more && lead) { lastCam = ''; net.frame(); } // quem chega já vê o mesmo ponto
    }
    else if (m.t === 'ops') loading.then(() => { if (m.h === map?.h) app.remote(m.add, m.del); });
    else if (m.t === 'ok') pending.delete(m.n);
    else if (m.t === 'recusa') { pending.delete(m.n); ws.close(); } // volta ao estado do servidor
    else if (m.t === 'traco') onTrace(m);
    else if (m.t === 'camera') onCamera(m);
    else if (m.t === 'mapa' && !(map?.own && map.h === m.mapa.h)) showMap(m.mapa, null).then(() => ws.close()); // reconecta para buscar os riscos deste mapa
    else if (m.t === 'mapa') ws.close();
    else if (m.t === 'espera') { if (!me.known) hold('Pedido enviado', 'Quem apresenta precisa aprovar a sua entrada. Deixe esta página aberta.'); }
    else if (m.t === 'recusado') { stop = true; forget(); app.noMap(); hold('Você não está nesta sala', 'Quem apresenta recusou ou encerrou a sua entrada.', true); }
    else if (m.t === 'cheia') { wait = 15000; hold('A sala está cheia', 'Vamos tentar de novo em alguns segundos.'); }
    else if (m.t === 'fora') {
      stop = true;
      forget();
      if (m.fim) try {
        sessionStorage.setItem('sala:fim', '1');
        for (const k of Object.keys(localStorage)) if (k.startsWith('lado:')) localStorage.removeItem(k); // o mapa volta à posição inicial
      } catch {}
      location.reload();
    }
  }
  // A Vercel encerra cada conexão em alguns minutos: reconectar faz parte do uso normal.
  function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`);
    const mine = ws;
    mine.addEventListener('open', () => mine.send(JSON.stringify({t: 'entrar', token})));
    mine.addEventListener('message', e => { if (mine === ws) onMessage(JSON.parse(e.data)); });
    mine.addEventListener('close', () => {
      if (stop) return;
      const quick = Boolean(me.id);
      me = {...me, id: undefined};
      setTimeout(paint, 1500);
      setTimeout(connect, quick ? 150 : wait);
      wait = Math.min(wait * 2, 15000);
    });
  }
  app.noMap();
  $('convite').hidden = true;
  hold('Entrando na sala…', '');
  connect();
}
