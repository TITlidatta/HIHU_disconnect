"""Turns text into vectors on this computer with sentence-transformers. Nothing is sent anywhere.
The model file is downloaded once from Hugging Face; after that it works offline."""

from __future__ import annotations

import logging
import os
import threading
from typing import Any

import numpy as np

from .. import config

log = logging.getLogger("lumi")
_lock = threading.Lock()
_model: Any = None
problem = ""  # why search by meaning is not available


def _load() -> Any:
    global _model, problem
    with _lock:
        if _model is None and not problem:
            os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
            os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
            name = config.current.get("embedding_model")
            try:
                from sentence_transformers import SentenceTransformer

                try:
                    _model = SentenceTransformer(name, device="cpu", local_files_only=True)
                except Exception:
                    log.info("Downloading the embedding model %s once", name)
                    _model = SentenceTransformer(name, device="cpu")
            except Exception as e:
                problem = f"The embedding model could not be loaded ({type(e).__name__})."
                log.warning("%s Searching by keyword only.", problem)
        return _model


def vectors(texts: list[str]) -> np.ndarray | None:
    """Unit vectors, or None when the model is missing. Then search uses keywords only and says so."""
    model = _load()
    if model is None or not texts:
        return None
    with _lock:
        out = model.encode(texts, batch_size=32, normalize_embeddings=True, show_progress_bar=False)
    return np.asarray(out, dtype=np.float32)


def loaded() -> bool:
    """True when vectors come at once, without waiting for the model to load."""
    return _model is not None


def retry() -> None:
    """Forget an earlier failure, for example after the internet came back."""
    global problem
    problem = ""
