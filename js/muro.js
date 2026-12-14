(function () {
  'use strict';

  const data = window.MURO_DATA;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const PULSE_MS = 550;
  const SIZES = { agent: [168, 50], tool: [184, 34], ext: [124, 50] };
  const STATE_LABEL = { idle: 'EN ESPERA', working: 'TRABAJANDO', ok: 'OK', warn: 'AVISO' };
  const TYPE_LABEL = { agent: 'AGENTE', tool: 'HERRAMIENTA', ext: 'EXTREMO' };
  const LANE_LABEL = { race: 'CARRERA', dev: 'DESARROLLO' };
  const WARN_RESULTS = ['AVISO', 'BLOQUEADO', 'CANCELADO', 'ERROR'];

  const $ = (sel) => document.querySelector(sel);
  const dialog = $('#muro');
  const svg = $('#diagram');
  const sheet = $('#sheet');
  const log = $('#log');
  const statusEl = $('#status');
  const speedBtn = $('#speed');

  const nodesById = new Map(data.nodes.map((n) => [n.id, n]));
  const nodeEls = new Map();
  const linkEls = [];
  const states = new Map();

  let timers = [];
  let generation = 0; // bumped on every reset so stale pulse animations stop
  let speed = 1;
  let currentRun = null;
  let emitted = [];
  let sheetId = null;
  let hasPlayed = false;
  let linkLayer, pulseLayer;
  let live = false; // true when js/console.js reaches the backend; HISTORIAL then lists real jobs

  // ---------- helpers ----------

  function svgEl(tag, attrs, parent) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (parent) parent.appendChild(el);
    return el;
  }

  function el(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // Start time "HH:MM:SS" plus an offset in ms, as "HH:MM:SS".
  function clock(start, at) {
    const [h, m, s] = start.split(':').map(Number);
    const t = h * 3600 + m * 60 + s + Math.floor(at / 1000);
    return [Math.floor(t / 3600) % 24, Math.floor(t / 60) % 60, t % 60]
      .map((v) => String(v).padStart(2, '0')).join(':');
  }
  console.assert(clock('12:59:59', 1500) === '13:00:00', 'clock() rollover');

  const runDuration = (run) => Math.max(0, ...run.steps.map((s) => s.at));
  // Live steps name puestos by id (agent name); show their display name instead.
  const displayName = (who) => (nodesById.get(who) || {}).name || who;

  // ---------- diagram ----------

  function drawDiagram() {
    svg.replaceChildren();
    nodeEls.clear();
    linkEls.length = 0;
    svgEl('line', { x1: 0, y1: 296, x2: 1000, y2: 296, class: 'lane-sep' }, svg);
    svgEl('text', { x: 16, y: 22, class: 'lane-label' }, svg).textContent = 'CARRERA // PRODUCTO';
    svgEl('text', { x: 16, y: 322, class: 'lane-label' }, svg).textContent = 'DESARROLLO // REPOSITORIO';

    linkLayer = svgEl('g', {}, svg);
    const nodeLayer = svgEl('g', {}, svg);
    pulseLayer = svgEl('g', {}, svg);

    for (const [a, b] of data.links) {
      const na = nodesById.get(a), nb = nodesById.get(b);
      const line = svgEl('line', { x1: na.x, y1: na.y, x2: nb.x, y2: nb.y, class: 'link' }, linkLayer);
      linkEls.push({ a, b, el: line });
    }

    for (const n of data.nodes) {
      const [w, h] = SIZES[n.type];
      const g = svgEl('g', {
        class: `node ${n.type}${n.proposed ? ' proposed' : ''}`,
        tabindex: 0, role: 'button',
        'aria-label': `${n.name}${n.sub ? ', ' + n.sub : ''}${n.proposed ? ', propuesto' : ''}`
      }, nodeLayer);
      svgEl('rect', { x: n.x - w / 2, y: n.y - h / 2, width: w, height: h, class: 'box' }, g);
      const sub = n.sub + (n.proposed ? '*' : '');
      if (n.type === 'tool') {
        svgEl('text', { x: n.x, y: n.y + 5, 'text-anchor': 'middle', class: 'name' }, g).textContent = n.name;
      } else {
        const cx = n.type === 'agent' ? n.x - 8 : n.x;
        svgEl('text', { x: cx, y: n.y - 3, 'text-anchor': 'middle', class: 'name' }, g).textContent = n.name;
        svgEl('text', { x: cx, y: n.y + 14, 'text-anchor': 'middle', class: 'sub' }, g).textContent = sub;
      }
      if (n.type === 'agent') svgEl('circle', { cx: n.x + 68, cy: n.y, r: 5, class: 'led' }, g);

      g.addEventListener('click', () => openSheet(n.id));
      g.addEventListener('keydown', (e) => { if (e.key === 'Enter') openSheet(n.id); });
      nodeEls.set(n.id, g);
    }
  }

  function setState(id, state) {
    const g = nodeEls.get(id);
    if (!g) return;
    g.classList.remove('st-idle', 'st-working', 'st-ok', 'st-warn');
    g.classList.add('st-' + state);
    states.set(id, state);
  }

  function firePulse(from, to, warn) {
    const a = nodesById.get(from), b = nodesById.get(to);
    if (!a || !b || a === b) return; // live events may name a puesto the wall does not draw
    const link = linkEls.find((l) => (l.a === from && l.b === to) || (l.a === to && l.b === from));
    const hot = warn ? 'hot-warn' : 'hot';
    const dot = svgEl('circle', { cx: a.x, cy: a.y, r: 6, class: 'pulse' + (warn ? ' warn' : '') }, pulseLayer);
    if (link) link.el.classList.add(hot);

    const gen = generation;
    const duration = PULSE_MS / speed;
    const t0 = performance.now();
    function frame(now) {
      if (gen !== generation) return; // reset() already removed the dot and the highlight
      const p = Math.min((now - t0) / duration, 1);
      const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2; // easeInOutQuad
      dot.setAttribute('cx', a.x + (b.x - a.x) * e);
      dot.setAttribute('cy', a.y + (b.y - a.y) * e);
      if (p < 1) return requestAnimationFrame(frame);
      dot.remove();
      if (link) link.el.classList.remove(hot);
    }
    requestAnimationFrame(frame);
  }

  // ---------- player ----------

  function addLog(step) {
    const time = clock(currentRun.start, step.at);
    const line = el('div', 'line t-' + (step.log || 'msg'));
    const who = displayName(step.who || '');
    line.append(el('span', '', time), el('span', '', who), el('span', '', step.text));
    log.appendChild(line);
    log.scrollTop = log.scrollHeight;
    emitted.push({ who, text: step.text, time });
  }

  function applyStep(step) {
    if (step.set) for (const [id, s] of Object.entries(step.set)) setState(id, s);
    if (step.pulse) firePulse(step.pulse[0], step.pulse[1], step.warn);
    if (step.text) addLog(step);
    if (sheetId) renderSheet();
  }

  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = 'status ' + cls;
  }

  function reset() {
    generation++;
    timers.forEach(clearTimeout);
    timers = [];
    data.nodes.forEach((n) => setState(n.id, 'idle'));
    pulseLayer.replaceChildren();
    linkEls.forEach((l) => l.el.classList.remove('hot', 'hot-warn'));
    log.replaceChildren();
    emitted = [];
  }

  function play(id) {
    const run = data.runs.find((r) => r.id === id);
    if (!run || run.running) return; // a live job still streaming cannot be replayed yet
    hasPlayed = true;
    reset();
    currentRun = run;
    $('#run-title').textContent = `${run.start} // ${run.title}`;
    setStatus('EN CURSO', 'running');
    for (const step of run.steps) timers.push(setTimeout(() => applyStep(step), step.at / speed));
    timers.push(setTimeout(() => {
      setStatus('FIN // ' + run.result, WARN_RESULTS.includes(run.result) ? 'warn' : '');
    }, runDuration(run) / speed));
    if (sheetId) renderSheet();
  }

  // ---------- side sheet ----------

  function section(title, content) {
    const frag = document.createDocumentFragment();
    frag.append(el('h4', '', title), content);
    return frag;
  }

  function renderSheet() {
    const n = nodesById.get(sheetId);
    const head = el('div', 'sheet-head');
    const titleBox = el('div');
    titleBox.append(el('h3', '', n.name), el('span', 'type', TYPE_LABEL[n.type] + ' '));
    if (n.proposed) titleBox.append(el('span', 'badge', 'PROPUESTO'));
    const closeBtn = el('button', 'btn', '[ X ]');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Cerrar ficha');
    closeBtn.addEventListener('click', closeSheet);
    head.append(titleBox, closeBtn);

    const state = states.get(n.id) || 'idle';
    const stateP = el('p', state === 'warn' ? 'note' : '', STATE_LABEL[state]);

    let tools;
    if (n.tools && n.tools.length) {
      tools = el('ul');
      n.tools.forEach((t) => tools.append(el('li', '', t)));
    } else {
      tools = el('p', '', 'Ninguna');
    }

    const mine = emitted.filter((m) => m.who === n.name).slice(-4);
    let msgs;
    if (mine.length) {
      msgs = el('ul');
      mine.forEach((m) => msgs.append(el('li', '', `${m.time} ${m.text}`)));
    } else {
      msgs = el('p', '', 'Sin mensajes en esta ejecución.');
    }

    const body = $('#sheet-body');
    body.replaceChildren(
      head,
      section('ESTADO', stateP),
      section('QUÉ HACE', el('p', '', n.desc)),
      section('HERRAMIENTAS', tools)
    );
    if (n.proposed) body.append(section('NOTA', el('p', 'note', 'Puesto propuesto: todavía no está implementado.')));
    body.append(section('ÚLTIMOS MENSAJES', msgs));
  }

  function openSheet(id) {
    if (sheetId && nodeEls.get(sheetId)) nodeEls.get(sheetId).classList.remove('selected');
    sheetId = id;
    nodeEls.get(id).classList.add('selected');
    sheet.hidden = false;
    renderSheet();
  }

  function closeSheet() {
    if (!sheetId) return;
    const g = nodeEls.get(sheetId);
    sheetId = null;
    sheet.hidden = true;
    g.classList.remove('selected');
    g.focus();
  }

  // ---------- history ----------

  function renderHistory() {
    // With a backend only real jobs are listed; without one, the demo runs.
    const key = (r) => (r.date || '') + r.start;
    const rows = data.runs.filter((r) => !!r.live === live).sort((a, b) => key(b).localeCompare(key(a)));
    const tbody = $('#history-rows');
    tbody.replaceChildren();
    for (const run of rows) {
      const agents = run.live ? (run.agents || []).map(displayName) : [...new Set(run.steps.map((s) => displayName(s.who)))]
        .filter((who) => who && who !== 'PILOTO' && data.nodes.some((n) => n.type === 'agent' && n.name === who));
      const tr = el('tr');
      tr.tabIndex = 0;
      tr.append(
        el('td', '', run.date ? `${run.date} ${run.start}` : run.start),
        el('td', '', LANE_LABEL[run.lane] || run.lane),
        el('td', '', run.title),
        el('td', '', agents.join(', ')),
        el('td', '', (run.live ? run.duration || 0 : runDuration(run) / 1000).toFixed(1) + ' s'),
        el('td', WARN_RESULTS.includes(run.result) ? 'res-warn' : '', run.result || 'EN CURSO')
      );
      const go = () => {
        showTab('flow');
        if (run.live && !run.loaded && liveApi.select) liveApi.select(run.id); // events not fetched yet
        else play(run.id);
      };
      tr.addEventListener('click', go);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      tbody.appendChild(tr);
    }
  }

  function showTab(name) {
    document.querySelectorAll('[data-tab]').forEach((b) => {
      const on = b.dataset.tab === name;
      b.setAttribute('aria-selected', String(on));
      $('#' + b.getAttribute('aria-controls')).hidden = !on;
    });
  }

  // ---------- live hooks (driven by js/console.js) ----------

  const statusClass = (result) => (WARN_RESULTS.includes(result) ? 'warn' : '');

  const liveApi = {
    displayName,
    select: null, // set by console.js: load and show a past job
    enable() {
      live = true;
      reset();
      currentRun = null;
      $('#run-title').textContent = 'Listo. Escribe una petición en la terminal.';
      setStatus('', '');
      const mode = $('#mode');
      mode.textContent = 'EN VIVO';
      mode.classList.add('live');
      mode.title = 'Conectado al backend: las peticiones de la terminal las resuelven agentes reales.';
      renderHistory();
    },
    upsert(run) {
      data.runs = data.runs.filter((r) => r.id !== run.id);
      data.runs.push(run);
      window.Muro.runs = data.runs;
      renderHistory();
    },
    begin(run) {
      hasPlayed = true;
      reset();
      currentRun = run;
      $('#run-title').textContent = `${run.start} // ${run.title}`;
      if (run.running) setStatus('EN CURSO', 'running');
      else setStatus('FIN // ' + run.result, statusClass(run.result));
      run.steps.forEach(applyStep);
    },
    step(run, step) {
      if (currentRun === run) applyStep(step);
    },
    end(run) {
      if (currentRun === run) setStatus('FIN // ' + run.result, statusClass(run.result));
      renderHistory();
    }
  };

  // ---------- dialog ----------

  function open() {
    if (!dialog.open) dialog.showModal();
    if (!hasPlayed && !live) play('r3');
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  drawDiagram();
  renderHistory();
  data.nodes.forEach((n) => setState(n.id, 'idle'));

  document.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', open));
  document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  $('#close').addEventListener('click', close);
  $('#replay').addEventListener('click', () => currentRun && play(currentRun.id));
  speedBtn.addEventListener('click', () => {
    speed = speed === 1 ? 2 : 1;
    speedBtn.textContent = `[ x${speed} ]`;
    if (currentRun) play(currentRun.id);
  });

  // Esc closes the sheet first; the native dialog handles the second Esc.
  dialog.addEventListener('cancel', (e) => {
    if (sheetId) { e.preventDefault(); closeSheet(); }
  });
  // A click on the dialog element itself (not its panel) is a click on the backdrop.
  dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });

  document.addEventListener('keydown', (e) => {
    if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey && !e.altKey && !dialog.open) open();
  });

  window.Muro = { open, close, play, runs: data.runs, live: liveApi };
})();
