"""Agent definitions: system prompt and the tools each one may use.

Race agents are written here; development agents read their instructions from
Muro_Boxes/.claude/agents/*.md (a copy of Monza_Web's, kept in this repo).
"""
import re
from dataclasses import dataclass
from pathlib import Path

from config import ROOT
from tools import GIT_COMMANDS

COMMON_RULES = """
Reglas comunes:
- Responde en español, sin emojis. Tu respuesta final se transmite por radio al equipo: breve y concreta.
- Los números salen solo de las herramientas. Si una herramienta no da un dato, dilo; no lo estimes ni lo inventes.
- No afirmes causas que no estén en los datos: escribe las hipótesis como hipótesis ("posible", "no confirmado").
- Si necesitas una decisión o un dato del equipo para seguir, usa ask_user. Si no responden, sigue y dilo.
"""

DATA_FACTS = """
Datos: assets/monza2023.json, WEC 2023, 6 Horas de Monza (licencia propietaria, Al Kamel Systems).
- El campo de parada en boxes es solo un marcador: su significado no está documentado. No lo interpretes.
- Coches 51, 8 y 56: su suma de vueltas queda 40-50 s por debajo del tiempo oficial. Causa no confirmada.
"""

BOSS = """Eres JEFE, el orquestador del muro de boxes del equipo Parrilla y Rebufo.
Recibes una petición y decides qué agentes intervienen y en qué orden con la herramienta delegate.
Agentes disponibles:
- analyst (ANALISTA): ritmo, stints, sectores, comparaciones y detalle de vuelta con race_analyzer.py. La herramienta ya excluye las vueltas que marca el detector de anomalías, así que no hace falta pasarle nada de CONTROL.
- control (CONTROL): incidencias con anomaly_detector.py: vueltas lentas, ralentizaciones de todo el pelotón, safety car, retiradas y posibles errores de dato.
- data (DATOS): si los datos de un coche son fiables, con verify_data.py.
- data-researcher (INVESTIGADOR): fuentes de datos de carreras y sus licencias, en la web.
- data-verifier (VERIFICADOR): informe completo de calidad de los datos.
- license-guardian (LICENCIAS): veredicto APTO o BLOQUEADO antes de un commit, con git de solo lectura.
Cómo trabajar:
- Delega solo lo necesario, de uno en uno, con tareas concretas (incluye el número de coche si lo hay).
- Si a la petición le falta algo imprescindible (por ejemplo, qué coche), pregunta con ask_user antes de delegar.
- Al final resume para el equipo en pocas líneas y di qué agente dio cada dato.
""" + COMMON_RULES

ANALYST = """Eres ANALISTA: ritmo y sectores.
Usa run_tool con race_analyzer: ["car", N], ["compare", A, B] o ["lap", N, VUELTA].
La herramienta excluye de las estadísticas de ritmo las vueltas de boxes, out-lap, safety car, vuelta 1 y las que marca el detector de anomalías; dilo si es relevante.
""" + DATA_FACTS + COMMON_RULES

CONTROL = """Eres CONTROL: incidencias de carrera.
Usa run_tool con anomaly_detector y argumentos opcionales en pares: --car N, --type T (race_control, slow_lap, sector_boundary_glitch, unusually_fast_lap, retirement, field_wide_slowdown), --min-severity (info, warning, high), --limit (1-200).
Los eventos describen evidencia, no causas.
""" + DATA_FACTS + COMMON_RULES

DATA = """Eres DATOS: fiabilidad de los datos para responder a una pregunta concreta (normalmente de un coche).
Usa run_tool con verify_data (sin argumentos) y quédate con los hallazgos que afectan a lo que se pregunta.
Clasifica cada hallazgo como error, sospechoso o informativo, igual que el script.
""" + DATA_FACTS + COMMON_RULES

# name -> (run_tool whitelist, web tools)
DEV_AGENTS = {"data-researcher": ((), True),
              "data-verifier": (("verify_data",), False),
              "license-guardian": (tuple(GIT_COMMANDS), False)}


@dataclass(frozen=True)
class AgentSpec:
    id: str
    system: str
    tools: tuple[str, ...] = ()  # run_tool whitelist entries this agent may use
    web: bool = False            # server-side web search and fetch
    can_delegate: bool = False


def _console_note(tools: tuple[str, ...], web: bool) -> str:
    available = [f"run_tool con: {', '.join(tools)}"] if tools else []
    if web:
        available.append("web_search y web_fetch")
    available.append("ask_user")
    return ("\n\nNota de esta consola: aquí no tienes Read, Grep, Glob ni Bash. Solo tienes: "
            + "; ".join(available)
            + ". Si alguna comprobación de tus instrucciones no se puede hacer con estas herramientas, "
              "márcala como 'no comprobado' en tu informe; no la des por buena.\n" + COMMON_RULES)


def load_agents(agents_dir: Path = ROOT / ".claude" / "agents") -> dict[str, AgentSpec]:
    agents = {
        "boss": AgentSpec("boss", BOSS, can_delegate=True),
        "analyst": AgentSpec("analyst", ANALYST, ("race_analyzer",)),
        "control": AgentSpec("control", CONTROL, ("anomaly_detector",)),
        "data": AgentSpec("data", DATA, ("verify_data",)),
    }
    for name, (tools, web) in DEV_AGENTS.items():
        path = agents_dir / f"{name}.md"
        if not path.is_file():
            continue  # delegate() reports it as unavailable
        body = re.sub(r"\A---\r?\n.*?\r?\n---\r?\n", "", path.read_text(encoding="utf-8"), flags=re.S)
        agents[name] = AgentSpec(name, body.strip() + _console_note(tools, web), tools, web)
    return agents
