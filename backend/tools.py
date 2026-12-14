"""Closed whitelist of local tools the agents may run (scripts and read-only git).

Every call is turned into a fixed argv after validating each argument, and run with
asyncio.create_subprocess_exec: no shell, a timeout, and the process is killed on cancel.
"""
import asyncio
import os
import re
import shutil
import sys
from pathlib import Path

CAR = re.compile(r"\d{1,3}")
ANOMALY_TYPES = {"race_control", "slow_lap", "sector_boundary_glitch", "unusually_fast_lap",
                 "retirement", "field_wide_slowdown"}  # the types tools/anomaly_detector.py emits
SEVERITIES = {"info", "warning", "high"}
MAX_OUTPUT_CHARS = 20000
GIT_COMMANDS = {
    "git_status": ["status", "--short"],
    "git_ls_files_data": ["ls-files", "assets/monza2023.json"],
    "git_log_data": ["log", "--all", "--oneline", "--", "assets/monza2023.json"],
    "git_diff_cached": ["diff", "--cached", "--name-only"],
    "git_check_ignore": ["check-ignore", "-v", "assets/monza2023.json"],
    "git_remote": ["remote", "-v"],
}


class ToolRejected(Exception):
    """The call is outside the whitelist or its arguments are not valid."""


def _car(value: str) -> str:
    if not CAR.fullmatch(value):
        raise ToolRejected(f"número de coche no válido: {value!r}")
    return value


def _race_analyzer(args: list[str]) -> list[str]:
    match args:
        case ["car", no]:
            return ["car", _car(no)]
        case ["compare", a, b]:
            return ["compare", _car(a), _car(b)]
        case ["lap", no, lap] if lap.isdigit() and 1 <= int(lap) <= 999:
            return ["lap", _car(no), lap]
    raise ToolRejected("race_analyzer acepta: car N | compare A B | lap N VUELTA")


def _anomaly_detector(args: list[str]) -> list[str]:
    if len(args) % 2:
        raise ToolRejected("anomaly_detector espera pares --opción valor")
    checks = {
        "--car": lambda v: bool(CAR.fullmatch(v)),
        "--type": lambda v: v in ANOMALY_TYPES,
        "--min-severity": lambda v: v in SEVERITIES,
        "--limit": lambda v: v.isdigit() and 1 <= int(v) <= 200,
    }
    seen = set()
    for flag, value in zip(args[::2], args[1::2]):
        if flag not in checks or flag in seen or not checks[flag](value):
            raise ToolRejected(f"argumento no válido para anomaly_detector: {flag} {value}")
        seen.add(flag)
    return args


def _no_args(args: list[str]) -> list[str]:
    if args:
        raise ToolRejected("esta herramienta no admite argumentos")
    return []


def build_argv(name: str, args: list[str]) -> list[str]:
    """Validated argv for a whitelisted tool. Raises ToolRejected otherwise."""
    if not isinstance(args, list) or not all(isinstance(a, str) for a in args):
        raise ToolRejected("args debe ser una lista de textos")
    scripts = {"race_analyzer": _race_analyzer, "anomaly_detector": _anomaly_detector, "verify_data": _no_args}
    if name in scripts:
        return [sys.executable, f"tools/{name}.py", *scripts[name](args)]
    if name in GIT_COMMANDS:
        _no_args(args)
        git = shutil.which("git")
        if not git:
            raise ToolRejected("git no está instalado")
        return [git, *GIT_COMMANDS[name]]
    raise ToolRejected(f"herramienta fuera de la lista blanca: {name}")


async def run_tool(name: str, args: list[str], allowed: tuple[str, ...], cwd: Path, timeout_s: float) -> str:
    """Run one whitelisted tool for an agent that is allowed to use it; returns text for the model."""
    if name not in allowed:
        raise ToolRejected(f"herramienta no permitida para este agente: {name}")
    argv = build_argv(name, args)
    # Monza tools print JSON with non-ASCII text; force UTF-8 so a Windows code page cannot break them.
    env = {**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"}
    proc = await asyncio.create_subprocess_exec(*argv, cwd=cwd, env=env,
                                                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout_s)
    except TimeoutError:
        proc.kill()
        await proc.wait()
        raise ToolRejected(f"{name} superó el límite de {timeout_s:.0f} s")
    except asyncio.CancelledError:
        proc.kill()
        raise
    text = out.decode("utf-8", "replace")
    if err.strip():
        text += "\n[stderr]\n" + err.decode("utf-8", "replace")
    if name == "git_remote":
        text = re.sub(r"://[^@/\s]+@", "://<credenciales-ocultas>@", text)
    if len(text) > MAX_OUTPUT_CHARS:
        text = text[:MAX_OUTPUT_CHARS] + f"\n[salida recortada: {MAX_OUTPUT_CHARS} de {len(text)} caracteres]"
    return f"exit_code={proc.returncode}\n{text}"
