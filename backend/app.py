"""Muro de boxes backend: jobs API, SSE events and the static frontend, on 127.0.0.1 only.

Run from Muro_Boxes/:  backend\\.venv\\Scripts\\python backend\\app.py
"""
import asyncio
import json
import os

import uvicorn
from anthropic import AsyncAnthropic
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from agents import load_agents
from config import ROOT, Settings
from jobs import JobStore
from orchestrator import Orchestrator

settings = Settings.from_env()
agents = load_agents()
store = JobStore()
orchestrator = Orchestrator(AsyncAnthropic(), settings, agents)  # the SDK reads ANTHROPIC_API_KEY itself
LOCAL_HOSTS = ["127.0.0.1", "localhost"]

app = FastAPI(title="Muro de boxes")
app.add_middleware(TrustedHostMiddleware, allowed_hosts=LOCAL_HOSTS)  # blocks DNS rebinding


@app.middleware("http")
async def same_origin_posts(request: Request, call_next):
    """Only the page served here may start, answer or cancel jobs (blocks other websites)."""
    origin = request.headers.get("origin")
    if request.method == "POST" and origin and origin not in {f"http://{h}:{settings.port}" for h in LOCAL_HOSTS}:
        return JSONResponse({"detail": "Origen no permitido"}, status_code=403)
    return await call_next(request)


class JobIn(BaseModel):
    text: str = Field(min_length=1, max_length=2000)


class AnswerIn(BaseModel):
    question_id: str = Field(min_length=1, max_length=64)
    text: str = Field(min_length=1, max_length=2000)


def _job(job_id: str):
    job = store.get(job_id)
    if job is None:
        raise HTTPException(404, "Trabajo no encontrado")
    return job


@app.get("/api/health")
def health():
    # Booleans only: the key itself never leaves the backend.
    return {"model_configured": bool(settings.model), "key_configured": bool(os.getenv("ANTHROPIC_API_KEY")),
            "monza_web_dir_found": settings.monza_web_dir.is_dir(), "agents": list(agents)}


@app.post("/api/jobs")
async def create_job(body: JobIn):
    if not settings.model:
        raise HTTPException(503, "Falta ANTHROPIC_MODEL en .env")
    job = store.create(body.text.strip())
    job.task = asyncio.create_task(orchestrator.run_job(job))
    return {"id": job.id}


@app.get("/api/jobs")
def list_jobs():
    return [job.summary() for job in sorted(store.jobs.values(), key=lambda j: j.created, reverse=True)]


@app.get("/api/jobs/{job_id}/events")
async def job_events(job_id: str, request: Request):
    job = _job(job_id)
    queue: asyncio.Queue = asyncio.Queue()
    # Subscribe and snapshot with no await in between, so no event is lost or duplicated.
    job.subscribers.add(queue)
    backlog = list(job.events)

    async def stream():
        try:
            for event in backlog:
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                if event["type"] == "job_done":
                    return
            while not await request.is_disconnected():
                try:
                    event = await asyncio.wait_for(queue.get(), 15)
                except TimeoutError:
                    yield ": ping\n\n"
                    continue
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                if event["type"] == "job_done":
                    return
        finally:
            job.subscribers.discard(queue)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@app.post("/api/jobs/{job_id}/answer")
def answer(job_id: str, body: AnswerIn):
    job = _job(job_id)
    try:
        job.answer(body.question_id, body.text.strip())
    except KeyError:
        raise HTTPException(404, "Pregunta no encontrada")
    except ValueError as exc:
        raise HTTPException(409, str(exc))
    return {"ok": True}


@app.post("/api/jobs/{job_id}/cancel")
def cancel(job_id: str):
    job = _job(job_id)
    if job.status != "running" or job.task is None:
        raise HTTPException(409, "El trabajo no está en curso")
    job.task.cancel()
    return {"ok": True}


# Static frontend: only these paths, so .env and backend/ are never served.
app.mount("/css", StaticFiles(directory=ROOT / "css"), name="css")
app.mount("/js", StaticFiles(directory=ROOT / "js"), name="js")


@app.get("/data/runs.js")
def demo_runs():
    return FileResponse(ROOT / "data" / "runs.js", media_type="text/javascript")


@app.get("/")
def index():
    return FileResponse(ROOT / "index.html")


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=settings.port)
