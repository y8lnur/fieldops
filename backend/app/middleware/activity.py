"""Request-logging middleware: пишет каждый API-вызов в user_activity.

Лог идёт в фоне через asyncio.create_task — не блокирует ответ.
Авторизацию узнаёт по JWT-куке (без обращения к users — берём id из payload).

Skip-list: статика, /health, OPTIONS-preflights, сам activity-endpoint
(чтобы не плодить рекурсивных записей при поллинге дашборда).
"""
from __future__ import annotations

import asyncio
import logging
import time

from fastapi import Request, Response
from starlette.middleware.base import BaseHTTPMiddleware

from app.auth.deps import COOKIE_NAME
from app.auth.security import decode_token
from app.db.models import UserActivity
from app.db.session import SessionLocal

logger = logging.getLogger(__name__)

# Не пишем в лог эти пути (шумные/служебные)
_SKIP_PREFIXES = (
    "/health",
    "/docs",
    "/redoc",
    "/openapi.json",
    "/favicon",
    "/api/admin/activity",  # сам дашборд — иначе при поллинге плодит шум
)


def _should_skip(path: str, method: str) -> bool:
    if method == "OPTIONS":
        return True
    for p in _SKIP_PREFIXES:
        if path.startswith(p):
            return True
    return False


def _extract_user_id(request: Request) -> int | None:
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        return None
    payload = decode_token(token)
    if not payload:
        return None
    sub = payload.get("sub")
    if sub is None:
        return None
    try:
        return int(sub)
    except (TypeError, ValueError):
        return None


def _client_ip(request: Request) -> str | None:
    # Cloudflared / прокси кладут реальный IP сюда
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()[:64]
    if request.client:
        return request.client.host[:64]
    return None


def _log_to_db(
    user_id: int | None,
    method: str,
    path: str,
    status_code: int | None,
    duration_ms: int | None,
    ip: str | None,
    user_agent: str | None,
) -> None:
    try:
        with SessionLocal() as session:
            session.add(
                UserActivity(
                    user_id=user_id,
                    method=method,
                    path=path,
                    status_code=status_code,
                    duration_ms=duration_ms,
                    ip=ip,
                    user_agent=user_agent,
                )
            )
            session.commit()
    except Exception as exc:  # noqa: BLE001
        logger.warning("activity log failed: %s", exc)


class ActivityLogMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        path = request.url.path
        method = request.method
        if _should_skip(path, method):
            return await call_next(request)

        start = time.perf_counter()
        user_id = _extract_user_id(request)
        ua = request.headers.get("user-agent")
        if ua:
            ua = ua[:512]
        ip = _client_ip(request)

        response: Response = await call_next(request)
        duration_ms = int((time.perf_counter() - start) * 1000)
        status_code = response.status_code

        # Запись в фоне — не блокируем ответ.
        try:
            asyncio.get_event_loop().run_in_executor(
                None,
                _log_to_db,
                user_id,
                method,
                path[:2000],
                status_code,
                duration_ms,
                ip,
                ua,
            )
        except Exception:  # noqa: BLE001
            pass
        return response
