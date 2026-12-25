"""Builds the FastAPI app: security, one error shape, safe retries, and the built web app."""

from __future__ import annotations

import asyncio
import importlib
import inspect
import logging
import pkgutil
import secrets
from collections import defaultdict
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response

from . import __version__, config, db, features
from .clock import iso
from .errors import ApiError
from .features import health

log = logging.getLogger("lumi")
DIST = config.ROOT / "frontend" / "dist"
CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
    "font-src 'self'; connect-src 'self' http://127.0.0.1:* http://localhost:*; frame-src 'self' blob: data:; "
    "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)


def feature_modules() -> list[Any]:
    names = sorted(m.name for m in pkgutil.iter_modules(features.__path__))
    return [importlib.import_module(f"lumi.features.{n}") for n in names]


def require_token(request: Request) -> None:
    given = request.headers.get("authorization", "").removeprefix("Bearer ")
    if not secrets.compare_digest(given.encode(), config.current.token.encode()):
        raise ApiError(
            401, "bad_token", "The token was rejected.", "Copy LUMI_TOKEN again from the .env file."
        )


def init_storage() -> list[Any]:
    modules = feature_modules()
    db.init(config.current.data_dir / "lumi.db", [m.SCHEMA for m in modules if hasattr(m, "SCHEMA")])
    for m in modules:
        if hasattr(m, "setup"):
            m.setup()
    return modules


def create_app(cfg: config.Config, *, background: bool = True) -> FastAPI:
    config.current = cfg
    modules = init_storage()

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        tasks: list[asyncio.Task[Any]] = []
        begun = health.starting()
        for m in modules:
            if hasattr(m, "recover"):
                m.recover()
            if background and hasattr(m, "background"):
                tasks.append(asyncio.create_task(m.background()))
        health.started(begun)
        yield
        for m in modules:
            if hasattr(m, "shutdown"):
                result = m.shutdown()
                if inspect.isawaitable(result):
                    await result
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    app = FastAPI(
        title="Lumi", version=__version__, lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None
    )
    for m in modules:
        if hasattr(m, "router"):
            app.include_router(m.router, prefix="/api", dependencies=[Depends(require_token)])

    locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)

    @app.middleware("http")
    async def retry_safely(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        """The same Idempotency-Key gets the first answer again instead of a second record."""
        key = request.headers.get("idempotency-key")
        authorised = secrets.compare_digest(
            request.headers.get("authorization", "").encode(), f"Bearer {cfg.token}".encode()
        )
        if not key or not authorised or request.method == "GET":
            return await call_next(request)
        full = f"{request.method} {request.url.path} {key}"
        async with locks[full]:
            seen = db.one("SELECT status, body FROM idempotency WHERE key=?", full)
            if seen is None:
                response = await call_next(request)
                body = b"".join([chunk async for chunk in response.body_iterator])  # type: ignore[attr-defined]
                if response.status_code < 500:
                    db.run(
                        "INSERT OR IGNORE INTO idempotency VALUES(?,?,?,?)",
                        full,
                        response.status_code,
                        body,
                        iso(),
                    )
                seen = {"status": response.status_code, "body": body}
        locks.pop(full, None)
        return Response(seen["body"], seen["status"], media_type="application/json")

    @app.middleware("http")
    async def headers(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = CSP
        if request.url.path.startswith("/api"):
            response.headers["Cache-Control"] = "no-store"
        return response

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[o.strip() for o in cfg.get("cors_origins").split(",") if o.strip()],
        allow_methods=["*"],
        allow_headers=["authorization", "content-type", "idempotency-key"],
    )
    # Only answer to local names, so a web page cannot reach Lumi through a DNS trick.
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])

    @app.exception_handler(ApiError)
    async def api_error(_: Request, e: ApiError) -> JSONResponse:
        return JSONResponse(e.body(), e.status)

    @app.exception_handler(RequestValidationError)
    async def bad_input(_: Request, e: RequestValidationError) -> JSONResponse:
        fields = {str(x["loc"][-1]): str(x["msg"]).removeprefix("Value error, ") for x in e.errors()}
        body = {
            "code": "invalid",
            "message": "Some fields are not valid.",
            "hint": "Fix the marked fields.",
            "fields": fields,
        }
        return JSONResponse({"error": body}, 422)

    @app.exception_handler(Exception)
    async def crashed(request: Request, e: Exception) -> JSONResponse:
        log.error("%s %s failed: %s", request.method, request.url.path, type(e).__name__, exc_info=e)
        for m in modules:
            if hasattr(m, "on_crash"):
                m.on_crash(e, request.url.path)
        text = "The database is busy." if "locked" in str(e) else "Something went wrong inside the backend."
        body = {"code": "server_error", "message": text, "hint": "Nothing was changed. Try again."}
        return JSONResponse({"error": body}, 500)

    @app.get("/{path:path}", include_in_schema=False)
    async def web(path: str) -> Response:
        if path.startswith("api/") or path == "api":
            raise ApiError(404, "not_found", "That address does not exist in the API.")
        target = (DIST / path).resolve()
        if path and target.is_relative_to(DIST) and target.is_file():
            cache = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
            return FileResponse(target, headers={"Cache-Control": cache})
        if (DIST / "index.html").exists():
            return FileResponse(DIST / "index.html", headers={"Cache-Control": "no-cache"})
        return Response("The web app is not built yet. Run: python start.py", 503, media_type="text/plain")

    return app
