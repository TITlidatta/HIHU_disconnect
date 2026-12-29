"""The Claude models Lumi knows, their prices, and exact cost sums.

Money is counted in whole nano-dollars (1 USD = 1,000,000,000), so totals always add up exactly."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from .. import db


@dataclass(frozen=True)
class Model:
    id: str
    label: str
    input: int  # nano-dollars per token: $4 per million tokens is 4000
    output: int
    cached: int
    context: int
    max_output: int = 128_000
    # Haiku 5.5 costs more when the prompt is longer than this.
    long_from: int = 0
    long_input: int = 0
    long_output: int = 0


# Only models the gateway key may call. Lumi stores the plain name; the gateway wants the provider in front.
PROVIDER = "@anthropic/"
CATALOG = [
    Model("claude-opus-5-6", "Claude Opus 5.6", 4000, 20000, 200, 1_000_000),
    Model("claude-haiku-5-5", "Claude Haiku 5.5", 100, 500, 10, 1_000_000, 64_000, 100_000, 500, 2500),
    Model("claude-fable-5-2", "Claude Fable 5.2", 8000, 40000, 200, 1_000_000),
    Model("claude-opus-5-5", "Claude Opus 5.5", 4000, 20000, 200, 1_000_000),
    Model("claude-sonnet-5-5", "Claude Sonnet 5.5", 2000, 10000, 100, 1_000_000),
]
BY_ID = {m.id: m for m in CATALOG}
DEFAULT_ORDER = ["claude-opus-5-6", "claude-sonnet-5-5", "claude-haiku-5-5"]


def order(first: str = "") -> list[str]:
    """The default model, then the fallbacks. An assistant's own model goes in front."""
    saved = [m for m in db.get_kv("model_order", DEFAULT_ORDER) if m in BY_ID] or DEFAULT_ORDER
    return [first, *(m for m in saved if m != first)] if first in BY_ID else saved


def cost(model: str, usage: dict[str, Any]) -> int:
    m = BY_ID[model]
    total, out = int(usage.get("input_tokens") or 0), int(usage.get("output_tokens") or 0)
    detail = usage.get("input_token_details") or {}
    read = int(detail.get("cache_read") or 0)
    written = int(detail.get("cache_creation") or 0) + int(detail.get("ephemeral_5m_input_tokens") or 0)
    fresh = max(0, total - read - written)
    price_in, price_out, cached = m.input, m.output, m.cached
    if m.long_from and total > m.long_from:
        price_in, price_out, cached = m.long_input, m.long_output, m.long_input // 10
    # Writing to the cache costs a quarter more than normal input.
    return fresh * price_in + read * cached + written * price_in * 5 // 4 + out * price_out
