# FieldOps BI backend (FastAPI + uvicorn) + OCR/face-инференс (CPU).
# Тот же образ используется и для email-поллера (см. docker-compose: service poller).
FROM python:3.14-slim

# libgl1/libglib2.0-0 — для opencv (FaceDetectorYN); curl — healthcheck;
# postgresql-client — pg_dump для snapshot_db (перед ETL-аплаем) и backup_all.
RUN apt-get update && apt-get install -y --no-install-recommends \
        libgl1 libglib2.0-0 curl postgresql-client \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Зависимости отдельным слоем (кэш пересборки).
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Код + миграции + onnx-модели (face_detection_yunet и т.п.) + скрипты (поллер).
COPY app ./app
COPY alembic ./alembic
COPY alembic.ini .
COPY models ./models
COPY scripts ./scripts

# Файловые каталоги — тома (до переезда на R2); пути переопределяются env
# (см. deploy/docker-compose.yml). Дефолты в коде — Windows-пути бокса.
ENV CHECKIN_PHOTO_DIR=/data/photos
ENV CRM_FILE_DIR=/data/crm-files
ENV BACKUP_DIR=/backups
ENV PYTHONUNBUFFERED=1

EXPOSE 8000
# Миграции прогоняются на старте (идемпотентно), потом uvicorn.
CMD ["sh", "-c", "alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port 8000"]
