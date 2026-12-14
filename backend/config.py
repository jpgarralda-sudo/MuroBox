"""Settings read from Muro_Boxes/.env. Nothing here is ever sent to the frontend."""
import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent  # Muro_Boxes/
load_dotenv(ROOT / ".env")  # also puts ANTHROPIC_API_KEY in os.environ for the SDK client


@dataclass
class Settings:
    model: str = ""
    monza_web_dir: Path = ROOT.parent.parent / "Monza_Web"
    max_tool_iterations: int = 8
    max_delegations: int = 6
    question_timeout_s: float = 300.0
    tool_timeout_s: float = 120.0
    max_tokens: int = 16000
    port: int = 8790

    @classmethod
    def from_env(cls) -> "Settings":
        d = cls()
        return cls(
            model=os.getenv("ANTHROPIC_MODEL", "").strip(),
            monza_web_dir=Path(os.getenv("MONZA_WEB_DIR") or d.monza_web_dir).resolve(),
            max_tool_iterations=int(os.getenv("MAX_TOOL_ITERATIONS", d.max_tool_iterations)),
            max_delegations=int(os.getenv("MAX_DELEGATIONS", d.max_delegations)),
            question_timeout_s=float(os.getenv("QUESTION_TIMEOUT_S", d.question_timeout_s)),
            tool_timeout_s=float(os.getenv("TOOL_TIMEOUT_S", d.tool_timeout_s)),
            max_tokens=int(os.getenv("MAX_TOKENS", d.max_tokens)),
            port=int(os.getenv("PORT", d.port)),
        )
