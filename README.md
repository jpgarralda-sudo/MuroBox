# Muro de boxes

Consola interna para ver y dirigir el flujo de trabajo de nuestros agentes. Con doble clic funciona como demo, sin servidor ni internet. Con el backend, los agentes son reales.

## Cómo abrirlo

1. Haz doble clic en `index.html` y se abrirá en tu navegador.
2. Abre el muro de una de estas formas:
   - con el botón `[ ABRIR MURO ]` o `[ MURO ]`;
   - con la tecla `M`;
   - añadiendo `?muro=1` al final de la dirección.
3. Para cerrarlo, usa `[ X ]`, pulsa `Esc` o haz clic en el fondo oscurecido. Si hay una ficha abierta, el primer `Esc` cierra la ficha.

## Modo real: consola con agentes

Escribes una petición en la TERMINAL, JEFE la reparte entre los agentes, cada agente habla por su radio y, si alguno necesita una respuesta tuya, se la das desde la misma pantalla.

### Arrancar (la primera vez)

Todo en PowerShell, desde la carpeta `Muro_Boxes`:

1. Crea el entorno de Python e instala las dependencias:
   ```
   python -m venv backend\.venv
   backend\.venv\Scripts\python -m pip install -r backend\requirements.txt
   ```
2. Copia `.env.example` a `.env` y rellénalo (ver la tabla de abajo). Para las credenciales: `ant auth login` o una `ANTHROPIC_API_KEY`.
3. Arranca el backend:
   ```
   backend\.venv\Scripts\python backend\app.py
   ```
4. Abre `http://127.0.0.1:8790`. La etiqueta de arriba dirá **EN VIVO**. Si el backend no responde, la web vuelve al modo DEMO y lo dice en la terminal.

Tests del orquestador (con un cliente de Anthropic simulado, sin red ni clave): `cd backend` y `.venv\Scripts\python -m pytest`.

### Variables de entorno (`.env`)

| Variable | Obligatoria | Qué es |
|---|---|---|
| `ANTHROPIC_API_KEY` | sí, salvo que uses `ant auth login` | Clave de la API. Nunca llega al navegador. |
| `ANTHROPIC_MODEL` | sí | Modelo, por ejemplo `claude-opus-5-5`. Las herramientas web de INVESTIGADOR necesitan Claude 4.6 o posterior. |
| `MONZA_WEB_DIR` | no | Carpeta de Monza_Web. Por defecto, `../../Monza_Web` desde `Muro_Boxes`. |
| `MAX_TOOL_ITERATIONS` | no (8) | Vueltas de herramientas por agente. |
| `MAX_DELEGATIONS` | no (6) | Delegaciones de JEFE por trabajo. |
| `QUESTION_TIMEOUT_S` | no (300) | Segundos que espera una pregunta; después el agente sigue y lo dice. |
| `TOOL_TIMEOUT_S` | no (120) | Límite de cada herramienta local. |
| `MAX_TOKENS` | no (16000) | Tokens máximos de cada respuesta del modelo. |
| `PORT` | no (8790) | Puerto, siempre en 127.0.0.1. |

### Cómo se usa

- **Terminal**: prompt `> `, flechas arriba y abajo para repetir peticiones, `/help`, `/cancel [ID]` y `/clear`. Arriba se ve el trabajo activo y cuántos hay en curso. Puede haber varios trabajos a la vez.
- **Radios**: un canal por agente, cada uno con su color. El ámbar es solo para ti y para los avisos. Cada mensaje lleva hora, cabecera `<AGENTE> RADIO`, id corto del trabajo y texto. Los botones de arriba filtran por canal.
- **Preguntas**: el canal del agente parpadea y el mensaje trae botones (si hay opciones) o un campo de respuesta. La lista PREGUNTAS PENDIENTES de la terminal no deja que se pierda ninguna. Tu respuesta aparece en ámbar en ese canal.
- **Muro y REGISTRO**: se animan con los mismos eventos. HISTORIAL lista los trabajos reales; pulsar uno lo vuelve a mostrar.

### Agentes

| Puesto | id | Herramientas |
|---|---|---|
| JEFE | `boss` | `delegate`, `ask_user` |
| ANALISTA | `analyst` | `race_analyzer` (`car N`, `compare A B`, `lap N VUELTA`). Ya excluye las vueltas que marca el detector. |
| CONTROL | `control` | `anomaly_detector` (`--car`, `--type`, `--min-severity`, `--limit`) |
| DATOS | `data` | `verify_data` |
| INVESTIGADOR | `data-researcher` | búsqueda y lectura web de la API de Anthropic |
| VERIFICADOR | `data-verifier` | `verify_data` |
| LICENCIAS | `license-guardian` | git de solo lectura: `git_status`, `git_ls_files_data`, `git_log_data`, `git_diff_cached`, `git_check_ignore`, `git_remote` |

Todos tienen además `ask_user`. Los tres de desarrollo usan como prompt las instrucciones de `.claude/agents/*.md` de este repo (copia de las de Monza_Web), más una nota con las herramientas que tienen aquí: lo que no puedan comprobar lo deben marcar como «no comprobado».

### Seguridad

- Solo escucha en 127.0.0.1, rechaza otros `Host` y los POST que vengan de otra web.
- Solo se sirven `index.html`, `css/`, `js/` y `data/runs.js`: ni `.env` ni `backend/`.
- `run_tool` es una lista blanca cerrada. Cada argumento se valida, se ejecuta sin shell y con límite de tiempo, y la salida se recorta a 20.000 caracteres. Lo que está fuera de la lista se rechaza y se avisa por radio. **Ningún agente hace commit ni escribe archivos.**
- Lo que devuelven las herramientas sale de `monza2023.json` (licencia propietaria) y se envía a la API de Anthropic.

