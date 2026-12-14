"""Runs a job: JEFE delegates to agents; every agent is its own Claude call with only its tools."""
import asyncio
import json
import uuid

from agents import AgentSpec
from config import Settings
from jobs import Job, now_ms
from tools import ToolRejected, run_tool

WEB_TOOLS = [{"type": "web_search_20260318", "name": "web_search", "max_uses": 5},
             {"type": "web_fetch_20260318", "name": "web_fetch", "max_uses": 5}]
ASK_USER = {
    "name": "ask_user",
    "description": "Pregunta algo al equipo y espera su respuesta. Úsala solo si la necesitas para seguir.",
    "input_schema": {"type": "object", "additionalProperties": False, "required": ["question"], "properties": {
        "question": {"type": "string"},
        "options": {"type": "array", "items": {"type": "string"}, "description": "Respuestas posibles, si son pocas y cerradas."}}},
}


def _first_line(text: str, limit: int = 160) -> str:
    lines = [l for l in text.splitlines() if l.strip()]
    head = (lines[0] if lines else "(sin salida)")[:limit]
    return head + (f" (+{len(lines) - 1} líneas)" if len(lines) > 1 else "")


def _error(tool_use_id: str, text: str) -> dict:
    return {"type": "tool_result", "tool_use_id": tool_use_id, "content": text, "is_error": True}


