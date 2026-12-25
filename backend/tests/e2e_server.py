"""The real backend with a scripted model, for browser tests: python -m tests.e2e_server [port] [data folder]"""

from __future__ import annotations

import sys
import tempfile

import uvicorn

from lumi import config
from lumi.ai import embed, gateway
from lumi.app import create_app

from .fakes import Script, fake_vectors


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8123
    data = sys.argv[2] if len(sys.argv) > 2 else tempfile.mkdtemp(prefix="lumi-e2e-")
    cfg = config.Config(
        env={
            "LUMI_TOKEN": "e2e-token",
            "LUMI_DATA_DIR": data,
            "ANTHROPIC_API_KEY": "none",
            "LUMI_PORT": str(port),
        }
    )
    script = Script(delay=0.03)
    script.answer = answer
    gateway.factory = script
    embed.vectors = fake_vectors
    app = create_app(cfg)
    try:
        from lumi import seed

        seed.load_seed()
    except ImportError:
        pass
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


def answer(messages: list, model: str) -> object:
    """Adds a task when asked to, and otherwise writes a few sentences."""
    last = messages[-1]
    text = last.content if isinstance(last.content, str) else ""
    if last.type == "human" and "add a task" in text.lower():
        return [
            ("create_task", {"title": "Check the rollback plan", "due": "tomorrow 5pm", "project": "Alpha"})
        ]
    if last.type == "tool":
        return "I added the task."
    return "Three things changed in the **Alpha** plan this week:\n\n- The cutover window moved.\n- Rollback now reopens writes after the smoke tests.\n- Rohan owns the dashboard switch."


if __name__ == "__main__":
    main()