### Esquema de eventos

Un solo formato para la radio y para el muro, enviado por `GET /api/jobs/{id}/events` (SSE: eventos enviados por el servidor). Al conectarse llega primero todo lo ocurrido hasta ese momento:

```
{job_id, ts, agent, type, text?, tool?, question_id?, options?, state?, from?, to?}
```

- `ts`: milisegundos desde 1970.
- `agent`: id del puesto (tabla de arriba); `user` para tus respuestas.

| type | Campos | Significado |
|---|---|---|
| `job_started` | text | Petición recibida. |
| `agent_state` | state (`idle`, `working`, `ok`, `warn`) | Estado del puesto. |
| `delegate` | from, to, text | JEFE encarga una tarea (pulso en el muro). |
| `tool_call` | tool, text | Herramienta lanzada. |
| `tool_result` | tool, text | Primera línea del resultado. |
| `message` | text | Mensaje del agente por radio. |
| `question` | question_id, text, options? | El agente espera tu respuesta. |
| `answer` | question_id, text, to | Tu respuesta (`agent: user`; `to` es el agente que preguntó). |
| `warning` | text, tool?, question_id? | Aviso: herramienta rechazada, límite alcanzado, pregunta caducada... |
| `error` | text | Fallo del trabajo. |
| `job_done` | text (`OK`, `AVISO`, `CANCELADO`, `ERROR`) | Fin del trabajo. |

### Endpoints

- `POST /api/jobs` `{text}` → `{id}`
- `GET /api/jobs` → lista para el HISTORIAL, con tokens usados
- `GET /api/jobs/{id}/events` → SSE
- `POST /api/jobs/{id}/answer` `{question_id, text}` → 404 si la pregunta no existe, 409 si ya está cerrada
- `POST /api/jobs/{id}/cancel`
- `GET /api/health` → solo sí o no: modelo configurado, credencial presente y Monza_Web encontrado

Los trabajos se guardan **en memoria**: al reiniciar el backend se pierden.

### Coste por trabajo

**Sin medir todavía**: no se ha hecho ninguna ejecución con la API real. `GET /api/jobs` devuelve los tokens de entrada, salida y caché de cada trabajo. Con ellos y el precio del modelo que elijas se calcula el coste. Cada trabajo hace al menos dos llamadas a la API (JEFE al recibir la petición y al resumir) y unas dos más por cada agente al que se delegue.

## Qué muestra

- **FLUJO**: un diagrama con dos carriles.
  - CARRERA // PRODUCTO: PILOTO, JEFE, ANALISTA, CONTROL, DATOS, sus herramientas y RADIO.
  - DESARROLLO // REPOSITORIO: INVESTIGADOR, VERIFICADOR, LICENCIAS y GIT.

  Los mensajes viajan como pulsos entre los puestos, y cada puesto muestra su estado: en espera, trabajando, OK o aviso. Si pulsas un puesto, se abre su ficha. Debajo del diagrama está el registro de la ejecución.
- **HISTORIAL**: una tabla con las ejecuciones, las más recientes arriba. Si pulsas una fila, se reproduce esa ejecución.
- `[ REPETIR ]` vuelve a empezar la ejecución y `[ x1 ]` / `[ x2 ]` cambia la velocidad.

## Qué es demo

Sin backend, **todo es demo**. Las cuatro ejecuciones de ejemplo (r1 a r4) están guionizadas: sus mensajes se basan en hallazgos reales de las herramientas del 2026-12-10, pero no se ejecuta nada de verdad.

- Los tiempos de cada paso (`at`) están puestos a mano.
- En la demo, JEFE aparece como **propuesto**. En el modo real sí existe: es el orquestador del backend.
- La cifra de ritmo de r3 se ha omitido porque no hay una cifra real.
- El APTO de r4 es simulado: el agente de licencias aún no se ha ejecutado de verdad.

## Cómo añadir una ejecución

Edita `data/runs.js` y añade un objeto al array `runs`:

```js
{ id: 'r5', lane: 'race', start: '12:50:00', title: 'Texto de la pregunta', result: 'OK', steps: [
  { at: 0, who: 'PILOTO', log: 'pilot', text: 'Texto de la pregunta', set: { pilot: 'ok', boss: 'working' }, pulse: ['pilot', 'boss'] },
  { at: 900, who: 'JEFE', log: 'msg', text: 'Respuesta' },
  { at: 1800, set: { boss: 'ok' } }
] }
```

- `lane` puede ser `race` o `dev`.
- `result` puede ser `OK`, `APTO`, `AVISO` o `BLOQUEADO`. Los dos últimos se muestran en ámbar.
- Cada paso tiene estos campos. Todos son opcionales salvo `at`:
  - `at`: los milisegundos desde el inicio.
  - `who`: el nombre del puesto que habla, igual que su `name`. Así sus mensajes aparecen en su ficha.
  - `log`: el tipo de línea en el registro (`pilot`, `msg`, `tool` o `warn`).
  - `text`: el texto de la línea.
  - `set`: los estados que cambian, por ejemplo `{ id: 'idle' | 'working' | 'ok' | 'warn' }`.
  - `pulse`: un pulso `[desde, hasta]`, usando ids de puestos.
  - `warn`: si vale `true`, el pulso es ámbar.
- La duración que muestra el historial es el `at` más alto.

Para integrarlo con otras herramientas o probarlo, tienes disponible `window.Muro`, con `open()`, `close()`, `play('r1')` y `runs`. `window.Muro.live` es lo que usa `js/console.js` para animar el muro con eventos reales.
