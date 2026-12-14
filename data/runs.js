// Demo data for the "Muro de boxes" console.
// Loaded as a script (not fetch) so index.html works from file:// without a server.
// Step format: { at (ms), who, log (pilot|msg|tool|warn), text, set {id: state}, pulse [from, to], warn (bool) }
window.MURO_DATA = {
  nodes: [
    // Race lane
    { id: 'pilot', x: 70, y: 150, type: 'ext', name: 'PILOTO', sub: 'usuario',
      desc: 'Quien pregunta por radio.' },
    { id: 'boss', x: 250, y: 150, type: 'agent', name: 'JEFE', sub: 'orquestador', proposed: true,
      desc: 'Recibe la pregunta, reparte y resume.', tools: [] },
    { id: 'analyst', x: 480, y: 70, type: 'agent', name: 'ANALISTA', sub: 'ritmo y sectores',
      desc: 'Calcula ritmo y sectores. Excluye las vueltas que marca CONTROL.', tools: ['tools/race_analyzer.py'] },
    { id: 'control', x: 480, y: 150, type: 'agent', name: 'CONTROL', sub: 'incidencias',
      desc: 'Detecta ralentizaciones, safety car, retiradas y vueltas anómalas.', tools: ['tools/anomaly_detector.py'] },
    { id: 'data', x: 480, y: 230, type: 'agent', name: 'DATOS', sub: 'fiabilidad',
      desc: 'Indica si un dato es fiable.', tools: ['tools/verify_data.py'] },
    { id: 't_analyzer', x: 710, y: 70, type: 'tool', name: 'race_analyzer.py', sub: '',
      desc: 'Herramienta tools/race_analyzer.py. La usa ANALISTA.' },
    { id: 't_detector', x: 710, y: 150, type: 'tool', name: 'anomaly_detector.py', sub: '',
      desc: 'Herramienta tools/anomaly_detector.py. La usa CONTROL.' },
    { id: 't_verify', x: 710, y: 230, type: 'tool', name: 'verify_data.py', sub: '',
      desc: 'Herramienta tools/verify_data.py. La usa DATOS.' },
    { id: 'radio', x: 920, y: 150, type: 'ext', name: 'RADIO', sub: 'al piloto',
      desc: 'Respuesta que llega al piloto.' },
    // Development lane
    { id: 'data-researcher', x: 160, y: 400, type: 'agent', name: 'INVESTIGADOR', sub: 'data-researcher',
      desc: 'Explora fuentes y licencias. No modifica archivos.', tools: [] },
    { id: 'data-verifier', x: 400, y: 400, type: 'agent', name: 'VERIFICADOR', sub: 'data-verifier',
      desc: 'Ejecuta verify_data.py y clasifica los hallazgos en error, sospechoso o informativo.', tools: ['tools/verify_data.py'] },
    { id: 'license-guardian', x: 640, y: 400, type: 'agent', name: 'LICENCIAS', sub: 'license-guardian',
      desc: 'Da un veredicto APTO o BLOQUEADO antes de commit o push. Comprueba .gitignore, los archivos rastreados, el historial de git y el remoto. Solo usa git de lectura.', tools: ['git (solo lectura)'] },
    { id: 'd_git', x: 880, y: 400, type: 'ext', name: 'GIT', sub: 'commit / push',
      desc: 'Ningún agente hace commit.' }
  ],

  links: [
    ['pilot', 'boss'],
    ['boss', 'analyst'], ['boss', 'control'], ['boss', 'data'],
    ['analyst', 't_analyzer'], ['control', 't_detector'], ['data', 't_verify'],
    ['t_detector', 't_analyzer'],
    ['analyst', 'radio'], ['control', 'radio'], ['data', 'radio'],
    ['data-researcher', 'data-verifier'], ['data-verifier', 'license-guardian'], ['license-guardian', 'd_git'],
    // JEFE can delegate to the development agents too (live mode)
    ['boss', 'data-researcher'], ['boss', 'data-verifier'], ['boss', 'license-guardian']
  ],

  runs: [
    { id: 'r1', lane: 'race', start: '12:38:10', title: '¿Alguna incidencia en carrera?', result: 'OK', steps: [
      { at: 0, who: 'PILOTO', log: 'pilot', text: '¿Alguna incidencia en carrera?', set: { pilot: 'ok', boss: 'working' }, pulse: ['pilot', 'boss'] },
      { at: 700, who: 'JEFE', log: 'msg', text: 'Recibido. Lo mira CONTROL.' },
      { at: 1400, set: { boss: 'ok', control: 'working' }, pulse: ['boss', 'control'] },
      { at: 2000, who: 'CONTROL', log: 'tool', text: 'anomaly_detector.py sobre monza2023', set: { t_detector: 'working' }, pulse: ['control', 't_detector'] },
      { at: 2900, who: 'anomaly_detector.py', log: 'tool', text: '654 eventos marcados', set: { t_detector: 'ok' } },
      { at: 3800, who: 'CONTROL', log: 'msg', text: '28 ralentizaciones de todo el pelotón, por ejemplo vueltas 65-73, y 3 safety car. Las ralentizaciones no figuran en control de carrera.' },
      { at: 4800, set: { control: 'ok', radio: 'working' }, pulse: ['control', 'radio'] },
      { at: 5600, set: { radio: 'ok' } }
    ] },

    { id: 'r2', lane: 'race', start: '12:40:02', title: '¿Son fiables mis tiempos? (coche 51)', result: 'AVISO', steps: [
      { at: 0, who: 'PILOTO', log: 'pilot', text: '¿Son fiables mis tiempos? (coche 51)', set: { pilot: 'ok', boss: 'working' }, pulse: ['pilot', 'boss'] },
      { at: 900, set: { boss: 'ok', data: 'working' }, pulse: ['boss', 'data'] },
      { at: 1700, who: 'DATOS', log: 'tool', text: 'verify_data.py --car 51', set: { t_verify: 'working' }, pulse: ['data', 't_verify'] },
      { at: 2700, who: 'verify_data.py', log: 'warn', text: 'Sectores y vueltas coherentes. Total no cuadra.', set: { t_verify: 'warn' } },
      { at: 3700, who: 'DATOS', log: 'warn', text: 'Ojo: tu suma de vueltas queda 40 s por debajo del tiempo oficial. Causa no confirmada.', set: { data: 'warn' } },
      { at: 4600, set: { radio: 'working' }, pulse: ['data', 'radio'], warn: true },
      { at: 5400, set: { radio: 'warn' } }
    ] },

    { id: 'r3', lane: 'race', start: '12:41:03', title: '¿Cómo va mi ritmo?', result: 'OK', steps: [
      { at: 0, who: 'PILOTO', log: 'pilot', text: '¿Cómo va mi ritmo?', set: { pilot: 'ok', boss: 'working' }, pulse: ['pilot', 'boss'] },
      { at: 800, who: 'JEFE', log: 'msg', text: 'Recibido. CONTROL limpia vueltas, ANALISTA calcula.' },
      { at: 1500, set: { control: 'working' }, pulse: ['boss', 'control'] },
      { at: 1900, set: { boss: 'ok', analyst: 'working' }, pulse: ['boss', 'analyst'] },
      { at: 2600, who: 'CONTROL', log: 'tool', text: 'anomaly_detector.py --car 51', set: { t_detector: 'working' }, pulse: ['control', 't_detector'] },
      { at: 3500, who: 'anomaly_detector.py', log: 'tool', text: 'Vueltas anómalas marcadas', set: { t_detector: 'ok', control: 'ok' }, pulse: ['t_detector', 't_analyzer'] },
      { at: 4300, who: 'ANALISTA', log: 'tool', text: 'race_analyzer.py --car 51 (sin vueltas marcadas)', set: { t_analyzer: 'working' }, pulse: ['analyst', 't_analyzer'] },
      { at: 5300, who: 'ANALISTA', log: 'msg', text: 'Ritmo calculado solo con vueltas limpias. (Cifra omitida en la demo.)', set: { t_analyzer: 'ok' } },
      { at: 6400, set: { analyst: 'ok', radio: 'working' }, pulse: ['analyst', 'radio'] },
      { at: 7300, set: { radio: 'ok' } }
    ] },

    { id: 'r4', lane: 'dev', start: '12:44:30', title: 'Comprobación antes de commit (simulado)', result: 'APTO', steps: [
      { at: 0, who: 'VERIFICADOR', log: 'tool', text: 'python tools/verify_data.py', set: { 'data-verifier': 'working' } },
      { at: 1000, who: 'VERIFICADOR', log: 'msg', text: 'Sin errores internos. 3 coches sospechosos (51, 8, 56).' },
      { at: 1800, set: { 'data-verifier': 'ok', 'license-guardian': 'working' }, pulse: ['data-verifier', 'license-guardian'] },
      { at: 2500, who: 'LICENCIAS', log: 'tool', text: 'Revisa .gitignore y archivos rastreados' },
      { at: 3300, who: 'LICENCIAS', log: 'tool', text: 'git log --all -- assets/monza2023.json' },
      { at: 4200, who: 'LICENCIAS', log: 'msg', text: 'APTO (simulado: el agente aún no se ha ejecutado de verdad).' },
      { at: 4600, set: { 'license-guardian': 'ok', d_git: 'working' }, pulse: ['license-guardian', 'd_git'] },
      { at: 5200, set: { d_git: 'ok' } }
    ] }
  ]
};
