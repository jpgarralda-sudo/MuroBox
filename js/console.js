// Terminal, radios and questions. Connects the wall to the FastAPI backend; without it, stays in DEMO.
(function () {
  'use strict';

  const M = window.Muro;
  const $ = (sel) => document.querySelector(sel);
  const termOut = $('#term-out');
  const termIn = $('#term-in');
  const radioOut = $('#radio-out');
  const pendingEl = $('#pending');

  const CHANNELS = ['boss', 'analyst', 'control', 'data', 'data-researcher', 'data-verifier', 'license-guardian'];
  const DEV = new Set(['data-researcher', 'data-verifier', 'license-guardian']);
  const TOOL_NODES = { race_analyzer: 't_analyzer', anomaly_detector: 't_detector', verify_data: 't_verify' };
  const RADIO_TYPES = new Set(['message', 'question', 'answer', 'warning', 'error', 'job_done']);
  const PAGE_LOADED = Date.now();

  const runs = new Map();      // job id -> run object shared with the wall
  const streams = new Map();   // job id -> open EventSource
  const questions = new Map(); // question_id -> { jobId, agent, text, el } while open
  const seen = new Set();      // radio events already shown (a reconnect replays the backlog)
  const typed = [];
  let typedPos = 0;
  let live = false;
  let activeJob = null;
  let channel = '';

  const name = (id) => M.live.displayName(id);
  const short = (id) => '#' + id.slice(0, 6);
  const hhmmss = (ms) => new Date(ms).toTimeString().slice(0, 8);
  const ymd = (ms) => new Date(ms).toLocaleDateString('sv-SE'); // YYYY-MM-DD, local time

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function button(label, onClick, type = 'button') {
    const b = el('button', 'btn', label);
    b.type = type;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  async function api(path, body) {
    const init = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    const res = await fetch(path, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `error ${res.status}`);
    return data;
  }

  // ---------- terminal ----------

  function print(text, cls = 't-info') {
    termOut.append(el('div', 't-line ' + cls, text));
    termOut.scrollTop = termOut.scrollHeight;
  }

  function updateIndicator() {
    const running = [...runs.values()].filter((r) => r.running).length;
    $('#term-job').textContent = !live ? 'DEMO'
      : (activeJob ? `ACTIVO ${short(activeJob)}` : 'SIN TRABAJO') + (running ? ` // ${running} EN CURSO` : '');
  }

  const HELP = [
    'Escribe una petición y pulsa Enter: JEFE la reparte entre los agentes.',
    '/help          esta ayuda',
    '/cancel [ID]   cancela el trabajo activo, o el indicado',
    '/clear         limpia la terminal',
    'Flechas arriba y abajo: peticiones anteriores.'
  ];

  async function submit(text) {
    print('> ' + text, 't-cmd');
    if (text.startsWith('/')) return command(text);
    if (!live) return print('Modo DEMO: sin backend no se pueden lanzar trabajos.', 't-warn');
    try {
      const { id } = await api('api/jobs', { text });
      print(`Trabajo ${short(id)} creado.`);
      watch(id, true);
    } catch (e) {
      print('No se pudo crear el trabajo: ' + e.message, 't-warn');
    }
  }

  async function command(text) {
    const [cmd, arg] = text.split(/\s+/);
    if (cmd === '/help') return HELP.forEach((line) => print(line));
    if (cmd === '/clear') return termOut.replaceChildren();
    if (cmd === '/cancel') {
      if (!live) return print('Modo DEMO: no hay trabajos que cancelar.', 't-warn');
      const id = arg ? [...runs.keys()].find((k) => k.startsWith(arg.replace('#', ''))) : activeJob;
      if (!id) return print('No hay ningún trabajo que cancelar.', 't-warn');
      try {
        await api(`api/jobs/${id}/cancel`, {});
        print(`Cancelando ${short(id)}...`);
      } catch (e) {
        print(`No se pudo cancelar ${short(id)}: ${e.message}`, 't-warn');
      }
      return;
    }
    print(`Comando desconocido: ${cmd}. Prueba /help.`, 't-warn');
  }

  $('#term-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = termIn.value.trim();
    if (!text) return;
    typed.push(text);
    typedPos = typed.length;
    termIn.value = '';
    submit(text);
  });
  termIn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' && typedPos > 0) termIn.value = typed[--typedPos];
    else if (e.key === 'ArrowDown' && typedPos < typed.length) termIn.value = typed[++typedPos] ?? '';
    else return;
    e.preventDefault();
  });

  // ---------- jobs and events ----------

  function laneOf(agents) {
    const dev = agents.some((a) => DEV.has(a));
    const race = agents.some((a) => !DEV.has(a) && a !== 'boss');
    return dev && race ? 'MIXTO' : dev ? 'dev' : 'race';
  }

  function runFrom(s) {
    const run = runs.get(s.id) || { id: s.id, live: true, steps: [], loaded: false };
    Object.assign(run, { title: s.text, t0: s.created, date: ymd(s.created), start: hhmmss(s.created),
      running: s.status === 'running', result: s.result, agents: [...s.agents], duration: s.duration_s, lane: laneOf(s.agents) });
    runs.set(run.id, run);
    M.live.upsert(run);
    return run;
  }

  // One backend event -> one wall step (same format as data/runs.js).
  function toStep(run, ev) {
    const s = { at: Math.max(0, ev.ts - run.t0) };
    const a = ev.agent;
    const node = TOOL_NODES[ev.tool];
    switch (ev.type) {
      case 'job_started': return { ...s, who: 'pilot', log: 'pilot', text: ev.text, set: { pilot: 'ok', boss: 'working' }, pulse: ['pilot', 'boss'] };
      case 'agent_state': return { ...s, set: { [a]: ev.state } };
      case 'delegate': return { ...s, who: a, log: 'msg', text: `Delega en ${name(ev.to)}: ${ev.text || ''}`, pulse: [ev.from, ev.to] };
      case 'tool_call': return { ...s, who: a, log: 'tool', text: ev.text, ...(node && { pulse: [a, node], set: { [node]: 'working' } }) };
      case 'tool_result': return { ...s, who: node || a, log: 'tool', text: ev.text, ...(node && { set: { [node]: 'ok' } }) };
      case 'message': return { ...s, who: a, log: 'msg', text: ev.text };
      case 'question': return { ...s, who: a, log: 'warn', text: 'PREGUNTA: ' + ev.text };
      case 'answer': return { ...s, who: 'pilot', log: 'pilot', text: 'RESPUESTA: ' + ev.text };
      case 'warning':
      case 'error': return { ...s, who: a, log: 'warn', text: ev.text, warn: true };
      case 'job_done': {
        const bad = ev.text !== 'OK';
        return { ...s, who: 'boss', log: bad ? 'warn' : 'msg', text: 'FIN // ' + ev.text, pulse: ['boss', 'radio'], warn: bad, set: { radio: bad ? 'warn' : 'ok' } };
      }
    }
    return null;
  }

  function watch(id, focus) {
    const run = runs.get(id) || runFrom({ id, text: '', created: Date.now(), status: 'running', result: '', agents: [], duration_s: 0 });
    if (focus) activeJob = id;
    if (streams.has(id)) {
      if (focus) M.live.begin(run);
      return updateIndicator();
    }
    run.steps = [];
    run.loaded = true;
    if (focus) M.live.begin(run);
    const source = new EventSource(`api/jobs/${id}/events`);
    let opened = false;
    source.onopen = () => {
      // A reconnect replays the whole backlog: rebuild the steps instead of duplicating them.
      if (opened) {
        run.steps = [];
        if (activeJob === id) M.live.begin(run);
      }
      opened = true;
    };
    source.onmessage = (e) => handle(run, JSON.parse(e.data));
    source.onerror = () => {
      if (!run.running) { source.close(); streams.delete(id); }
    };
    streams.set(id, source);
    updateIndicator();
  }

  function handle(run, ev) {
    if (ev.type === 'job_started') Object.assign(run, { t0: ev.ts, start: hhmmss(ev.ts), date: ymd(ev.ts), title: ev.text, running: true });
    if (ev.type === 'agent_state' && !run.agents.includes(ev.agent)) {
      run.agents.push(ev.agent);
      run.lane = laneOf(run.agents);
    }
    const step = toStep(run, ev);
    if (step) run.steps.push(step);
    if (ev.type === 'job_started' && activeJob === run.id) M.live.begin(run); // title and start time are known now
    else if (step) M.live.step(run, step);

    const msg = radio(ev);
    if (ev.type === 'question' && msg && !questions.has(ev.question_id)) openQuestion(ev, msg);
    if (ev.type === 'answer') closeQuestion(ev.question_id, 'RESPONDIDA');
    if (ev.type === 'warning' && ev.question_id) closeQuestion(ev.question_id, 'CADUCADA: sin respuesta a tiempo');
    if (ev.type === 'job_done') {
      Object.assign(run, { running: false, result: ev.text, duration: (ev.ts - run.t0) / 1000 });
      for (const [qid, q] of questions) if (q.jobId === run.id) closeQuestion(qid, 'CERRADA: el trabajo terminó');
      streams.get(run.id)?.close();
      streams.delete(run.id);
      M.live.end(run);
      if (ev.ts >= PAGE_LOADED) print(`Trabajo ${short(run.id)} terminado: ${ev.text}.`, ev.text === 'OK' ? 't-info' : 't-warn');
    }
    updateIndicator();
  }

  // ---------- radios ----------

  function radio(ev) {
    if (!RADIO_TYPES.has(ev.type)) return null;
    const key = [ev.job_id, ev.ts, ev.type, ev.agent, ev.question_id || '', ev.text || ''].join('|');
    if (seen.has(key)) return null;
    seen.add(key);
    // An answer goes on the channel of the agent that asked, in amber.
    const ch = ev.type === 'answer' ? (questions.get(ev.question_id)?.agent || ev.to || 'boss') : ev.agent;
    const msg = el('div', 'radio-msg');
    msg.dataset.ch = ch;
    if (ev.type === 'answer') msg.classList.add('team');
    if (ev.type === 'warning' || ev.type === 'error') msg.classList.add('alert');
    if (ev.type === 'question') msg.classList.add('question', 'open');
    const head = el('div', 'r-head', `${name(ch)} RADIO `);
    head.append(el('span', 'r-meta', `${hhmmss(ev.ts)} ${short(ev.job_id)}`));
    const text = { answer: 'TÚ: ', question: 'PREGUNTA: ', job_done: 'Trabajo terminado: ' }[ev.type] || '';
    msg.append(head, el('div', 'r-text', text + (ev.text || '')));
    msg.hidden = !!channel && ch !== channel;
    radioOut.append(msg);
    radioOut.scrollTop = radioOut.scrollHeight;
    return msg;
  }

  function answerControls(ev) {
    const box = el('div', 'r-answer');
    const send = async (text, controls) => {
      if (!text.trim()) return;
      controls.forEach((c) => { c.disabled = true; });
      try {
        await api(`api/jobs/${ev.job_id}/answer`, { question_id: ev.question_id, text: text.trim() });
      } catch (e) {
        print('No se pudo responder: ' + e.message, 't-warn');
        controls.forEach((c) => { c.disabled = false; });
      }
    };
    if (ev.options && ev.options.length) {
      const buttons = ev.options.map((opt) => button(`[ ${opt} ]`, () => send(opt, buttons)));
      box.append(...buttons);
      return box;
    }
    const form = el('form', 'r-answer');
    const input = el('input');
    input.maxLength = 2000;
    input.setAttribute('aria-label', 'Respuesta');
    const sendBtn = button('[ ENVIAR ]', null, 'submit');
    form.append(input, sendBtn);
    form.addEventListener('submit', (e) => { e.preventDefault(); send(input.value, [input, sendBtn]); });
    return form;
  }

  function openQuestion(ev, msg) {
    msg.append(answerControls(ev));
    questions.set(ev.question_id, { jobId: ev.job_id, agent: ev.agent, text: ev.text, el: msg });
    renderPending();
  }

  function closeQuestion(questionId, label) {
    const q = questions.get(questionId);
    if (!q) return;
    q.el.classList.remove('open');
    q.el.querySelector('.r-answer')?.replaceWith(el('div', 'r-state', label));
    questions.delete(questionId);
    renderPending();
  }

  function renderPending() {
    const open = [...questions.values()];
    pendingEl.hidden = !open.length;
    pendingEl.replaceChildren(el('div', 'pending-title', `PREGUNTAS PENDIENTES (${open.length})`));
    for (const q of open) {
      const item = el('div', 'pending-item');
      item.dataset.ch = q.agent;
      item.append(el('span', '', `${name(q.agent)} ${short(q.jobId)}: ${q.text}`), button('[ RESPONDER ]', () => {
        setChannel('');
        q.el.scrollIntoView({ block: 'nearest' });
        q.el.querySelector('.r-answer input, .r-answer button')?.focus();
      }));
      pendingEl.append(item);
    }
    // The channel of an agent waiting for an answer blinks.
    const asking = new Set(open.map((q) => q.agent));
    document.querySelectorAll('#channels .btn').forEach((b) => b.classList.toggle('asking', asking.has(b.dataset.channel)));
  }

  function setChannel(ch) {
    channel = ch;
    document.querySelectorAll('#channels .btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.channel === ch)));
    for (const msg of radioOut.children) msg.hidden = !!ch && msg.dataset.ch !== ch;
  }

  function buildChannels() {
    const box = $('#channels');
    for (const ch of ['', ...CHANNELS]) {
      const b = button(ch ? name(ch) : 'TODOS', () => setChannel(ch));
      b.dataset.channel = ch;
      if (ch) b.dataset.ch = ch;
      box.append(b);
    }
    setChannel('');
  }

  // ---------- start ----------

  async function init() {
    buildChannels();
    let health = null;
    if (location.protocol.startsWith('http')) {
      try { health = await api('api/health'); } catch { health = null; }
    }
    if (!health) {
      print('MODO DEMO: el backend no responde. Se muestran ejecuciones guionizadas de data/runs.js. ' +
        'Para el modo real, arranca el backend y abre http://127.0.0.1:8790 (ver README).', 't-warn');
    } else {
      live = true;
      M.live.enable();
      M.live.select = (id) => watch(id, true);
      print('EN VIVO: conectado al backend. Escribe una petición o /help.');
      if (!health.key_configured) print('Aviso: no hay ANTHROPIC_API_KEY. Si tampoco hay sesión de `ant auth login`, los trabajos fallarán.', 't-warn');
      if (!health.model_configured) print('Aviso: falta ANTHROPIC_MODEL en .env; no se pueden crear trabajos.', 't-warn');
      if (!health.monza_web_dir_found) print('Aviso: no se encuentra MONZA_WEB_DIR; las herramientas fallarán.', 't-warn');
      try {
        const jobs = await api('api/jobs');
        jobs.forEach(runFrom);
        jobs.filter((j) => j.status === 'running').forEach((j) => watch(j.id, false));
      } catch (e) {
        print('No se pudo leer la lista de trabajos: ' + e.message, 't-warn');
      }
    }
    updateIndicator();
    if (new URLSearchParams(location.search).get('muro') === '1') M.open();
  }

  init();
})();
