"""Orchestrator tests with a scripted fake Anthropic client (no network, no API key)."""
import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest

from agents import load_agents
from config import Settings
from jobs import JobStore
from orchestrator import Orchestrator
from tools import ToolRejected, build_argv, run_tool

MONZA = Settings().monza_web_dir


def text(t):
    return SimpleNamespace(type="text", text=t)


def tool_use(name, inp, id="tu1"):
    return SimpleNamespace(type="tool_use", id=id, name=name, input=inp)


def reply(*content, stop="end_turn"):
    usage = SimpleNamespace(input_tokens=10, output_tokens=5, cache_read_input_tokens=0, cache_creation_input_tokens=0)
    return SimpleNamespace(content=list(content), stop_reason=stop, usage=usage)


class FakeClient:
    """Returns scripted replies in order; records every request."""

    def __init__(self, replies, block: asyncio.Event | None = None):
        self.replies = list(replies)
        self.calls = []
        self.block = block
        self.messages = self

    async def create(self, **kwargs):
        self.calls.append({**kwargs, "messages": list(kwargs["messages"])})  # snapshot: the list keeps growing
        if self.block:
            await self.block.wait()
        return self.replies.pop(0)


def make(replies, **settings):
    client = FakeClient(replies)
    orch = Orchestrator(client, Settings(model="test-model", **settings), load_agents())
    return orch, client, JobStore().create("¿Cómo va el ritmo del coche 51?")


async def wait_for_event(job, type, timeout=2.0):
    for _ in range(int(timeout / 0.01)):
        found = [e for e in job.events if e["type"] == type]
        if found:
            return found[0]
        await asyncio.sleep(0.01)
    raise AssertionError(f"no llegó ningún evento {type}")


def last_tool_result(client):
    return client.calls[-1]["messages"][-1]["content"][0]


async def test_delegation():
    orch, client, job = make([
        reply(tool_use("delegate", {"agent": "control", "task": "Incidencias del coche 51"}), stop="tool_use"),
        reply(text("Sin incidencias destacables en los datos.")),
        reply(text("Resumen: CONTROL no ve incidencias.")),
    ])
    await orch.run_job(job)

    delegate = next(e for e in job.events if e["type"] == "delegate")
    assert (delegate["from"], delegate["to"]) == ("boss", "control")
    states = [(e["agent"], e["state"]) for e in job.events if e["type"] == "agent_state"]
    assert ("control", "working") in states and ("control", "ok") in states
    assert last_tool_result(client)["content"] == "Sin incidencias destacables en los datos."
    assert job.events[-1] == {**job.events[-1], "type": "job_done", "text": "OK"}
    assert client.calls[1]["system"] == orch.agents["control"].system  # its own prompt
    assert [t["name"] for t in client.calls[1]["tools"]] == ["ask_user", "run_tool"]  # only its tools


async def test_question_answered():
    orch, client, job = make([
        reply(tool_use("ask_user", {"question": "¿Qué coche?", "options": ["51", "8"]}), stop="tool_use"),
        reply(text("Entendido: coche 51.")),
    ])
    task = asyncio.create_task(orch.run_job(job))
    question = await wait_for_event(job, "question")
    assert question["options"] == ["51", "8"]
    job.answer(question["question_id"], "51")
    await task

    answer = next(e for e in job.events if e["type"] == "answer")
    assert answer["agent"] == "user" and answer["text"] == "51" and answer["to"] == "boss"
    assert "51" in last_tool_result(client)["content"]
    with pytest.raises(ValueError):
        job.answer(question["question_id"], "8")  # cannot answer twice
    assert job.result == "OK"


async def test_question_timeout():
    orch, client, job = make([
        reply(tool_use("ask_user", {"question": "¿Qué coche?"}), stop="tool_use"),
        reply(text("Sigo sin respuesta: no sé qué coche analizar.")),
    ], question_timeout_s=0.05)
    await orch.run_job(job)

    warning = next(e for e in job.events if e["type"] == "warning")
    assert warning["question_id"] and "Sin respuesta" in warning["text"]
    assert "no respondió" in last_tool_result(client)["content"]
    with pytest.raises(ValueError):
        job.answer(warning["question_id"], "51")  # expired
    assert job.result == "AVISO"


async def test_tool_outside_whitelist_is_rejected(monkeypatch):
    async def no_subprocess(*args, **kwargs):
        raise AssertionError("no debería ejecutarse ningún proceso")
    monkeypatch.setattr(asyncio, "create_subprocess_exec", no_subprocess)

    orch, client, job = make([
        reply(tool_use("delegate", {"agent": "control", "task": "Incidencias"}), stop="tool_use"),
        reply(tool_use("run_tool", {"name": "rm", "args": ["-rf", "/"]}, id="a"),
              tool_use("run_tool", {"name": "anomaly_detector", "args": ["--car", "51; rm"]}, id="b"),
              tool_use("run_tool", {"name": "git_status", "args": []}, id="c"), stop="tool_use"),
        reply(text("No he podido ejecutar nada.")),
        reply(text("Resumen.")),
    ])
    await orch.run_job(job)

    results = client.calls[2]["messages"][-1]["content"]
    assert all(r["is_error"] for r in results)
    warnings = [e["text"] for e in job.events if e["type"] == "warning"]
    assert len(warnings) == 3 and all("rechazada" in w.lower() for w in warnings)
    assert job.result == "AVISO"


def test_argument_validation():
    assert build_argv("race_analyzer", ["car", "51"])[-2:] == ["car", "51"]
    for name, args in [("race_analyzer", ["car", "51 && del"]), ("race_analyzer", ["car"]),
                       ("anomaly_detector", ["--type", "made_up"]), ("anomaly_detector", ["--limit", "5000"]),
                       ("verify_data", ["--x"]), ("git_status", ["--porcelain"]), ("python", ["-c", "1"])]:
        with pytest.raises(ToolRejected):
            build_argv(name, args)


async def test_cancel_job():
    block = asyncio.Event()  # never set: the model call hangs until cancelled
    client = FakeClient([], block=block)
    orch = Orchestrator(client, Settings(model="test-model"), load_agents())
    job = JobStore().create("algo largo")
    job.task = asyncio.create_task(orch.run_job(job))
    await wait_for_event(job, "agent_state")
    job.task.cancel()
    await job.task

    assert job.status == "cancelled" and job.result == "CANCELADO"
    assert job.events[-1]["type"] == "job_done" and job.events[-1]["text"] == "CANCELADO"


@pytest.mark.skipif(not (MONZA / "tools" / "verify_data.py").is_file(), reason="Monza_Web no está disponible")
async def test_real_whitelisted_tool_runs():
    out = await run_tool("verify_data", [], ("verify_data",), MONZA, 120)
    assert out.startswith("exit_code=") and '"summary"' in out
