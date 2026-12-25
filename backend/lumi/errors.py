"""One error shape for the whole API: what happened, and what to do next."""

from __future__ import annotations

from typing import Any


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, hint: str = "", **extra: Any) -> None:
        super().__init__(message)
        self.status, self.code, self.message, self.hint, self.extra = status, code, message, hint, extra

    def body(self) -> dict[str, Any]:
        return {"error": {"code": self.code, "message": self.message, "hint": self.hint, **self.extra}}


def not_found(what: str) -> ApiError:
    return ApiError(404, "not_found", f"That {what} does not exist.", "It may have been deleted.")


def conflict(what: str, current: dict[str, Any]) -> ApiError:
    return ApiError(
        409,
        "conflict",
        f"This {what} changed somewhere else.",
        "Choose which version to keep.",
        current=current,
    )


def invalid(field: str, message: str) -> ApiError:
    return ApiError(422, "invalid", message, "Fix the marked field and try again.", fields={field: message})