class Orchestrator:
    def __init__(self, client, settings: Settings, agents: dict[str, AgentSpec]):
        self.client = client
        self.settings = settings
        self.agents = agents

    # ---------- tool definitions ----------

    def _tools_for(self, spec: AgentSpec) -> list[dict]:
        tools = [ASK_USER]
        if spec.can_delegate:
            tools.append({
                "name": "delegate",
                "description": "Encarga una tarea a un agente y devuelve su respuesta final.",
                "input_schema": {"type": "object", "additionalProperties": False, "required": ["agent", "task"],
                                 "properties": {"agent": {"type": "string", "enum": [a for a in self.agents if a != "boss"]},
                                                "task": {"type": "string"}}},
            })
        if spec.tools:
            tools.append({
                "name": "run_tool",
                "description": "Ejecuta una herramienta local de la lista blanca con argumentos validados.",
                "input_schema": {"type": "object", "additionalProperties": False, "required": ["name", "args"],
                                 "properties": {"name": {"type": "string", "enum": list(spec.tools)},
                                                "args": {"type": "array", "items": {"type": "string"}}}},
            })
        if spec.web:
            tools += WEB_TOOLS
        return tools

    # ---------- job ----------

    async def run_job(self, job: Job) -> None:
        job.emit("boss", "job_started", text=job.text)
        try:
            await self.run_agent("boss", job.text, job)
            job.status, job.result = "done", ("AVISO" if job.warned else "OK")
        except asyncio.CancelledError:
            job.status, job.result = "cancelled", "CANCELADO"  # swallowed: the job task ends here
        except Exception as exc:  # report any failure on the radio instead of losing it
            job.status, job.result = "error", "ERROR"
            job.emit("boss", "error", text=f"{type(exc).__name__}: {exc}")
        finally:
            for future in job.questions.values():
                future.cancel()
            job.finished = now_ms()
            job.emit("boss", "job_done", text=job.result)

    # ---------- one agent ----------

    async def run_agent(self, agent_id: str, task: str, job: Job) -> str:
        spec = self.agents[agent_id]
        tools = self._tools_for(spec)
        messages: list[dict] = [{"role": "user", "content": task}]
        job.emit(agent_id, "agent_state", state="working")
        for _ in range(self.settings.max_tool_iterations):
            response = await self.client.messages.create(
                model=self.settings.model, max_tokens=self.settings.max_tokens, system=spec.system,
                tools=tools, messages=messages, cache_control={"type": "ephemeral"})
            job.add_usage(response.usage)
            messages.append({"role": "assistant", "content": response.content})  # append-only history
            texts = [b.text for b in response.content if b.type == "text" and b.text.strip()]
            for block in response.content:
                if block.type == "server_tool_use":
                    job.emit(agent_id, "tool_call", tool=block.name, text=f"{block.name} {json.dumps(block.input, ensure_ascii=False)}")
            if response.stop_reason == "pause_turn":
                continue
            if response.stop_reason == "refusal":
                job.emit(agent_id, "warning", text="El modelo ha rechazado la petición.")
                job.emit(agent_id, "agent_state", state="warn")
                return "El modelo ha rechazado la petición; sin respuesta."
            tool_uses = [b for b in response.content if b.type == "tool_use"]
            for text in texts:
                job.emit(agent_id, "message", text=text)
            if not tool_uses:
                if response.stop_reason == "max_tokens":
                    job.emit(agent_id, "warning", text="Respuesta cortada por el límite de tokens.")
                job.emit(agent_id, "agent_state", state="ok")
                return "\n".join(texts) or "(sin respuesta)"
            results = [await self._handle_tool(spec, use, job) for use in tool_uses]
            messages.append({"role": "user", "content": results})
        job.emit(agent_id, "warning", text=f"Límite de {self.settings.max_tool_iterations} iteraciones alcanzado; el agente no ha terminado.")
        job.emit(agent_id, "agent_state", state="warn")
        return "Sin terminar: se alcanzó el límite de iteraciones."

    async def _handle_tool(self, spec: AgentSpec, use, job: Job) -> dict:
        args = use.input if isinstance(use.input, dict) else {}
        if use.name == "delegate" and spec.can_delegate:
            return await self._delegate(use.id, args, job)
        if use.name == "ask_user":
            return await self._ask(spec.id, use.id, args, job)
        if use.name == "run_tool" and spec.tools:
            return await self._run_tool(spec, use.id, args, job)
        job.emit(spec.id, "warning", tool=use.name, text=f"Herramienta rechazada: {use.name} no está disponible.")
        return _error(use.id, f"Herramienta no disponible: {use.name}")

    async def _delegate(self, tool_use_id: str, args: dict, job: Job) -> dict:
        target, task = args.get("agent"), str(args.get("task", ""))
        if target not in self.agents or target == "boss":
            job.emit("boss", "warning", text=f"Delegación rechazada: agente no disponible ({target}).")
            return _error(tool_use_id, f"Agente no disponible: {target}")
        if job.delegations >= self.settings.max_delegations:
            job.emit("boss", "warning", text=f"Delegación rechazada: límite de {self.settings.max_delegations} por trabajo.")
            return _error(tool_use_id, "Límite de delegaciones alcanzado; resume con lo que tienes.")
        job.delegations += 1
        job.emit("boss", "delegate", text=task, **{"from": "boss", "to": target})
        answer = await self.run_agent(target, task, job)
        return {"type": "tool_result", "tool_use_id": tool_use_id, "content": answer}

    async def _ask(self, agent_id: str, tool_use_id: str, args: dict, job: Job) -> dict:
        question = str(args.get("question", "")).strip() or "(pregunta vacía)"
        options = [str(o) for o in args.get("options") or []] or None
        question_id = uuid.uuid4().hex[:8]
        future = asyncio.get_running_loop().create_future()
        job.questions[question_id] = future
        job.emit(agent_id, "question", question_id=question_id, text=question, options=options)
        timeout = self.settings.question_timeout_s
        try:
            answer = await asyncio.wait_for(future, timeout)
            job.emit("user", "answer", question_id=question_id, text=answer, to=agent_id)
            content = f"Respuesta del equipo: {answer}"
        except TimeoutError:
            job.answered.add(question_id)
            job.emit(agent_id, "warning", question_id=question_id, text=f"Sin respuesta tras {timeout:g} s; el agente sigue sin ella.")
            content = f"El equipo no respondió en {timeout:g} s. Continúa sin esa respuesta y dilo explícitamente."
        return {"type": "tool_result", "tool_use_id": tool_use_id, "content": content}

    async def _run_tool(self, spec: AgentSpec, tool_use_id: str, args: dict, job: Job) -> dict:
        name, tool_args = str(args.get("name", "")), args.get("args", [])
        shown = " ".join([name, *map(str, tool_args)]) if isinstance(tool_args, list) else name
        job.emit(spec.id, "tool_call", tool=name, text=shown)
        try:
            output = await run_tool(name, tool_args, spec.tools, self.settings.monza_web_dir, self.settings.tool_timeout_s)
        except ToolRejected as exc:
            job.emit(spec.id, "warning", tool=name, text=f"Herramienta rechazada: {exc}")
            return _error(tool_use_id, f"Rechazada: {exc}")
        job.emit(spec.id, "tool_result", tool=name, text=_first_line(output.split("\n", 1)[-1]))
        return {"type": "tool_result", "tool_use_id": tool_use_id, "content": output}
