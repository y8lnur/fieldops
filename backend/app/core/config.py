from urllib.parse import unquote, urlsplit

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    database_url: str = "postgresql+psycopg://postgres:postgres@localhost:5432/fieldops"
    jwt_secret: str = "dev-only-change-me"
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 60 * 24 * 365  # без автовыхода; уволенных режет is_active
    # Подпись QR-кодов магазинов для витринных телефонов (app/api/showcase.py).
    # Пусто — берётся jwt_secret. Смена делает недействительными все старые QR
    # (уже привязанные телефоны продолжают работать по своим токенам).
    showcase_secret: str = ""
    # Тестовые витринные телефоны (id через запятую): новая версия приложения и
    # ролики приходят им сразу, без поэтапной раскатки и ночного окна.
    showcase_pilot_device_ids: str = ""
    cors_origins: str = "http://localhost:3000"
    # API-ключи партнёров для POST /api/partner/upload.
    # Формат: "slug1:key1,slug2:key2" — по одному ключу на партнёра.
    # (старый одиночный partner_api_key тоже поддерживается, см. partner_keys_map)
    partner_api_key: str = ""
    partner_api_keys: str = ""

    # API-ключи на ЧТЕНИЕ наших данных (GET /api/v1/data/*): PSI, IHS.
    # Формат: "label1:key1,label2:key2". Ключ видит все каналы и регионы,
    # поэтому выдаём поимённо и отзываем удалением строки.
    data_api_keys: str = ""

    # API партнёра Мечта (мы забираем данные у них)
    mechta_api_url: str = ""
    mechta_api_key: str = ""

    # --- Исходящая почта (SMTP) ---
    # По умолчанию — тот же Gmail, что и IMAP-поллер (app-password Gmail).
    # Если smtp_user/smtp_password пусты, берём imap_user/imap_password.
    smtp_host: str = "smtp.gmail.com"
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_from: str = ""  # адрес отправителя (пусто → smtp_user/imap_user)
    imap_user: str = ""
    imap_password: str = ""

    # Публичный адрес платформы — для ссылок в письмах (заявки CRM и т.п.).
    # На проде задать в .env: app_base_url=https://<домен>
    app_base_url: str = "http://localhost:3000"

    # --- Документы заявок мини-CRM (удостоверения, резюме, справки) ---
    # Отдельная папка от фото чекинов: другой жизненный цикл и доступ.
    crm_file_dir: str = "./data/crm-files"
    crm_max_file_mb: int = 15
    # Кому уходят согласованные отпуска / БС / переносы и закрытые больничные —
    # с данными согласования и самими заявлениями/справками (23.11.2026).
    crm_hr_emails: str = "hr@example.com"
    # не слать письма «нужно ваше согласование» (шаг «любой админ»), хотя админ (09.12.2026)
    crm_mail_exclude: str = ""

    # --- Файлы LMS (документы, материалы курсов, импорт EKVIO) ---
    # Ключ lms_file.storage_key — относительный путь от этой папки ('lms/ekvio/...').
    lms_file_dir: str = "./data/lms-files"
    # Лимит загрузки одного файла контента (видео уроков бывают крупными).
    lms_max_upload_mb: int = 500
    # Поэтапное открытие LMS. Пока False — контент ведут и видят только admin:
    # менеджерам с can_manage_content и промоутерам раздел закрыт.
    lms_open_to_managers: bool = False
    # Флаги графика (опоздание/ранний уход/выходной) по СТАНДАРТНОМУ графику 11–19, Ср.
    # false — только тем, у кого график заведён явно (promoter_schedule).
    schedule_flags_default: bool = False
    # Флаг «отметка в выходной». false — в активный период промоутеры выходят на
    # своих выходных, это не нарушение (опоздание/ранний уход проверяются как обычно).
    schedule_offday_flag: bool = True
    lms_open_to_promoters: bool = False
    # Показывать промоутеру оценку бонуса на /promoter/me (и /api/promoter/me/bonus).
    # С 14 окт 2026 выключено: у промоутера только отметки, обучение и продажи.
    promoter_bonus_visible: bool = False
    # Начало текущей «Сверки состава» промоутеров: подтверждения раньше этой
    # даты не считаются (новая сверка = сдвинуть дату в .env).
    roster_check_since: str = "2026-10-15"

    # --- Файловые каталоги вне репозитория ---
    # Дефолты — локальная папка ./data; в Docker задаются в .env
    # томами (см. deploy/docker-compose.yml). Ничего не переносить в код.
    # Бэкапы БД: snapshot_db() перед опасными операциями + daily backup_all.
    backup_dir: str = "./data/backups"
    # pg_dump: пусто → ищем в PATH, затем в стандартном месте установки Windows.
    pg_dump_path: str = ""
    # Мастер-файлы маппингов (device_map/shop_map/...) — читаются И пишутся из UI
    # «Девайсы & маппинги».
    mappings_dir: str = "./data/mappings"
    # Подмена имён магазинов при выгрузке из prom-editor (необязательный файл).
    shop_export_names_path: str = (
        "./data/mappings/shop_export_names.xlsx"
    )
    # Статика дашборда Rental ROI (отдаётся админам через /api/rental-roi/...).
    rental_roi_dir: str = "./data/rental-roi"
    rental_roi_html: str = "Nova_Dashboard_v9.html"

    # --- Ежедневная рассылка продаж Мечты региональным менеджерам ---
    # Кого считать RM: активные manager-юзеры с email по этому LIKE-шаблону.
    rm_report_email_like: str = "hinova.rm.%"
    # Необязательный жёсткий список получателей (email через запятую) —
    # переопределяет выборку по шаблону. Пусто → выборка по шаблону.
    rm_report_recipients: str = ""
    # Слать копию всех писем сюда (BCC), напр. админу. Пусто → без BCC.
    rm_report_bcc: str = ""

    @property
    def smtp_login(self) -> tuple[str, str]:
        return (
            self.smtp_user or self.imap_user,
            self.smtp_password or self.imap_password,
        )

    @property
    def smtp_sender(self) -> str:
        return self.smtp_from or self.smtp_user or self.imap_user

    # --- Чекины промоутеров ---
    # Куда складывать фото чекинов (локальный диск сейчас; позже — R2).
    checkin_photo_dir: str = "./data/photos"
    # Радиус геофенса по умолчанию (если у магазина не задан свой), метры.
    geofence_default_radius_m: int = 250
    # Точность гео хуже этого порога → флаг 'lowacc' (метры).
    geofence_lowacc_threshold_m: int = 120
    # Максимальный размер загружаемого фото (МБ).
    checkin_max_photo_mb: int = 10
    # Управленческая часть чекинов (админ-список, выездной чекин сотрудника) —
    # видна ТОЛЬКО этому аккаунту (не роли admin вообще). Промоутерские чекины
    # эта настройка не трогает. Список email через запятую.
    checkin_admin_emails: str = "admin@example.com"
    # Кому, кроме обычного правила должностей, видны отметки тренеров
    # (users.id через запятую).
    checkin_sees_trainers_user_ids: str = ""

    @property
    def checkin_sees_trainers_ids(self) -> set[int]:
        return {int(x) for x in self.checkin_sees_trainers_user_ids.split(",") if x.strip().isdigit()}

    # Кому видны отметки РМ (обычно — только админам).
    checkin_sees_rms_user_ids: str = ""

    @property
    def checkin_sees_rms_ids(self) -> set[int]:
        return {int(x) for x in self.checkin_sees_rms_user_ids.split(",") if x.strip().isdigit()}

    @property
    def checkin_admin_emails_set(self) -> set[str]:
        return {e.strip().lower() for e in self.checkin_admin_emails.split(",") if e.strip()}
    # Антифрод v2:
    # Рабочее окно (час начала/конца, локальное); отметка вне него → флаг 'offhours'.
    checkin_work_hour_start: int = 7  # с 19 окт 2026: окно 07:00–23:59
    checkin_work_hour_end: int = 24
    # Смена короче этого (часы) → флаг 'shortdur'.
    checkin_short_shift_hours: float = 3.0
    # Порог вероятности ML-модели для детекции «снято с экрана» (флаг 'screenphoto').
    # Модель в backend/models/screen_recapture.onnx; пока её нет — флаг не ставится.
    # Калибруется по реальным отметкам (см. ml/README.md).
    screenphoto_model_threshold: float = 0.5

    @property
    def partner_keys_map(self) -> dict[str, str]:
        """Маппинг api_key -> partner_slug. Собирает из partner_api_keys
        (slug:key,slug:key) и одиночного partner_api_key (slug='partner')."""
        out: dict[str, str] = {}
        for pair in self.partner_api_keys.split(","):
            pair = pair.strip()
            if not pair or ":" not in pair:
                continue
            slug, key = pair.split(":", 1)
            slug, key = slug.strip(), key.strip()
            if slug and key:
                out[key] = slug
        if self.partner_api_key:
            out.setdefault(self.partner_api_key, "partner")
        return out

    @property
    def data_api_keys_map(self) -> dict[str, str]:
        """Маппинг api_key -> label для GET /api/v1/data/*."""
        out: dict[str, str] = {}
        for pair in self.data_api_keys.split(","):
            pair = pair.strip()
            if not pair or ":" not in pair:
                continue
            label, key = pair.split(":", 1)
            label, key = label.strip(), key.strip()
            if label and key:
                out[key] = label
        return out

    @property
    def cors_origins_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def pg_conn(self) -> dict[str, str]:
        """Параметры подключения к Postgres, разобранные из database_url —
        для внешних утилит (pg_dump в snapshot_db/backup_all), которым нужны
        host/port/user/password/dbname по отдельности. Один источник правды:
        поменяли DATABASE_URL — бэкапы поехали туда же."""
        parts = urlsplit(self.database_url)
        return {
            "host": parts.hostname or "localhost",
            "port": str(parts.port or 5432),
            "user": unquote(parts.username or "postgres"),
            "password": unquote(parts.password or ""),
            "dbname": (parts.path or "/fieldops").lstrip("/") or "fieldops",
        }


settings = Settings()
