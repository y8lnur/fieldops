from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse

from app.api import activity_admin, admin, ba_report, bonus_admin, bonus_grids, checkin, checkin_admin, checkin_attempts, checkin_geo, coverage, crm, data_api, devices_admin, etl_admin, export, health, home, ihs, ihs_editor, ir, kpi_achievement, mechta, partner_upload, productivity, prom_editor, promoter_coverage, promoter_mgmt, promoter_self, promoters, regions, shop_aliases, timesheets, ir_outlets, lms_core, lms_courses, lms_feed, lms_tasks, lms_docs, lms_gifts, lms_banners, kpi_me, access_admin, phone_compare, lms_quiz, promo_contest, showcase
from app.auth import router as auth_router
from app.auth.deps import require_admin
from app.core.config import settings
from app.db.models import User
from app.middleware.activity import ActivityLogMiddleware

app = FastAPI(title="FieldOps", version="0.1.0")


# Ответы API без своего Cache-Control — «не хранить». Cloudflare сам кэширует
# адреса с «файловым» окончанием (.xlsx, .pdf, .jpg…) на 4 ч и отдаёт копию
# ВСЕМ, без входа: 09.12.2026 так из кэша уходил отчёт /staff-time.xlsx.
# Явные заголовки (фото, файлы LMS — private) не трогаем.
class _ApiNoStore:
    """Чистый ASGI: только дописывает заголовок в начало ответа. Не через
    @app.middleware("http") — тот прогоняет каждый ответ (и фото) через свою
    очередь кусками, и картинки отметок грузились заметно дольше."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            return await self.app(scope, receive, send)

        async def _send(msg):
            if msg["type"] == "http.response.start":
                hdrs = list(msg.get("headers", []))
                if not any(k.lower() == b"cache-control" for k, _ in hdrs):
                    hdrs.append((b"cache-control", b"private, no-store"))
                    msg = {**msg, "headers": hdrs}
            await send(msg)

        await self.app(scope, receive, _send)


app.add_middleware(_ApiNoStore)

# Activity logging — добавляем ПЕРВЫМ, чтобы он оборачивал и CORS-ответы.
app.add_middleware(ActivityLogMiddleware)

# Сжатие ответов. Дашборды отдают крупный JSON (напр. /api/mechta/all-rows —
# 32 МБ), и до появления этого middleware он шёл до Cloudflare несжатым: по
# туннелю ~0.9 МБ/с это 37 секунд спиннера, хотя сам запрос считается секунду.
# gzip ужимает такой JSON примерно в 30 раз. minimum_size — мелочь не трогаем.
app.add_middleware(GZipMiddleware, minimum_size=1000)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(health.router)
app.include_router(auth_router.router)
app.include_router(regions.router)
app.include_router(ihs.router)
app.include_router(productivity.router)
app.include_router(admin.router)
app.include_router(promoters.router)
app.include_router(timesheets.router)
app.include_router(bonus_grids.router)
app.include_router(shop_aliases.router)
app.include_router(prom_editor.router)
app.include_router(etl_admin.router)
app.include_router(ihs_editor.router)
app.include_router(activity_admin.router)
app.include_router(devices_admin.router)
app.include_router(promoter_self.router)
app.include_router(promoter_mgmt.router)
app.include_router(bonus_admin.router)
app.include_router(coverage.router)
app.include_router(partner_upload.router)
app.include_router(mechta.router)
app.include_router(checkin.router)
app.include_router(checkin_geo.router)
app.include_router(checkin_admin.router)
app.include_router(checkin_attempts.router)
app.include_router(export.router)
app.include_router(home.router)
app.include_router(promoter_coverage.router)
app.include_router(kpi_achievement.router)
app.include_router(ba_report.router)
app.include_router(crm.router)
app.include_router(ir.router)
app.include_router(ir_outlets.router)
app.include_router(data_api.router)
app.include_router(lms_core.router)
app.include_router(lms_courses.router)
app.include_router(lms_feed.router)
app.include_router(lms_tasks.router)
app.include_router(lms_docs.router)
app.include_router(lms_gifts.router)
app.include_router(lms_banners.router)
app.include_router(kpi_me.router)
app.include_router(phone_compare.router)
app.include_router(lms_quiz.router)
app.include_router(promo_contest.router)
app.include_router(access_admin.router)
app.include_router(showcase.router)


# ── Rental ROI dashboard — admin-only static serving (HTML + store photos) ──
# Дашборд лежит на диске; отдаём его за require_admin (а НЕ из public/), чтобы
# открыть могли только админы. iframe на фронте смотрит на /api/rental-roi/...
# (same-origin через Next rewrites; кука access_token уходит на бэкенд).
_RENTAL_ROI_DIR = Path(settings.rental_roi_dir).resolve()
_RENTAL_ROI_HTML = settings.rental_roi_html


@app.get("/api/rental-roi/{file_path:path}")
def serve_rental_roi(
    file_path: str,
    _: User = Depends(require_admin),
) -> FileResponse:
    if file_path in ("", "index.html"):
        target = (_RENTAL_ROI_DIR / _RENTAL_ROI_HTML).resolve()
    else:
        target = (_RENTAL_ROI_DIR / file_path).resolve()
        if _RENTAL_ROI_DIR != target and _RENTAL_ROI_DIR not in target.parents:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Forbidden")
    if not target.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return FileResponse(target)


@app.get("/")
def root() -> dict[str, str]:
    return {"name": "FieldOps", "version": app.version}
