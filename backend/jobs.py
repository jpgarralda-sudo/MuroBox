"""In-memory jobs and their event log. Persistence (a database) is left for later."""
import asyncio
import time
import uuid
from dataclasses import dataclass, field


def now_ms() -> int:
    return int(time.time() * 1000)


@dataclass
class Job:
    id: str
    text: str
    created: int = field(default_factory=now_ms)
    finished: int | None = None
    status: str = "running"  # running | done | cancelled | error
    result: str = ""         # OK | AVISO | CANCELADO | ERROR
    events: list[dict] = field(default_factory=list)
    subscribers: set[asyncio.Queue] = field(default_factory=set)
    questions: dict[str, asyncio.Future] = field(default_factory=dict)
    answered: set[str] = field(default_factory=set)
    delegations: int = 0
    warned: bool = False
    usage: dict[str, int] = field(default_factory=lambda: {
        "input_tokens": 0, "output_tokens": 0, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0})
    task: asyncio.Task | None = None

    def emit(self, agent: str, type: str, **fields) -> dict:
        """Append one event (the single schema shared by the radio and the wall) and fan it out."""
        event = {"job_id": self.id, "ts": now_ms(), "agent": agent, "type": type,
                 **{k: v for k, v in fields.items() if v is not None}}
        if type == "warning" or (type == "agent_state" and fields.get("state") == "warn"):
            self.warned = True
        self.events.append(event)
        for queue in self.subscribers:
            queue.put_nowait(event)
        return event

    def add_usage(self, usage) -> None:
        for key in self.usage:
            self.usage[key] += getattr(usage, key, 0) or 0

    def answer(self, question_id: str, text: str) -> None:
        """Resolve a pending question. KeyError if unknown, ValueError if already closed."""
        if question_id in self.answered:
            raise ValueError("pregunta ya respondida o caducada")
        future = self.questions.get(question_id)
        if future is None:
            raise KeyError(question_id)
        if future.done():
            raise ValueError("pregunta ya respondida o caducada")
        self.answered.add(question_id)
        future.set_result(text)

    def summary(self) -> dict:
        agents = list(dict.fromkeys(e["agent"] for e in self.events if e["type"] == "agent_state"))
        end = self.finished or now_ms()
        return {"id": self.id, "text": self.text, "created": self.created, "finished": self.finished,
                "status": self.status, "result": self.result, "agents": agents,
                "duration_s": round((end - self.created) / 1000, 1), "usage": self.usage,
                "pending_questions": [q for q, f in self.questions.items() if not f.done()]}


class JobStore:
    def __init__(self) -> None:
        self.jobs: dict[str, Job] = {}

    def create(self, text: str) -> Job:
        job = Job(id=uuid.uuid4().hex[:12], text=text)
        self.jobs[job.id] = job
        return job

    def get(self, job_id: str) -> Job | None:
        return self.jobs.get(job_id)
