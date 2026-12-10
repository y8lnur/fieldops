from datetime import date, datetime, time

from sqlalchemy import (
    BigInteger,
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    SmallInteger,
    String,
    Text,
    Time,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, BYTEA, JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


# ---------------------------------------------------------------------------
# AUTH
# ---------------------------------------------------------------------------


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    # email и phone — оба nullable, но в БД CHECK что хоть один из них есть.
    # Менеджеры/админы — обычно email. Промоутеры — обычно phone.
    email: Mapped[str | None] = mapped_column(String(255), unique=True)
    phone: Mapped[str | None] = mapped_column(String(32), unique=True)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    full_name: Mapped[str | None] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(20), nullable=False)  # 'admin' | 'manager' | 'promoter'
    is_active: Mapped[bool] = mapped_column(default=True, nullable=False)
    # Право заполнять статусы промоутеров через /app/prom-editor.
    # Для admin игнорируется (admin может всегда).
    can_edit_promoter_status: Mapped[bool] = mapped_column(
        default=False, nullable=False
    )
    # Право редактировать IHS вручную через /app/ihs-editor.
    can_edit_ihs: Mapped[bool] = mapped_column(default=False, nullable=False)
    # Право управлять промоутерами (создание / перевод магазина / смена канала)
    # через /app/promoter-mgmt. Для manager-юзера — в пределах его скоупа.
    can_manage_promoters: Mapped[bool] = mapped_column(default=False, nullable=False)
    # Право заполнять еженедельный отчёт BA (/app/ba-report). Свой отчёт;
    # admin видит и правит отчёты всех.
    can_fill_ba_report: Mapped[bool] = mapped_column(default=False, nullable=False)
    # Право работать с базой независимой розницы (/app/ir-outlets): смотреть
    # универс и заполнять чек-листы визитов. Для admin игнорируется.
    can_edit_ir_outlets: Mapped[bool] = mapped_column(default=False, nullable=False)
    # Право смотреть /app/kpi-achievement (выполнение KPI + сток/WOS). Для manager —
    # в пределах его скоупа каналов/регионов/городов; admin видит всегда.
    can_view_kpi_achievement: Mapped[bool] = mapped_column(
        default=False, server_default="false", nullable=False
    )
    # Право вести контент LMS (курсы, лента, задания, документы, подарки) —
    # замена EKVIO. Для manager — в пределах его скоупа каналов/регионов/городов.
    can_manage_content: Mapped[bool] = mapped_column(default=False, nullable=False)
    # Право вести раздел «POSM» (листовки, гайды выставленности) — отдельно от документов.
    can_manage_posm: Mapped[bool] = mapped_column(default=False, server_default="false", nullable=False)
    # Ведёт раздел «Документы» (без курсов, ленты и прочей Академии).
    can_manage_docs: Mapped[bool] = mapped_column(default=False, server_default="false", nullable=False)
    # Ограниченный доступ: открыты только проверка отметок (если есть право) и
    # документы (если ведёт их); BI и всё остальное закрыто на сервере (auth/deps).
    limited_access: Mapped[bool] = mapped_column(default=False, server_default="false", nullable=False)
    # Аватар (lms_file) — меню, комментарии, поздравление с ДР в ленте
    avatar_file_id: Mapped[int | None] = mapped_column(ForeignKey("lms_file.id", ondelete="SET NULL"))
    # Дата приёма сотрудника (РМ/БА/тренер) — годовщина в ленте (services/anniversaries.py).
    # У промоутеров — dim_promoters.hired_at.
    hired_at: Mapped[date | None] = mapped_column(Date)
    # Право проверять (модерировать) чекины промоутеров своего скоупа: «Фрод / Ок».
    can_review_checkins: Mapped[bool] = mapped_column(default=False, nullable=False)
    # Должность менеджера: 'RM' | 'BA' | 'TRAINER' | 'KAM' | None (= как RM).
    # Определяет, чьи отметки видны (см. auth/deps.py, checkin_admin.py).
    position: Mapped[str | None] = mapped_column(String(10))
    # Регионы для отметок, если отличаются от скоупа аналитики (через запятую).
    checkin_regions: Mapped[str | None] = mapped_column(Text)
    # Город(а), за которые BA отвечает в отчёте — список через запятую. НЕ то
    # же, что RLS-скоуп (user_cities): тренер/РМ видит всю территорию, а
    # BA-отчёт ведёт по своим городам. Пусто = берём города из скоупа.
    ba_city: Mapped[str | None] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    channels: Mapped[list["UserChannel"]] = relationship(
        cascade="all, delete-orphan", back_populates="user"
    )
    regions: Mapped[list["UserRegion"]] = relationship(
        cascade="all, delete-orphan", back_populates="user"
    )
    cities: Mapped[list["UserCity"]] = relationship(
        cascade="all, delete-orphan", back_populates="user"
    )


class UserChannel(Base):
    __tablename__ = "user_channels"

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    channel: Mapped[str] = mapped_column(String(10), primary_key=True)

    user: Mapped["User"] = relationship(back_populates="channels")


class UserRegion(Base):
    __tablename__ = "user_regions"

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    region: Mapped[str] = mapped_column(String(50), primary_key=True)

    user: Mapped["User"] = relationship(back_populates="regions")


class UserCity(Base):
    """RLS по городам. Пустой список = нет ограничения (все города в регионах)."""

    __tablename__ = "user_cities"

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    city: Mapped[str] = mapped_column(String(100), primary_key=True)

    user: Mapped["User"] = relationship(back_populates="cities")


# ---------------------------------------------------------------------------
# DIMENSIONS
# ---------------------------------------------------------------------------


class DimShop(Base):
    __tablename__ = "dim_shops"
    __table_args__ = (
        UniqueConstraint("name", "channel", name="uq_dim_shops_name_channel"),
        Index("ix_dim_shops_channel_region", "channel", "region"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    # Имя для экранов (SU: «22J13 · SU Атырау, …»). name не трогаем — это ключ
    # сопоставления продаж/стока из файлов партнёров.
    display_name: Mapped[str | None] = mapped_column(Text)
    channel: Mapped[str] = mapped_column(String(10), nullable=False)
    region: Mapped[str | None] = mapped_column(String(50))
    city: Mapped[str | None] = mapped_column(String(100))
    type: Mapped[str | None] = mapped_column(String(50))
    store_grade: Mapped[str | None] = mapped_column(String(20))  # A/B/B+/C/D/S из stores_classes
    # Геолокация магазина — для геофенсинга чекинов. Заполняется постепенно;
    # пока координат нет, чекин проходит без проверки дистанции (мягкий режим).
    latitude: Mapped[float | None] = mapped_column(Numeric(9, 6))
    longitude: Mapped[float | None] = mapped_column(Numeric(9, 6))
    geofence_radius_m: Mapped[int | None] = mapped_column(Integer)  # NULL → дефолт из конфига
    # «Показывать в отметках» (/app/admin/shops): точка видна в поиске отметок
    # сотрудников, даже если по типу/названию это онлайн, ПВЗ или склад.
    checkin_visible: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    # «Удалить» на /app/admin/shops, когда у магазина есть история (продажи, отметки…):
    # строку не стираем, а убираем из отметок, назначения и списка магазинов.
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    staff_history: Mapped[list["ShopStaffHistory"]] = relationship(
        cascade="all, delete-orphan", back_populates="shop"
    )


class ShopStaffHistory(Base):
    """SCD Type 2 для Promoter/RM/CM. valid_to IS NULL = текущее назначение."""

    __tablename__ = "shop_staff_history"
    __table_args__ = (
        Index("ix_shop_staff_history_lookup", "shop_id", "role", "valid_from"),
        Index("ix_shop_staff_history_current", "shop_id", "role", postgresql_where="valid_to IS NULL"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    shop_id: Mapped[int] = mapped_column(
        ForeignKey("dim_shops.id", ondelete="CASCADE"), nullable=False
    )
    role: Mapped[str] = mapped_column(String(20), nullable=False)  # 'promoter'|'rm'|'cm'
    person: Mapped[str] = mapped_column(String(255), nullable=False)
    valid_from: Mapped[date] = mapped_column(Date, nullable=False)
    valid_to: Mapped[date | None] = mapped_column(Date)

    shop: Mapped["DimShop"] = relationship(back_populates="staff_history")


class ShopAlias(Base):
    """Замены имени магазина: alias (как приходит из CSV) → canonical
    (как есть в shop_map.xlsx). channel=NULL значит «применять ко всем каналам»."""

    __tablename__ = "shop_aliases"
    __table_args__ = (
        UniqueConstraint("channel", "alias", name="uq_shop_aliases_channel_alias"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    channel: Mapped[str | None] = mapped_column(String(10))
    alias: Mapped[str] = mapped_column(Text, nullable=False)
    canonical: Mapped[str] = mapped_column(Text, nullable=False)
    comment: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class CheckinAttempt(Base):
    """Попытка отметки с телефона (успешная, сорвавшаяся или брошенная).
    stage — шаг, на котором закончилась: start | challenge | camera | geo | upload | done."""

    __tablename__ = "checkin_attempt"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    client_id: Mapped[str] = mapped_column(String(40), nullable=False, unique=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    promoter_id: Mapped[int | None] = mapped_column(ForeignKey("dim_promoters.id", ondelete="SET NULL"))
    shop_id: Mapped[int | None] = mapped_column(ForeignKey("dim_shops.id", ondelete="SET NULL"))
    action: Mapped[str] = mapped_column(String(10), nullable=False)
    result: Mapped[str] = mapped_column(String(10), nullable=False)
    stage: Mapped[str] = mapped_column(String(20), nullable=False)
    error: Mapped[str | None] = mapped_column(Text)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    duration_ms: Mapped[int | None] = mapped_column(Integer)
    net_online: Mapped[bool | None] = mapped_column(Boolean)
    net_type: Mapped[str | None] = mapped_column(String(12))
    net_kind: Mapped[str | None] = mapped_column(String(12))
    net_drops: Mapped[int | None] = mapped_column(Integer)
    retries: Mapped[int | None] = mapped_column(Integer)
    geo_ms: Mapped[int | None] = mapped_column(Integer)
    geo_accuracy: Mapped[int | None] = mapped_column(Integer)
    device: Mapped[str | None] = mapped_column(String(120))
    ua: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class ShopIgnore(Base):
    """«Магазины» из фактов, которые не магазины («Артикул», «(пусто)») —
    скрываются из списка «Новые магазины» на /app/admin/devices."""

    __tablename__ = "shop_ignore"

    channel: Mapped[str] = mapped_column(String(10), primary_key=True)
    name: Mapped[str] = mapped_column(Text, primary_key=True)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class ShopMergeLog(Base):
    """«Это тот же магазин»: alias → canonical. moved = {таблица: [id строк]},
    переименованных в canonical; dim_row — удалённая строка dim_shops (для отката)."""

    __tablename__ = "shop_merge_log"

    id: Mapped[int] = mapped_column(primary_key=True)
    channel: Mapped[str] = mapped_column(String(10), nullable=False)
    alias: Mapped[str] = mapped_column(Text, nullable=False)
    canonical: Mapped[str] = mapped_column(Text, nullable=False)
    moved: Mapped[dict] = mapped_column(JSONB, nullable=False)
    dim_row: Mapped[dict | None] = mapped_column(JSONB)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class DimDevice(Base):
    __tablename__ = "dim_devices"
    __table_args__ = (
        UniqueConstraint("model", "color", name="uq_dim_devices_model_color"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    model: Mapped[str] = mapped_column(Text, nullable=False)
    color: Mapped[str] = mapped_column(String(100), nullable=False, default="-")
    short: Mapped[str | None] = mapped_column(String(50), index=True)
    product: Mapped[str | None] = mapped_column(String(50))
    series: Mapped[str | None] = mapped_column(String(50))
    price_band: Mapped[str | None] = mapped_column(String(50))


class DeviceIgnore(Base):
    """device_name из фактов, которые не девайсы («Общий итог», «ПОДАРКИ ,»,
    чужой телевизор) — скрываются из списка «Новые девайсы» на /app/admin/devices."""

    __tablename__ = "device_ignore"

    device_name: Mapped[str] = mapped_column(Text, primary_key=True)
    created_by: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class DimDate(Base):
    __tablename__ = "dim_dates"

    week_key: Mapped[int] = mapped_column(Integer, primary_key=True)  # YYYYWW
    year: Mapped[int] = mapped_column(nullable=False)
    week_number: Mapped[int] = mapped_column(nullable=False)
    month_number: Mapped[int] = mapped_column(nullable=False)
    month: Mapped[str] = mapped_column(String(20), nullable=False)
    week_start: Mapped[date] = mapped_column(Date, nullable=False)
    week_end: Mapped[date] = mapped_column(Date, nullable=False)


# ---------------------------------------------------------------------------
# FACTS
# ---------------------------------------------------------------------------


class FactSalesOut(Base):
    __tablename__ = "fact_sales_out"
    __table_args__ = (
        Index("ix_fact_sales_filter", "channel", "week_key"),
        Index("ix_fact_sales_shop", "shop_name", "channel"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    week_key: Mapped[int] = mapped_column(
        ForeignKey("dim_dates.week_key"), nullable=False
    )
    device_name: Mapped[str] = mapped_column(Text, nullable=False)
    shop_name: Mapped[str] = mapped_column(Text, nullable=False)
    channel: Mapped[str] = mapped_column(String(10), nullable=False)
    qty: Mapped[float | None] = mapped_column(Numeric(14, 2))
    loaded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class FactStock(Base):
    __tablename__ = "fact_stock"
    __table_args__ = (
        Index("ix_fact_stock_filter", "channel", "week_key"),
        Index("ix_fact_stock_shop", "shop_name", "channel"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    week_key: Mapped[int] = mapped_column(
        ForeignKey("dim_dates.week_key"), nullable=False
    )
    device_name: Mapped[str] = mapped_column(Text, nullable=False)
    shop_name: Mapped[str] = mapped_column(Text, nullable=False)
    channel: Mapped[str] = mapped_column(String(10), nullable=False)
    qty: Mapped[float | None] = mapped_column(Numeric(14, 2))
    loaded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class FactIHS(Base):
    __tablename__ = "fact_ihs"
    __table_args__ = (
        UniqueConstraint(
            "shop_name", "channel", "week_key",
            name="uq_fact_ihs_shop_channel_week",
        ),
        Index("ix_fact_ihs_filter", "channel", "week_key"),
        Index("ix_fact_ihs_shop", "shop_name", "channel"),
        Index("ix_fact_ihs_channel_manual", "channel", "set_by_user_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    week_key: Mapped[int] = mapped_column(
        ForeignKey("dim_dates.week_key"), nullable=False
    )
    shop_name: Mapped[str] = mapped_column(Text, nullable=False)
    channel: Mapped[str] = mapped_column(String(10), nullable=False)
    share_pct: Mapped[float | None] = mapped_column(Numeric(8, 5))  # 0..1
    # Заметка от ручного ввода (опционально).
    comment: Mapped[str | None] = mapped_column(Text)
    # NULL = строка от ETL-импорта. NOT NULL = ручная правка (UI для SU/EV).
    set_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    set_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    loaded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class EtlUpload(Base):
    """Архив CSV-файлов, загруженных через /app/admin/etl-uploads.
    raw_csv_gz — gzipped CSV; разжимается при apply/download/reapply.
    Файлы НИКОГДА не удаляются автоматически (требование заказчика).
    """

    __tablename__ = "etl_uploads"
    __table_args__ = (
        Index(
            "ix_etl_uploads_channel_type",
            "channel", "file_type", "uploaded_at",
        ),
        Index("ix_etl_uploads_uploaded_at", "uploaded_at"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    # 'SO' | 'Stock' | 'IHS'
    file_type: Mapped[str] = mapped_column(String(16), nullable=False)
    original_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    # Сжатый gzip CSV. Восстанавливается при apply/download/reapply.
    raw_csv_gz: Mapped[bytes] = mapped_column(BYTEA, nullable=False)
    raw_size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    compressed_size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    uploaded_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    uploaded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    # Preview / валидация (заполняются на upload).
    rows_total: Mapped[int | None] = mapped_column(Integer)
    rows_kept: Mapped[int | None] = mapped_column(Integer)
    rows_garbage: Mapped[int | None] = mapped_column(Integer)
    rows_aliased: Mapped[int | None] = mapped_column(Integer)
    week_min: Mapped[int | None] = mapped_column(Integer)
    week_max: Mapped[int | None] = mapped_column(Integer)
    missing_devices_count: Mapped[int | None] = mapped_column(Integer)
    missing_shops_count: Mapped[int | None] = mapped_column(Integer)
    # Полный отчёт валидации (sample missing items, channel mismatch, и т.д.)
    validation_json: Mapped[dict | None] = mapped_column(JSONB)

    # Apply state.
    applied: Mapped[bool] = mapped_column(default=False, nullable=False)
    applied_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    applied_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    apply_log: Mapped[str | None] = mapped_column(Text)
    notes: Mapped[str | None] = mapped_column(Text)

    uploaded_by: Mapped["User | None"] = relationship(
        "User", foreign_keys=[uploaded_by_user_id], lazy="joined"
    )
    applied_by: Mapped["User | None"] = relationship(
        "User", foreign_keys=[applied_by_user_id], lazy="joined"
    )


class FactPromoter(Base):
    """Количество промоутеров в магазине за неделю. Источник: prom.xlsx.
    promoter_count: 0/1/2/3 (текстовые «Вакансия/Sick leave/Closed» → 0)."""

    __tablename__ = "fact_promoters"
    __table_args__ = (
        UniqueConstraint(
            "shop_name", "channel", "week_key",
            name="uq_fact_promoters_shop_channel_week",
        ),
        Index("ix_fact_promoters_filter", "channel", "week_key"),
        Index("ix_fact_promoters_shop", "shop_name", "channel"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    week_key: Mapped[int] = mapped_column(
        ForeignKey("dim_dates.week_key"), nullable=False
    )
    shop_name: Mapped[str] = mapped_column(Text, nullable=False)
    channel: Mapped[str] = mapped_column(String(10), nullable=False)
    promoter_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # active / vacancy / sick_leave / vacation / closed / unknown
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="unknown")
    # Заметка RM/CM из prom-editor (опционально).
    comment: Mapped[str | None] = mapped_column(Text)
    # NULL = строка от xlsx-импорта. NOT NULL = ручная правка от RM/CM.
    set_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    set_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # True — перенесено с прошлой недели автоматически (не ручная правка).
    carried: Mapped[bool] = mapped_column(Boolean, server_default="false", nullable=False)
    # True — посчитано автоматически из отметок/заявок промоутеров магазина.
    auto: Mapped[bool] = mapped_column(Boolean, server_default="false", nullable=False)
    loaded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class FactPromoterStatus(Base):
    """Недельный статус КОНКРЕТНОГО промоутера (РМ ставит в prom-editor).

    Дополняет shop-level fact_promoters: тот остаётся для Productivity/IHS/
    Coverage, а этот — per-promoter, для бонусного worked_week. Статусы те же
    (active/vacancy/sick_leave/vacation/closed/unknown). Ключ (promoter, week)."""

    __tablename__ = "fact_promoter_status"
    __table_args__ = (
        UniqueConstraint(
            "promoter_id", "week_key",
            name="uq_fact_promoter_status_promoter_week",
        ),
        Index("ix_fact_promoter_status_week", "week_key"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    promoter_id: Mapped[int] = mapped_column(
        ForeignKey("dim_promoters.id", ondelete="CASCADE"), nullable=False
    )
    week_key: Mapped[int] = mapped_column(
        ForeignKey("dim_dates.week_key"), nullable=False
    )
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="unknown")
    comment: Mapped[str | None] = mapped_column(Text)
    set_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    set_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    # True — поставлено автоматически (отметки ≥4 дн. → active, заявка → больничный/
    # отпуск, иначе absent). Ручная правка РМ сбрасывает в False, авто её не трогает.
    auto: Mapped[bool] = mapped_column(Boolean, server_default="false", nullable=False)


class FactJmktSale(Base):
    """Продажи JMKT-промоутера в магазине за неделю (ручной ввод по скринам).

    Нужно для магазинов, где сидят и SMKT, и JMKT (сейчас 1 — Алматы Мега):
    из общих продаж магазина вычитаем продажи JMKT, и от остатка считаем бонус
    SMKT (см. me_bonus). Ключ (shop_name, channel, week_key, device_short)."""

    __tablename__ = "fact_jmkt_sales"
    __table_args__ = (
        UniqueConstraint(
            "shop_name", "channel", "week_key", "device_short",
            name="uq_fact_jmkt_sales_shop_week_short",
        ),
        Index("ix_fact_jmkt_sales_shop", "shop_name", "channel", "week_key"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    shop_name: Mapped[str] = mapped_column(Text, nullable=False)
    channel: Mapped[str] = mapped_column(String(10), nullable=False)
    week_key: Mapped[int] = mapped_column(Integer, nullable=False)
    device_short: Mapped[str] = mapped_column(String(50), nullable=False)
    units: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    note: Mapped[str | None] = mapped_column(Text)
    set_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    set_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class FactCompetitorPromoter(Base):
    """Количество промоутеров КОНКУРЕНТА в нашем магазине за неделю.
    Заполняется RM/CM в prom-editor. competitor — бренд (SS/Vivo/Oppo/...).
    Одна строка на (shop, channel, week, competitor)."""

    __tablename__ = "fact_competitor_promoters"
    __table_args__ = (
        UniqueConstraint(
            "shop_name", "channel", "week_key", "competitor",
            name="uq_competitor_promoters_shop_channel_week_comp",
        ),
        Index("ix_competitor_promoters_filter", "channel", "week_key"),
        Index("ix_competitor_promoters_shop", "shop_name", "channel"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    week_key: Mapped[int] = mapped_column(
        ForeignKey("dim_dates.week_key"), nullable=False
    )
    shop_name: Mapped[str] = mapped_column(Text, nullable=False)
    channel: Mapped[str] = mapped_column(String(10), nullable=False)
    competitor: Mapped[str] = mapped_column(String(30), nullable=False)
    promoter_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    set_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    set_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # True — перенесено с прошлой недели автоматически (не ручная правка).
    carried: Mapped[bool] = mapped_column(Boolean, server_default="false", nullable=False)
    loaded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class DimPromoter(Base):
    """Реестр промоутеров (источник — LMS экспорт).
    Только активные (Статус='Активный'). Уволенные хранятся с fired_at + is_active=False."""

    __tablename__ = "dim_promoters"
    __table_args__ = (
        Index("ix_dim_promoters_channel_type", "channel", "promoter_type"),
        Index("ix_dim_promoters_email", "email"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    lms_id: Mapped[int] = mapped_column(Integer, unique=True, nullable=False)
    full_name: Mapped[str] = mapped_column(String(255), nullable=False)
    email: Mapped[str | None] = mapped_column(String(255))
    phone: Mapped[str | None] = mapped_column(String(20))
    # Канал: MM / SU / TD / EV
    channel: Mapped[str] = mapped_column(String(10), nullable=False)
    # Тип: SMKT (наш промик) / JMKT (числится у канала, бонус не получает)
    promoter_type: Mapped[str] = mapped_column(String(10), nullable=False)
    # Из LMS (для справки — основной источник города/региона = текущий shop)
    lms_region: Mapped[str | None] = mapped_column(String(50))
    lms_city: Mapped[str | None] = mapped_column(String(100))
    hired_at: Mapped[date | None] = mapped_column(Date)
    fired_at: Mapped[date | None] = mapped_column(Date)
    is_active: Mapped[bool] = mapped_column(default=True, nullable=False)
    # День недели планового выходного: 0=Пн, 1=Вт, ..., 6=Вс
    weekly_dayoff: Mapped[int | None] = mapped_column(Integer)
    # Дата рождения — автопоздравление в ленте (app/services/birthdays.py)
    birth_date: Mapped[date | None] = mapped_column(Date)
    # Линк на учётку для логина в платформу (если выдана). UNIQUE — у одного
    # промоутера максимум одна учётка. nullable — учётка может быть не выдана.
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), unique=True
    )
    # Эталон лица (SFace 128-float JSON) для face match на чекине.
    # Auto-enroll: первое живое селфи. Сброс — админом (перезапишется следующим).
    # «Сверка состава» (с 15 окт 2026): менеджер подтвердил, что промоутер реально
    # работает. Сверка считается пройденной, если дата >= settings.roster_check_since.
    roster_confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    roster_confirmed_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    face_ref_embedding: Mapped[str | None] = mapped_column(Text)
    face_ref_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=False))
    face_ref_checkin_id: Mapped[int | None] = mapped_column(BigInteger)
    # Исключение (решение руководства): отметка без числа-челленджа в кадре.
    # Лицо, гео и сверка с эталоном остаются.
    no_challenge: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    # Исключение: не работает фронтальная камера — отметка с задней (лицо и сверка остаются).
    rear_camera: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    assignments: Mapped[list["PromoterAssignment"]] = relationship(
        cascade="all, delete-orphan", back_populates="promoter"
    )


class PromoterAssignment(Base):
    """SCD Type 2 — историчность назначения промоутера на магазин.
    valid_to IS NULL = текущее назначение. При переводе закрываем (valid_to=сегодня)
    и открываем новую запись."""

    __tablename__ = "promoter_assignments"
    __table_args__ = (
        Index("ix_promoter_assignments_current", "promoter_id",
              postgresql_where="valid_to IS NULL"),
        Index("ix_promoter_assignments_shop", "shop_id"),
        Index("ix_promoter_assignments_unmatched", "needs_manual_match",
              postgresql_where="needs_manual_match IS TRUE"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    promoter_id: Mapped[int] = mapped_column(
        ForeignKey("dim_promoters.id", ondelete="CASCADE"), nullable=False
    )
    shop_id: Mapped[int | None] = mapped_column(
        ForeignKey("dim_shops.id", ondelete="SET NULL")
    )
    # Сырой ярлык магазина из чекинов (когда shop_id=NULL для ручного резолва)
    raw_shop_label: Mapped[str | None] = mapped_column(Text)
    valid_from: Mapped[date] = mapped_column(Date, nullable=False)
    valid_to: Mapped[date | None] = mapped_column(Date)
    needs_manual_match: Mapped[bool] = mapped_column(default=False, nullable=False)
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    promoter: Mapped["DimPromoter"] = relationship(back_populates="assignments")


class FactCheckin(Base):
    """Чекины промоутеров (источник: LMS экспорт `all_regions_sessions.xlsx`).
    Один ряд = одна сессия (checkin+checkout пара)."""

    __tablename__ = "fact_checkins"
    __table_args__ = (
        Index("ix_fact_checkins_promoter_date", "promoter_id", "checkin_date"),
        Index("ix_fact_checkins_shop", "shop_id"),
        # Быстрый поиск открытой сессии промоутера (checkout ещё не сделан).
        Index("ix_fact_checkins_open", "promoter_id",
              postgresql_where="checkout_at IS NULL"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # NULL — «выездной» чекин сотрудника (manager/admin, source='staff'),
    # автор в created_by_user_id. Табель/бонус джойнятся по promoter_id и
    # такие записи не видят.
    promoter_id: Mapped[int | None] = mapped_column(
        ForeignKey("dim_promoters.id", ondelete="CASCADE"), nullable=True
    )
    shop_id: Mapped[int | None] = mapped_column(
        ForeignKey("dim_shops.id", ondelete="SET NULL")
    )
    raw_shop_label: Mapped[str | None] = mapped_column(Text)
    checkin_date: Mapped[date] = mapped_column(Date, nullable=False)
    checkin_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=False))
    checkout_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=False))
    duration_hours: Mapped[float | None] = mapped_column(Numeric(8, 3))
    fraud_score: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    fraud_flags: Mapped[str | None] = mapped_column(String(120))
    # Модерация чекина админом: 'pending' (не проверен) / 'fraud' / 'ok'.
    review_status: Mapped[str] = mapped_column(
        String(12), server_default="pending", nullable=False
    )
    reviewed_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=False))
    review_note: Mapped[str | None] = mapped_column(Text)
    # Число-челлендж (liveness): загаданное число + прошла ли OCR-проверка в кадре.
    checkin_challenge_code: Mapped[str | None] = mapped_column(String(8))
    checkin_challenge_ok: Mapped[bool | None] = mapped_column(Boolean)
    checkout_challenge_code: Mapped[str | None] = mapped_column(String(8))
    checkout_challenge_ok: Mapped[bool | None] = mapped_column(Boolean)
    # Косинус сверки лица с эталоном на чекине (NULL — не сверяли/нет эталона).
    face_match_cos: Mapped[float | None] = mapped_column(Numeric(4, 3))
    # Источник записи: 'import' — выгрузка из EKVIO (seed_checkins), 'app' —
    # живой чекин через PWA. Старые строки = 'import' (server_default).
    source: Mapped[str] = mapped_column(
        String(10), server_default="import", nullable=False
    )
    # Геолокация чекина/чекаута (с устройства промоутера). accuracy — точность в
    # метрах из Geolocation API. distance_m — расстояние до магазина на чекине.
    checkin_lat: Mapped[float | None] = mapped_column(Numeric(9, 6))
    checkin_lon: Mapped[float | None] = mapped_column(Numeric(9, 6))
    checkin_accuracy_m: Mapped[float | None] = mapped_column(Numeric(8, 2))
    checkout_lat: Mapped[float | None] = mapped_column(Numeric(9, 6))
    checkout_lon: Mapped[float | None] = mapped_column(Numeric(9, 6))
    checkout_accuracy_m: Mapped[float | None] = mapped_column(Numeric(8, 2))
    # Сколько секунд назад телефон получил присланное место (Date.now − position.timestamp):
    # без GPS в помещении браузер может отдать позицию с дороги → ложное «далеко».
    checkin_geo_age_s: Mapped[int | None] = mapped_column(Integer)
    checkout_geo_age_s: Mapped[int | None] = mapped_column(Integer)
    distance_m: Mapped[float | None] = mapped_column(Numeric(9, 1))  # дистанция до магазина на чекине
    checkout_distance_m: Mapped[float | None] = mapped_column(Numeric(9, 1))  # на чекауте
    # Пути к фото (ключи в хранилище — локальный диск сейчас, R2 потом).
    checkin_photo_path: Mapped[str | None] = mapped_column(Text)
    checkout_photo_path: Mapped[str | None] = mapped_column(Text)
    # Кто создал запись (учётка промоутера) + краткий user-agent устройства.
    created_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    device_info: Mapped[str | None] = mapped_column(String(255))
    loaded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class PromoterSchedule(Base):
    """Рабочий график промоутера с даты valid_from (действует до следующей записи).
    Нет записей — стандарт: 11:00–19:00, выходной среда (services/schedule.py).
    days_off — дни недели 0=Пн … 6=Вс. Разовые изменения дня — в timesheet_overrides."""
    __tablename__ = "promoter_schedule"
    __table_args__ = (UniqueConstraint("promoter_id", "valid_from", name="uq_promoter_schedule_from"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    promoter_id: Mapped[int] = mapped_column(ForeignKey("dim_promoters.id", ondelete="CASCADE"), nullable=False)
    valid_from: Mapped[date] = mapped_column(Date, nullable=False)
    start_time: Mapped[time] = mapped_column(Time, nullable=False)
    end_time: Mapped[time] = mapped_column(Time, nullable=False)
    days_off: Mapped[list[int]] = mapped_column(ARRAY(SmallInteger), nullable=False)
    # Часы по дням недели {"0": ["11:00", "19:00"], …}; дня нет — start_time/end_time.
    day_hours: Mapped[dict | None] = mapped_column(JSONB)
    note: Mapped[str | None] = mapped_column(Text)
    request_id: Mapped[int | None] = mapped_column(ForeignKey("crm_request.id", ondelete="SET NULL"))
    created_by_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class TimesheetOverride(Base):
    """Ручной статус (RM проставляет): больничный/отпуск/выходной и т.п.
    Один (promoter, date) = одна запись. PK = composite."""

    __tablename__ = "timesheet_overrides"
    __table_args__ = (
        Index("ix_timesheet_overrides_date", "date"),
    )

    promoter_id: Mapped[int] = mapped_column(
        ForeignKey("dim_promoters.id", ondelete="CASCADE"), primary_key=True
    )
    date: Mapped[date] = mapped_column(Date, primary_key=True)
    # work / dayoff / sick / vacation / unpaid_leave / maternity / fired
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    # Другие часы смены в этот день (status=work, заявка «Смена графика»); пусто — по графику
    start_time: Mapped[time | None] = mapped_column(Time)
    end_time: Mapped[time | None] = mapped_column(Time)
    note: Mapped[str | None] = mapped_column(Text)
    created_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class BonusGrid(Base):
    """Сетка бонусов на месяц. Версионируется per (year_month).
    После approve копируется в `bonus_calculations.grid_snapshot` — расчёты замораживаются."""

    __tablename__ = "bonus_grids"
    __table_args__ = (
        UniqueConstraint("year_month", name="uq_bonus_grids_year_month"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # 'YYYY-MM' (2026-04)
    year_month: Mapped[str] = mapped_column(String(7), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    rates: Mapped[list["BonusGridRate"]] = relationship(
        cascade="all, delete-orphan", back_populates="grid"
    )
    focus_models: Mapped[list["BonusGridFocusModel"]] = relationship(
        cascade="all, delete-orphan", back_populates="grid"
    )
    multipliers: Mapped[list["BonusGridMultiplier"]] = relationship(
        cascade="all, delete-orphan", back_populates="grid"
    )


class BonusGridRate(Base):
    """Ставка бонуса за единицу проданного устройства.

    store_grade — грейд магазина (S/A/B/C/D) для grade-aware SMKT-сеток
    (ставка зависит от грейда). NULL = ставка «для всех грейдов» — так
    хранятся legacy-сетки без грейда (напр. 2026-04).
    Уникальность по (grid_id, device_short, COALESCE(store_grade, '')) —
    функциональный индекс, чтобы NULL не плодил дубли.
    """

    __tablename__ = "bonus_grid_rates"
    __table_args__ = (
        Index(
            "uq_bonus_grid_rates_grid_short_grade",
            "grid_id",
            "device_short",
            text("COALESCE(store_grade, '')"),
            unique=True,
        ),
        Index("ix_bonus_grid_rates_short", "device_short"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    grid_id: Mapped[int] = mapped_column(
        ForeignKey("bonus_grids.id", ondelete="CASCADE"), nullable=False
    )
    device_short: Mapped[str] = mapped_column(String(50), nullable=False)
    # Грейд магазина S/A/B/C/D (из dim_shops.store_grade). NULL = все грейды.
    store_grade: Mapped[str | None] = mapped_column(String(20))
    # Категория из dim_devices.product (TC/PC/Pad/TWS/...)
    category: Mapped[str | None] = mapped_column(String(50))
    rate_kzt: Mapped[float] = mapped_column(Numeric(12, 2), nullable=False)
    # Грейд-% от цены (бонус = промо_цена × pct). NULL для legacy-строк.
    pct: Mapped[float | None] = mapped_column(Numeric(6, 5))

    grid: Mapped["BonusGrid"] = relationship(back_populates="rates")


class BonusGridFocusModel(Base):
    """Какие модели считаются «фокусными» в этом месяце (для Focus target/AR)."""

    __tablename__ = "bonus_grid_focus_models"
    __table_args__ = (
        UniqueConstraint("grid_id", "device_short", name="uq_bonus_grid_focus_grid_short"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    grid_id: Mapped[int] = mapped_column(
        ForeignKey("bonus_grids.id", ondelete="CASCADE"), nullable=False
    )
    device_short: Mapped[str] = mapped_column(String(50), nullable=False)

    grid: Mapped["BonusGrid"] = relationship(back_populates="focus_models")


class BonusGridMultiplier(Base):
    """Тиры множителей: focus (фокус) и productivity (продуктивность).
    Пример focus: 0-70% → 0.8, 70-100% → 1.0, 100%+ → 1.1."""

    __tablename__ = "bonus_grid_multipliers"
    __table_args__ = (
        Index("ix_bonus_grid_mult_grid", "grid_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    grid_id: Mapped[int] = mapped_column(
        ForeignKey("bonus_grids.id", ondelete="CASCADE"), nullable=False
    )
    # 'focus' or 'productivity'
    type: Mapped[str] = mapped_column(String(20), nullable=False)
    # Тир в долях (0.0 .. 1.0+), tier_to=NULL означает «и выше»
    tier_from: Mapped[float] = mapped_column(Numeric(6, 4), nullable=False)
    tier_to: Mapped[float | None] = mapped_column(Numeric(6, 4))
    multiplier: Mapped[float] = mapped_column(Numeric(6, 4), nullable=False)
    label: Mapped[str | None] = mapped_column(String(50))

    grid: Mapped["BonusGrid"] = relationship(back_populates="multipliers")


class BonusDevicePrice(Base):
    """Промо-цены девайсов из помесячного промоплана финансистов.

    Цена действует в [valid_from, valid_to] (бывают под-периоды внутри месяца).
    Канал-специфично (пока грузим только MM; SU/TD используют MM как fallback).
    Расчёт бонуса промоутера: бонус = promo_price × pct(grade), где pct берётся
    из bonus_grid_rates. Источник — колонка «Промо цена» промоплана,
    грузится scripts/import_promo_prices.py.
    """

    __tablename__ = "bonus_device_price"
    __table_args__ = (
        Index(
            "ix_bonus_device_price_lookup", "channel", "device_short", "valid_from"
        ),
        Index("ix_bonus_device_price_month", "channel", "year_month"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    device_short: Mapped[str] = mapped_column(String(50), nullable=False)
    valid_from: Mapped[date] = mapped_column(Date, nullable=False)
    valid_to: Mapped[date] = mapped_column(Date, nullable=False)
    promo_price: Mapped[float] = mapped_column(Numeric(12, 2), nullable=False)
    rrp: Mapped[float | None] = mapped_column(Numeric(12, 2))
    # 'YYYY-MM' — месяц-источник (из какого промоплана пришла строка).
    year_month: Mapped[str] = mapped_column(String(7), nullable=False)
    source: Mapped[str | None] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class BonusKpiTarget(Base):
    """Помесячные KPI-таргеты магазина — для расчёта KPI-коэффициента бонуса.

    Источник — лист `Target` промо-воркфайла (помагазинная секция, недели
    W22–W26). Хранится по неделям (Wxx → week_key 2026xx).
    - so_target — план общего SO магазина (для SO-достижения = Nova/IHS / so_target);
    - keymodel_target — план N600 + N600 lite (для KeyModel-достижения).
    AIoT-таргет пока не храним (компонент исключён, будущая доработка).
    Грузится scripts/import_kpi_targets.py.
    """

    __tablename__ = "bonus_kpi_target"
    __table_args__ = (
        Index("ix_bonus_kpi_target_lookup", "channel", "store_name", "week_key"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    store_name: Mapped[str] = mapped_column(Text, nullable=False)
    week_key: Mapped[int] = mapped_column(Integer, nullable=False)
    so_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    # keymodel_target = n600_target + n600lite_target (для KPI-коэффициента).
    # n600/n600lite хранятся отдельно — для раздельного показа на /promoter/me.
    keymodel_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n600_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n600lite_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    # N400/Z9d — отдельный KPI-компонент с июля 2026 (вес 20%, схема Scheme).
    # До июля не заполнялся (в июньском файле такого таргета не было).
    n400z9d_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    source: Mapped[str | None] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class RmTarget(Base):
    """Месячный план РМ (по региону) и BA (по городу) — лист `RM|BA` файла таргетов.

    В отличие от `bonus_kpi_target` (недельный план магазина с промоутером) это
    план на ВСЕ продажи территории, включая онлайн-магазины и магазины без
    промоутеров. Отдельного онлайн-плана в файле нет — онлайн показываем как
    разрез факта. Грузится scripts/import_rm_targets.py, используется рассылкой
    scripts/send_rm_targets.py.
    """

    __tablename__ = "rm_target"
    __table_args__ = (
        UniqueConstraint(
            "year_month", "scope_type", "scope_value", name="uq_rm_target_month_scope"
        ),
        Index("ix_rm_target_month", "year_month"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    year_month: Mapped[str] = mapped_column(String(7), nullable=False)
    scope_type: Mapped[str] = mapped_column(String(10), nullable=False)  # region | city
    scope_value: Mapped[str] = mapped_column(String(100), nullable=False)
    # для города — его регион (чтобы РМ видел свои города без джойна)
    region: Mapped[str | None] = mapped_column(String(50))
    owner_name: Mapped[str | None] = mapped_column(String(100))  # RM / BA из файла
    so_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n600_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n600lite_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n400z9d_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    # с ноября 2026 лист RM|BA: TC | N600 series | Z9 | AiOT
    z9_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    aiot_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    capa: Mapped[float | None] = mapped_column(Numeric(12, 2))
    ihs_target: Mapped[float | None] = mapped_column(Numeric(6, 4))
    source: Mapped[str | None] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class BaTarget(Base):
    """Месячный план BA по магазинам БЕЗ промоутеров (город × месяц).

    Отличие от [RmTarget]: там план на ВСЕ продажи территории (включая точки с
    промоутерами и онлайн), здесь — только та часть, за которую отвечает BA.
    Цифры заметно меньше городских: Алматы 609 против 2470 за август 2026.

    Используется страницей /app/ba-report: недельный план = месячный ÷ число
    недель месяца (dim_dates.month_number).
    """

    __tablename__ = "ba_target"
    __table_args__ = (
        UniqueConstraint("year_month", "city", name="uq_ba_target_month_city"),
        Index("ix_ba_target_month", "year_month"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    year_month: Mapped[str] = mapped_column(String(7), nullable=False)  # 'YYYY-MM'
    city: Mapped[str] = mapped_column(String(100), nullable=False)
    ba_name: Mapped[str | None] = mapped_column(String(100))
    so_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n600_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n600lite_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n400z9d_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    # с ноября 2026 лист RM|BA: TC | N600 series | Z9 | AiOT
    z9_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    aiot_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    source: Mapped[str | None] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class BaWeeklyReport(Base):
    """Еженедельный отчёт BA по магазинам БЕЗ промоутеров.

    Электронная версия файла «Еженедельный отчет BA.xlsx»: шапка (BA, город,
    неделя), блок «Общие результаты недели» (план/факт), маршрутный лист
    (`BaReportVisit`), Networking и список проблем (`BaReportIssue`).

    Один отчёт на (user, week). Пока status='draft' — BA правит; после submit
    правки закрыты (снять может admin через reopen).
    """

    __tablename__ = "ba_weekly_report"
    __table_args__ = (
        UniqueConstraint("user_id", "week_key", name="uq_ba_report_user_week"),
        Index("ix_ba_report_week", "week_key"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    week_key: Mapped[int] = mapped_column(
        ForeignKey("dim_dates.week_key"), nullable=False
    )
    # Снимок ФИО и города на момент заполнения (BA может сменить город).
    # city — список через запятую: территория BA бывает из нескольких городов.
    ba_name: Mapped[str | None] = mapped_column(String(255))
    city: Mapped[str | None] = mapped_column(String(255))

    visits_plan: Mapped[int | None] = mapped_column(Integer)
    visits_fact: Mapped[int | None] = mapped_column(Integer)
    so_plan: Mapped[float | None] = mapped_column(Numeric(12, 2))
    so_fact: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n600_plan: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n600_fact: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n600lite_plan: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n600lite_fact: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n400z9d_plan: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n400z9d_fact: Mapped[float | None] = mapped_column(Numeric(12, 2))
    # Доля Nova в долях (0..1) — как fact_ihs.share_pct.
    share_plan: Mapped[float | None] = mapped_column(Numeric(6, 5))
    share_fact: Mapped[float | None] = mapped_column(Numeric(6, 5))

    coffee_breaks: Mapped[int | None] = mapped_column(Integer)
    trained_sellers: Mapped[int | None] = mapped_column(Integer)
    top_seller: Mapped[str | None] = mapped_column(Text)

    status: Mapped[str] = mapped_column(
        String(12), server_default="draft", nullable=False
    )  # draft | submitted
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(),
        nullable=False,
    )

    visits: Mapped[list["BaReportVisit"]] = relationship(
        cascade="all, delete-orphan", back_populates="report"
    )
    issues: Mapped[list["BaReportIssue"]] = relationship(
        cascade="all, delete-orphan", back_populates="report"
    )


class BaReportVisit(Base):
    """Строка маршрутного листа: день недели × посещённый магазин."""

    __tablename__ = "ba_report_visit"
    __table_args__ = (Index("ix_ba_report_visit_report", "report_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    report_id: Mapped[int] = mapped_column(
        ForeignKey("ba_weekly_report.id", ondelete="CASCADE"), nullable=False
    )
    day_idx: Mapped[int] = mapped_column(Integer, nullable=False)  # 0=Пн … 6=Вс
    position: Mapped[int] = mapped_column(Integer, server_default="0", nullable=False)
    is_dayoff: Mapped[bool] = mapped_column(default=False, nullable=False)
    shop_id: Mapped[int | None] = mapped_column(
        ForeignKey("dim_shops.id", ondelete="SET NULL")
    )
    # Снимок названия (или свободный ввод, если магазина нет в справочнике).
    shop_name: Mapped[str | None] = mapped_column(Text)
    purpose: Mapped[str | None] = mapped_column(Text)
    sales_week: Mapped[float | None] = mapped_column(Numeric(12, 2))
    nova_share: Mapped[float | None] = mapped_column(Numeric(6, 5))
    contact_person: Mapped[str | None] = mapped_column(Text)
    outcome: Mapped[str | None] = mapped_column(Text)

    report: Mapped["BaWeeklyReport"] = relationship(back_populates="visits")


class BaReportIssue(Base):
    """Проблема/боль магазина из блока 4: остатки или активация конкурентов."""

    __tablename__ = "ba_report_issue"
    __table_args__ = (Index("ix_ba_report_issue_report", "report_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    report_id: Mapped[int] = mapped_column(
        ForeignKey("ba_weekly_report.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(16), nullable=False)  # stock | competitor
    position: Mapped[int] = mapped_column(Integer, server_default="0", nullable=False)
    shop_id: Mapped[int | None] = mapped_column(
        ForeignKey("dim_shops.id", ondelete="SET NULL")
    )
    shop_name: Mapped[str | None] = mapped_column(Text)
    text: Mapped[str] = mapped_column(Text, nullable=False)

    report: Mapped["BaWeeklyReport"] = relationship(back_populates="issues")


class UserActivity(Base):
    """Лог обращений к API: кто куда ходит, как часто. Заполняется middleware'ом.

    Используется страницей /app/admin/activity для дашборда активности.
    """

    __tablename__ = "user_activity"
    __table_args__ = (
        Index("ix_user_activity_ts", "ts"),
        Index("ix_user_activity_user_ts", "user_id", "ts"),
        Index("ix_user_activity_path_ts", "path", "ts"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    method: Mapped[str] = mapped_column(String(8), nullable=False)
    path: Mapped[str] = mapped_column(Text, nullable=False)
    status_code: Mapped[int | None] = mapped_column(Integer)
    duration_ms: Mapped[int | None] = mapped_column(Integer)
    ts: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    ip: Mapped[str | None] = mapped_column(String(64))
    user_agent: Mapped[str | None] = mapped_column(String(512))


class FactStoreSoManual(Base):
    """Ручные значения Store SO для (shop, channel, week), у которых нет
    Nova продаж (calculated = nova/share не работает). Источник: empties.xlsx."""

    __tablename__ = "fact_store_so_manual"
    __table_args__ = (
        Index("ix_fact_store_so_manual_filter", "channel", "week_key"),
        Index("ix_fact_store_so_manual_shop", "shop_name", "channel"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    week_key: Mapped[int] = mapped_column(
        ForeignKey("dim_dates.week_key"), nullable=False
    )
    shop_name: Mapped[str] = mapped_column(Text, nullable=False)
    channel: Mapped[str] = mapped_column(String(10), nullable=False)
    store_so: Mapped[float | None] = mapped_column(Numeric(14, 2))
    # file — из empties.xlsx; auto — посчитала платформа; manual — поправили руками
    source: Mapped[str] = mapped_column(String(10), nullable=False, server_default="file")
    set_by_user_id: Mapped[int | None] = mapped_column(Integer)
    loaded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


# ---------------------------------------------------------------------------
# ПАРТНЁР МЕЧТА — сырые суточные снимки из их API (pull)
# ---------------------------------------------------------------------------


class MechtaSnapshot(Base):
    """Сырые данные из API Мечты (GET edi_unloading), как есть.

    Строка = точка (loccod) × товар (sku) на момент source_timestamp:
    остаток (quantity) и продажи за период period_from..period_to
    (sales_quantity). loctyp: ST=магазин, DC=склад/РЦ, 20=прочее.
    Название магазина резолвится отдельно по справочнику
    app/etl/mechta_pos_map.csv (loccod -> shop_name, city).

    Уникальность (source_timestamp, loccod, loctyp, sku) делает повторный
    забор того же снимка идемпотентным (ON CONFLICT DO NOTHING).
    """

    __tablename__ = "mechta_snapshots"
    __table_args__ = (
        UniqueConstraint(
            "source_timestamp", "loccod", "loctyp", "sku",
            name="uq_mechta_snapshot",
        ),
        Index("ix_mechta_snap_period", "period_to"),
        Index("ix_mechta_snap_store", "loccod"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # когда мы забрали данные
    fetched_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    # timestamp самой выгрузки из payload (на какой момент данные)
    source_timestamp: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    period_from: Mapped[date] = mapped_column(Date, nullable=False)
    period_to: Mapped[date] = mapped_column(Date, nullable=False)
    loccod: Mapped[str] = mapped_column(String(32), nullable=False)
    loctyp: Mapped[str] = mapped_column(String(8), nullable=False)
    product_id: Mapped[str | None] = mapped_column(String(64))
    sku: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str | None] = mapped_column(Text)
    quantity: Mapped[int | None] = mapped_column(Integer)
    sales_quantity: Mapped[int | None] = mapped_column(Integer)


class MechtaShopLink(Base):
    """Связка кода точки Мечты (loccod) с нашим магазином dim_shops (канал MM).

    shop_id NULL = физической точки у нас нет (напр. интернет-магазин) или
    не удалось сопоставить. match: 'exact' (по имени), 'manual', 'online',
    'unmatched'. Строится scripts/populate_mechta_shop_map.py.
    """

    __tablename__ = "mechta_shop_map"

    loccod: Mapped[str] = mapped_column(String(32), primary_key=True)
    shop_id: Mapped[int | None] = mapped_column(ForeignKey("dim_shops.id"))
    mechta_name: Mapped[str | None] = mapped_column(Text)
    match: Mapped[str] = mapped_column(String(16), nullable=False, default="unmatched")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class MechtaDeviceLink(Base):
    """Связка SKU Мечты с нашим девайсом dim_devices.

    device_id NULL = не сопоставлено. match: 'auto' (по ключу модель+память+
    цвет, НУЖНА ревизия), 'manual', 'accessory' (наушники/подарки/ноутбуки —
    вне TC), 'unmatched'. Строится scripts/populate_mechta_device_map.py.
    """

    __tablename__ = "mechta_device_map"

    sku: Mapped[str] = mapped_column(String(64), primary_key=True)
    device_id: Mapped[int | None] = mapped_column(ForeignKey("dim_devices.id"))
    mechta_name: Mapped[str | None] = mapped_column(Text)
    match: Mapped[str] = mapped_column(String(16), nullable=False, default="unmatched")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


# ---------------------------------------------------------------------------
# МИНИ-CRM: заявки с согласованием
# ---------------------------------------------------------------------------


class CrmApprover(Base):
    """Цепочка согласования для типа заявки — настраивается админом.

    Один тип (`kind`) = упорядоченный список людей. Заявка при отправке
    снимает с этого списка копию в `crm_request_step`, поэтому смена цепочки
    не задевает уже запущенные заявки.
    """

    __tablename__ = "crm_approver"
    __table_args__ = (
        UniqueConstraint("kind", "user_id", name="uq_crm_approver_kind_user"),
        Index("ix_crm_approver_kind", "kind", "position"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class CrmRequest(Base):
    """Заявка мини-CRM (найм промоутера и — дальше — другие типы).

    Общая часть (кто/когда/статус/скоуп) лежит колонками, специфика типа —
    в `payload` (JSONB, валидируется pydantic-схемой типа в api/crm.py).

    Статусы: draft (черновик автора) → pending (на согласовании) →
    approved | rejected; cancelled — отозвана автором. Возврат на доработку
    отправляет заявку обратно в draft и обнуляет решения по шагам.
    """

    __tablename__ = "crm_request"
    __table_args__ = (
        Index("ix_crm_request_author", "author_id"),
        Index("ix_crm_request_status", "status", "kind"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    status: Mapped[str] = mapped_column(
        String(16), server_default="draft", nullable=False
    )
    author_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    # Шапка для списка (напр. ФИО кандидата + магазин) — считается при сохранении.
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    # Снимок скоупа заявки — для фильтров и прав доступа.
    channel: Mapped[str | None] = mapped_column(String(10))
    region: Mapped[str | None] = mapped_column(String(50))
    city: Mapped[str | None] = mapped_column(String(100))
    shop_id: Mapped[int | None] = mapped_column(
        ForeignKey("dim_shops.id", ondelete="SET NULL")
    )
    payload: Mapped[dict] = mapped_column(JSONB, nullable=False)
    # Позиция шага, чьего решения ждём (NULL, если заявка не на согласовании).
    current_position: Mapped[int | None] = mapped_column(Integer)
    # Что заявка породила после одобрения (для найма — запись в реестре).
    result_promoter_id: Mapped[int | None] = mapped_column(
        ForeignKey("dim_promoters.id", ondelete="SET NULL")
    )
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(),
        nullable=False,
    )

    steps: Mapped[list["CrmRequestStep"]] = relationship(
        cascade="all, delete-orphan", back_populates="request",
        order_by="CrmRequestStep.position",
    )
    events: Mapped[list["CrmRequestEvent"]] = relationship(
        cascade="all, delete-orphan", back_populates="request",
        order_by="CrmRequestEvent.id",
    )
    files: Mapped[list["CrmRequestFile"]] = relationship(
        cascade="all, delete-orphan", back_populates="request",
        order_by="CrmRequestFile.id",
    )


class CrmRequestStep(Base):
    """Шаг согласования: кто и с каким решением. Копия цепочки на момент отправки.

    status: pending (ждёт) | approved | rejected. Чей сейчас ход — определяется
    `CrmRequest.current_position`, а не статусом шага.
    """

    __tablename__ = "crm_request_step"
    __table_args__ = (
        UniqueConstraint("request_id", "position", name="uq_crm_step_request_pos"),
        Index("ix_crm_step_approver", "approver_user_id", "status"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    request_id: Mapped[int] = mapped_column(
        ForeignKey("crm_request.id", ondelete="CASCADE"), nullable=False
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    approver_user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    # Снимок имени/почты — чтобы карточка читалась и после правки профиля.
    approver_name: Mapped[str | None] = mapped_column(String(255))
    approver_email: Mapped[str | None] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(
        String(16), server_default="pending", nullable=False
    )
    comment: Mapped[str | None] = mapped_column(Text)
    # Решение поставил админ за согласующего (обходной путь, если человек недоступен).
    decided_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    request: Mapped["CrmRequest"] = relationship(back_populates="steps")


class CrmRequestFile(Base):
    """Документ, приложенный к заявке (удостоверение, резюме, справка).

    Сам файл лежит на диске (`app.core.storage.doc_storage`), в БД — только
    ключ, исходное имя и метаданные. Удаление записи каскадом за заявкой;
    файл с диска подчищает роутер.
    """

    __tablename__ = "crm_request_file"
    __table_args__ = (Index("ix_crm_file_request", "request_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    request_id: Mapped[int] = mapped_column(
        ForeignKey("crm_request.id", ondelete="CASCADE"), nullable=False
    )
    # id_card | resume | certificate | other
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    original_name: Mapped[str] = mapped_column(String(255), nullable=False)
    storage_key: Mapped[str] = mapped_column(Text, nullable=False)
    content_type: Mapped[str | None] = mapped_column(String(100))
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    uploaded_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    uploaded_by_name: Mapped[str | None] = mapped_column(String(255))
    uploaded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    request: Mapped["CrmRequest"] = relationship(back_populates="files")


class CrmRequestEvent(Base):
    """Лента заявки: создание, отправка, решения, комментарии.

    kind: created | updated | submitted | approved | rejected | returned |
    cancelled | comment | promoter_created | timesheet_filled | file_added |
    file_removed.
    """

    __tablename__ = "crm_request_event"
    __table_args__ = (Index("ix_crm_event_request", "request_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    request_id: Mapped[int] = mapped_column(
        ForeignKey("crm_request.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    user_name: Mapped[str | None] = mapped_column(String(255))
    text: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    request: Mapped["CrmRequest"] = relationship(back_populates="events")


# ---------------------------------------------------------------------------
# INDEPENDENT RETAIL (ir.example.com)
# ---------------------------------------------------------------------------


class IrLead(Base):
    """Заявка с мини-платформы для independent retail партнёров.

    Форма публичная (без авторизации), поэтому кроме самих полей храним
    техконтекст (IP, user-agent, источник) — он нужен и против спама, и как
    доказательство согласия на обработку персональных данных.
    Обработка заявки менеджером живёт в status/manager_note.
    """

    __tablename__ = "ir_lead"
    __table_args__ = (Index("ix_ir_lead_created", "created_at"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    full_name: Mapped[str] = mapped_column(String(255), nullable=False)
    company: Mapped[str] = mapped_column(String(255), nullable=False)
    # retail | online | marketplace | distributor | other (пусто = не указал)
    kind: Mapped[str | None] = mapped_column(String(32))
    contact: Mapped[str] = mapped_column(String(255), nullable=False)
    cities: Mapped[str | None] = mapped_column(String(255))
    # unknown | lt50 | 50_200 | 200_1000 | gt1000
    volume: Mapped[str | None] = mapped_column(String(32))
    comment: Mapped[str | None] = mapped_column(Text)

    # ── Профиль партнёра (всё необязательное: анкету заполняют по желанию) ──
    # Юрлицо: ТОО / ИП / физлицо + БИН/ИИН, если готовы указать сразу.
    legal_form: Mapped[str | None] = mapped_column(String(32))
    company_id_no: Mapped[str | None] = mapped_column(String(32))
    points_count: Mapped[int | None] = mapped_column(Integer)
    # Списочные ответы — JSONB-массивы строк (значения см. app/api/ir.py).
    formats: Mapped[list | None] = mapped_column(JSONB)          # offline | online | marketplace
    segments: Mapped[list | None] = mapped_column(JSONB)         # ценовые сегменты
    categories: Mapped[list | None] = mapped_column(JSONB)       # категории товара
    contact_channels: Mapped[list | None] = mapped_column(JSONB) # whatsapp | telegram | call | email
    brands: Mapped[str | None] = mapped_column(String(500))
    supply: Mapped[str | None] = mapped_column(String(32))       # где закупают сейчас
    turnover: Mapped[str | None] = mapped_column(String(32))     # оборот в месяц
    margin: Mapped[str | None] = mapped_column(String(32))       # привычная маржа
    links: Mapped[str | None] = mapped_column(String(500))       # сайт / Instagram / Kaspi
    contact_time: Mapped[str | None] = mapped_column(String(100))

    # Согласие на обработку ПД. С 7 сентября 2026 чекбокса на форме нет, поэтому
    # оба поля пустые: заполняются, только если форма снова начнёт его собирать
    # (тогда по ним видно, на какую версию текста человек соглашался).
    consent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    consent_version: Mapped[str | None] = mapped_column(String(16))

    source: Mapped[str | None] = mapped_column(String(255))
    ip: Mapped[str | None] = mapped_column(String(64))
    user_agent: Mapped[str | None] = mapped_column(Text)

    # new | in_progress | done | rejected
    status: Mapped[str] = mapped_column(
        String(16), server_default="new", nullable=False
    )
    manager_note: Mapped[str | None] = mapped_column(Text)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class ShopMonthTarget(Base):
    """Месячный KPI-таргет магазина (канал × магазин × месяц).

    С сентября 2026 помагазинный план в файле таргетов даётся только на МЕСЯЦ
    (лист `Targets`, блок «<Month> Targets»: N600 | Lite | N400/Z9d | TC), без
    разбивки по неделям — в отличие от [BonusKpiTarget], где до августа 2026
    включительно хранились недельные блоки (W32–W35 и т. п.).

    На недели НЕ раскладывается сознательно: выполнение показываем за месяц
    целиком (/app/kpi-achievement подхватывает месяц из этой таблицы, если
    недельных таргетов за него нет). Грузится scripts/import_shop_month_targets.py.
    """

    __tablename__ = "shop_month_target"
    __table_args__ = (
        UniqueConstraint(
            "year_month", "channel", "store_name",
            name="uq_shop_month_target_month_store",
        ),
        Index("ix_shop_month_target_month", "year_month"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    year_month: Mapped[str] = mapped_column(String(7), nullable=False)  # 'YYYY-MM'
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    store_name: Mapped[str] = mapped_column(Text, nullable=False)
    so_target: Mapped[float | None] = mapped_column(Numeric(12, 2))  # TTL TC
    n600_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n600lite_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    n400z9d_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    # ── схема с октября 2026 (лист Scheme: веса зависят от типа магазина) ──
    # status — как в файле (MM: T/O, SU: 5/7, TD: SMKT/JMKT, HUB);
    # kpi_group — набор весов: T (Mechta T), O5 (Mechta O, Sulpak 5),
    # S7 (Sulpak 7, TD SMKT); NULL — JMKT/HUB, на странице выполнения не считаются.
    status: Mapped[str | None] = mapped_column(String(20))
    kpi_group: Mapped[str | None] = mapped_column(String(4))
    # kpi_group поставлен вручную (/app/promoter-targets) — повторный импорт файла его не затирает
    kpi_group_manual: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    n600s_target: Mapped[float | None] = mapped_column(Numeric(12, 2))  # N600 series
    z9s_target: Mapped[float | None] = mapped_column(Numeric(12, 2))  # Z9 series
    aiot_target: Mapped[float | None] = mapped_column(Numeric(12, 2))  # SMKT AiOT, шт
    tws_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    pcpad_target: Mapped[float | None] = mapped_column(Numeric(12, 2))
    jmkt_aiot_kzt: Mapped[float | None] = mapped_column(Numeric(14, 2))  # JMKT AiOT, ₸
    source: Mapped[str | None] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


# ---------------------------------------------------------------------------
# INDEPENDENT RETAIL — outlet universe и визиты
# ---------------------------------------------------------------------------


class IrOutlet(Base):
    """Точка независимой розницы (не сеть, не салон оператора).

    Универс собирается снаружи (2GIS + OSM, отдельный пайплайн) и заливается сюда
    скриптом scripts/import_ir_outlets.py. В платформе точки живут отдельно от
    [DimShop]: DimShop — это магазины каналов, где мы уже продаём и считаем
    sell-out, а здесь — кандидаты, к которым ещё только идём знакомиться.
    Когда точка становится партнёром, её связывают с DimShop через dim_shop_id.

    Поля источника (has_nova_2gis, brands_2gis) — это ЗАЯВКА продавца в
    карточке 2GIS, а не проверенный факт. Проверенное лежит в [IrOutletVisit].
    """

    __tablename__ = "ir_outlet"
    __table_args__ = (
        UniqueConstraint("outlet_code", name="uq_ir_outlet_code"),
        Index("ix_ir_outlet_city_district", "city", "district"),
        Index("ix_ir_outlet_priority", "priority"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # ALA-0001 — стабильный код из внешнего пайплайна, по нему идёт upsert.
    outlet_code: Mapped[str] = mapped_column(String(32), nullable=False)
    name: Mapped[str | None] = mapped_column(String(255))
    name_sub: Mapped[str | None] = mapped_column(String(255))
    address: Mapped[str | None] = mapped_column(Text)
    city: Mapped[str] = mapped_column(String(100), nullable=False, server_default="Алматы")
    district: Mapped[str | None] = mapped_column(String(100))
    latitude: Mapped[float | None] = mapped_column(Numeric(9, 6))
    longitude: Mapped[float | None] = mapped_column(Numeric(9, 6))
    # ТРЦ | рынок | стрит | ремонт+продажа | ТРЦ (ремонт) | рынок (ремонт)
    format: Mapped[str | None] = mapped_column(String(32))
    sources: Mapped[str | None] = mapped_column(String(64))       # '2GIS' | 'OSM'
    gis_id: Mapped[str | None] = mapped_column(String(32))
    osm_id: Mapped[str | None] = mapped_column(String(32))
    phone: Mapped[str | None] = mapped_column(String(64))

    has_nova_2gis: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    brands_2gis: Mapped[str | None] = mapped_column(String(500))
    rubrics: Mapped[str | None] = mapped_column(String(500))

    # ── Детали карточки 2GIS (дозабор по /almaty/firm/<gis_id>) ──
    # Ссылку на карточку не храним: она однозначно собирается из gis_id,
    # https://2gis.kz/almaty/firm/<gis_id> — см. gis_url() ниже.
    website: Mapped[str | None] = mapped_column(String(300))
    instagram: Mapped[str | None] = mapped_column(String(300))
    whatsapp: Mapped[str | None] = mapped_column(String(100))
    rating: Mapped[float | None] = mapped_column(Numeric(3, 2))
    reviews_count: Mapped[int | None] = mapped_column(Integer)
    branch_count: Mapped[int | None] = mapped_column(Integer)
    # 'Розница' | 'Интернет-магазин' | 'Опт' | 'Производство' (через ;)
    biz_type: Mapped[str | None] = mapped_column(String(100))
    payment: Mapped[str | None] = mapped_column(String(200))
    services: Mapped[str | None] = mapped_column(String(300))
    # Человекочитаемо: 'Пн-Пт 09:00-19:00; Сб 10:00-16:00'
    schedule_text: Mapped[str | None] = mapped_column(String(200))
    schedule: Mapped[dict | None] = mapped_column(JSONB)
    is_24x7: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # ── Kaspi (выгрузка цен: nova/samsung/oppo/vivo) ──
    # on_kaspi — продавец вообще нашёлся; kaspi_offline — он же подтверждён как
    # живой магазин с адресом (см. миграцию a4f2c7b91d83). Ездить имеет смысл
    # только по второму: в выгрузке полно чистого онлайна и иногородних.
    on_kaspi: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    kaspi_offline: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    has_nova_kaspi: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Торговое имя на Kaspi не совпадает с вывеской — держим для ручной сверки.
    kaspi_seller: Mapped[str | None] = mapped_column(String(120))
    kaspi_conf: Mapped[str | None] = mapped_column(String(20))
    kaspi_offers: Mapped[int | None] = mapped_column(Integer)
    nova_offers: Mapped[int | None] = mapped_column(Integer)

    # ── Отзывы 2GIS (сбор по вкладке /tab/reviews) ──
    # Зачем: карточка в 2GIS остаётся и после закрытия магазина, поэтому дата
    # последнего отзыва — единственный дешёвый признак, что точка ещё живая.
    # Мерчендайзер должен видеть это ДО выезда, а не по факту закрытой двери.
    rv_last: Mapped[date | None] = mapped_column(Date)
    rv_days_since: Mapped[int | None] = mapped_column(Integer)
    rv_90d: Mapped[int | None] = mapped_column(Integer)
    rv_365d: Mapped[int | None] = mapped_column(Integer)
    rv_alive: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    rv_neg_share: Mapped[float | None] = mapped_column(Numeric(4, 3))
    # {"warranty": 3, "fake": 1} — только ненулевые. Счётчики по ключевым словам,
    # это повод прочитать отзывы, а не подтверждённый факт.
    # none_as_null: иначе SQLAlchemy кладёт в JSONB литерал null, и `IS NULL`
    # перестаёт находить такие строки.
    rv_complaints: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    rv_complaints_total: Mapped[int | None] = mapped_column(Integer)
    # {"apple": 12, "xiaomi": 3} — какие бренды называют сами покупатели
    rv_brands: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    rv_nova_quotes: Mapped[str | None] = mapped_column(Text)
    photos_total: Mapped[int | None] = mapped_column(Integer)

    priority: Mapped[float | None] = mapped_column(Numeric(6, 3))
    cluster_id: Mapped[int | None] = mapped_column(Integer)
    in_pilot: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    route_id: Mapped[str | None] = mapped_column(String(16))
    route_order: Mapped[int | None] = mapped_column(Integer)

    # Ведём руками уже в платформе.
    # new | visited | in_progress | partner | rejected
    status: Mapped[str] = mapped_column(String(20), default="new", nullable=False)
    manager_note: Mapped[str | None] = mapped_column(Text)
    dim_shop_id: Mapped[int | None] = mapped_column(
        ForeignKey("dim_shops.id", ondelete="SET NULL")
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    visits: Mapped[list["IrOutletVisit"]] = relationship(
        cascade="all, delete-orphan", back_populates="outlet"
    )

    def gis_url(self) -> str | None:
        """Ссылка на карточку 2GIS. Именно карточка, а не точка на карте:
        по координатам открывается место, а не конкретный магазин."""
        return f"https://2gis.kz/almaty/firm/{self.gis_id}" if self.gis_id else None


class IrOutletVisit(Base):
    """Заполненный чек-лист визита в точку.

    Ответы держим в JSONB `answers`, а не колонками: чек-лист меняется от волны
    к волне, а каждая правка вопросов не должна стоить миграции. Ключи ответов —
    коды из app/api/ir_outlets.py (CHECKLIST), там же их человеческие названия.
    В колонки вынесено только то, по чему строим сводки и фильтры.

    Контрольная закупка — необязательный блок: purchase_done=False у обычного
    визита, тогда все purchase_* пустые.
    """

    __tablename__ = "ir_outlet_visit"
    __table_args__ = (
        Index("ix_ir_outlet_visit_outlet", "outlet_id"),
        Index("ix_ir_outlet_visit_date", "visited_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    outlet_id: Mapped[int] = mapped_column(
        ForeignKey("ir_outlet.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    visited_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    # ── Сводные поля (дублируют часть answers ради фильтров и графиков) ──
    # yes | order_only | was_before | never
    nova_present: Mapped[str | None] = mapped_column(String(20))
    nova_models_count: Mapped[int | None] = mapped_column(Integer)
    # NOVA | Samsung | Xiaomi | Tecno | Infinix | Vivo | Oppo | Apple | other
    first_recommend_brand: Mapped[str | None] = mapped_column(String(32))
    # official | market_grey | parallel | unknown | refused
    supply_source: Mapped[str | None] = mapped_column(String(32))
    # high | medium | low | not_our_format
    potential: Mapped[str | None] = mapped_column(String(20))

    purchase_done: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    purchase_model: Mapped[str | None] = mapped_column(String(255))
    purchase_price: Mapped[float | None] = mapped_column(Numeric(12, 2))
    purchase_rrp: Mapped[float | None] = mapped_column(Numeric(12, 2))
    purchase_imei: Mapped[str | None] = mapped_column(String(64))
    # no_switch | soft_switch | hard_switch | refused_nova
    purchase_switch: Mapped[str | None] = mapped_column(String(32))

    answers: Mapped[dict | None] = mapped_column(JSONB)
    # Фото визита: список имён файлов в ${DATA_DIR}/ir-photos (как у чекинов).
    photos: Mapped[list | None] = mapped_column(JSONB)
    comment: Mapped[str | None] = mapped_column(Text)

    # Координаты, с которых заполняли — чтобы видеть, что были на точке.
    gps_lat: Mapped[float | None] = mapped_column(Numeric(9, 6))
    gps_lon: Mapped[float | None] = mapped_column(Numeric(9, 6))
    distance_m: Mapped[int | None] = mapped_column(Integer)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    outlet: Mapped["IrOutlet"] = relationship(back_populates="visits")


# ---------------------------------------------------------------------------
# LMS (замена EKVIO) — общие блоки: адресация, файлы, формы, баллы.
# Модули (курсы, лента, задания, награды, подарки, документы) строятся поверх.
# source/ext_id у импортируемых сущностей — для идемпотентного переноса из EKVIO.
# ---------------------------------------------------------------------------


class LmsAudience(Base):
    """Кому виден объект любого модуля (курс, пост, задание, документ, подарок).

    Правила объекта = строки с (object_type, object_id). Семантика:
      * kind='all'  → видят все промоутеры;
      * kind='user' → конкретный пользователь видит всегда;
      * остальные kind (channel/region/city/shop) — фильтры: внутри одного kind
        ИЛИ, между разными kind — И. Нет строк = объект никому не виден (черновик).
    """
    __tablename__ = "lms_audience"
    __table_args__ = (
        Index("ix_lms_audience_object", "object_type", "object_id"),
        UniqueConstraint("object_type", "object_id", "kind", "value",
                         name="uq_lms_audience_rule"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # 'course' | 'post' | 'task' | 'document' | 'doc_folder' | 'gift' | 'form'
    object_type: Mapped[str] = mapped_column(String(20), nullable=False)
    object_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # 'all' | 'channel' | 'region' | 'city' | 'shop' | 'user'
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    # код канала / имя региона / город / dim_shops.id / users.id; для 'all' — пусто
    value: Mapped[str] = mapped_column(String(255), nullable=False, server_default="")


class LmsFile(Base):
    """Файл контента (видео урока, PDF, картинка поста, документ, фото ответа).
    storage_key — относительный путь в хранилище (локальный том → R2 позже)."""
    __tablename__ = "lms_file"
    __table_args__ = (
        UniqueConstraint("source", "ext_id", name="uq_lms_file_ext"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    storage_key: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    original_name: Mapped[str | None] = mapped_column(String(255))
    mime: Mapped[str | None] = mapped_column(String(100))
    size_bytes: Mapped[int | None] = mapped_column(BigInteger)
    # 'video' | 'pdf' | 'image' | 'doc' | 'other'
    kind: Mapped[str] = mapped_column(String(10), nullable=False, server_default="other")
    uploaded_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    source: Mapped[str] = mapped_column(String(10), nullable=False, server_default="app")
    ext_id: Mapped[str | None] = mapped_column(String(64))
    # копия в Cloudflare R2 (файлы витрины): телефоны качают отсюда, а не с сервера
    cdn_url: Mapped[str | None] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class LmsForm(Base):
    """Конструктор форм: тест курса, задание по запросу, опрос — одна сущность."""
    __tablename__ = "lms_form"
    __table_args__ = (
        UniqueConstraint("source", "ext_id", name="uq_lms_form_ext"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # 'test' | 'task' | 'poll'
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    # test: {pass_percent, max_attempts, shuffle, show_correct};
    # task: {needs_review, needs_geo}; poll: {anonymous}
    settings: Mapped[dict | None] = mapped_column(JSONB)
    created_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    source: Mapped[str] = mapped_column(String(10), nullable=False, server_default="app")
    ext_id: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    items: Mapped[list["LmsFormItem"]] = relationship(
        cascade="all, delete-orphan", back_populates="form",
        order_by="LmsFormItem.position",
    )


class LmsFormItem(Base):
    """Вопрос теста / поле задания / вопрос опроса.

    config по type:
      single/multi: {options:[{id,text}], correct:[id...], points}
      text/number:  {placeholder, min, max, unit}
      photo:        {min_count, max_count}
      table:        {rows:[...], cols:[{id,title,type}]}  — «модель × значение»
      info:         {file_id}  — подсказка/картинка без ответа
    """
    __tablename__ = "lms_form_item"
    __table_args__ = (
        Index("ix_lms_form_item_form", "form_id", "position"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    form_id: Mapped[int] = mapped_column(
        ForeignKey("lms_form.id", ondelete="CASCADE"), nullable=False
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    # 'single' | 'multi' | 'text' | 'number' | 'photo' | 'table' | 'info'
    type: Mapped[str] = mapped_column(String(10), nullable=False)
    label: Mapped[str] = mapped_column(Text, nullable=False)
    required: Mapped[bool] = mapped_column(default=True, nullable=False)
    config: Mapped[dict | None] = mapped_column(JSONB)
    ext_id: Mapped[str | None] = mapped_column(String(64))

    form: Mapped["LmsForm"] = relationship(back_populates="items")


class LmsSubmission(Base):
    """Попытка теста / ответ на задание / ответ на опрос.
    answers: {item_id: value}; фото — список lms_file.id.
    context_* — откуда пришли (урок курса, назначение задания), заполняют модули."""
    __tablename__ = "lms_submission"
    __table_args__ = (
        Index("ix_lms_submission_form_user", "form_id", "user_id"),
        Index("ix_lms_submission_context", "context_type", "context_id"),
        Index("ix_lms_submission_review", "status",
              postgresql_where=text("status = 'submitted'")),
        UniqueConstraint("source", "ext_id", name="uq_lms_submission_ext"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    form_id: Mapped[int] = mapped_column(
        ForeignKey("lms_form.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    attempt_no: Mapped[int] = mapped_column(Integer, nullable=False, server_default="1")
    context_type: Mapped[str | None] = mapped_column(String(20))
    context_id: Mapped[int | None] = mapped_column(BigInteger)
    shop_id: Mapped[int | None] = mapped_column(ForeignKey("dim_shops.id", ondelete="SET NULL"))
    answers: Mapped[dict | None] = mapped_column(JSONB)
    score: Mapped[float | None] = mapped_column(Numeric(8, 2))
    max_score: Mapped[float | None] = mapped_column(Numeric(8, 2))
    passed: Mapped[bool | None] = mapped_column(Boolean)
    # 'draft' | 'submitted' | 'approved' | 'rework' | 'rejected'
    status: Mapped[str] = mapped_column(String(10), nullable=False, server_default="submitted")
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # еженедельное задание: понедельник недели, ЗА которую ответ (может быть сдан позже)
    period_start: Mapped[date | None] = mapped_column(Date)
    reviewed_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    review_note: Mapped[str | None] = mapped_column(Text)
    lat: Mapped[float | None] = mapped_column(Numeric(9, 6))
    lon: Mapped[float | None] = mapped_column(Numeric(9, 6))
    source: Mapped[str] = mapped_column(String(10), nullable=False, server_default="app")
    ext_id: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class LmsPointsTx(Base):
    """Журнал баллов: начисления (+) и списания (−). Баланс = SUM(amount).
    idem_key защищает от двойного начисления за одно и то же
    (например 'course:385:user:12'); NULL для ручных операций."""
    __tablename__ = "lms_points_tx"
    __table_args__ = (
        Index("ix_lms_points_tx_user", "user_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    amount: Mapped[int] = mapped_column(Integer, nullable=False)
    # 'course' | 'test' | 'task' | 'checkin' | 'badge' | 'manual' | 'gift' | 'import' | 'quiz'
    reason: Mapped[str] = mapped_column(String(10), nullable=False)
    ref_type: Mapped[str | None] = mapped_column(String(20))
    ref_id: Mapped[int | None] = mapped_column(BigInteger)
    comment: Mapped[str | None] = mapped_column(Text)
    idem_key: Mapped[str | None] = mapped_column(String(100), unique=True)
    created_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


# ── LMS: курсы ───────────────────────────────────────────────────────────


class LmsCourse(Base):
    """Курс = упорядоченные уроки. Кому виден — lms_audience(object_type='course').
    Промоутер видит только status='published'."""
    __tablename__ = "lms_course"
    __table_args__ = (
        UniqueConstraint("source", "ext_id", name="uq_lms_course_ext"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    category: Mapped[str | None] = mapped_column(String(100))
    cover_file_id: Mapped[int | None] = mapped_column(
        ForeignKey("lms_file.id", ondelete="SET NULL")
    )
    # 'draft' | 'published' | 'archived'
    status: Mapped[str] = mapped_column(String(10), nullable=False, server_default="draft")
    required: Mapped[bool] = mapped_column(default=False, nullable=False)
    # Уроки открываются по порядку (следующий — после завершения предыдущего).
    sequential: Mapped[bool] = mapped_column(default=True, nullable=False)
    deadline_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Курс для новичков: у добавленных в систему начиная с onboarding_since свой
    # срок — дата добавления + onboarding_days (вместо общего deadline_at).
    onboarding_days: Mapped[int | None] = mapped_column(SmallInteger)
    onboarding_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Баллы за прохождение курса целиком (начисляются один раз).
    points: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    # Штрафы (24.11.2026): не прошёл до срока — late_penalty; тест сдавал, но не сдал
    # (попытки кончились или срок вышел) — fail_penalty. Один штраф на человека
    # (scripts/lms_penalties.py). Прошёл после срока со штрафом — баллы за курс не даём.
    late_penalty: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    fail_penalty: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    # Попыток на вопрос-самопроверку в уроке (0 — без ограничений).
    quiz_attempts: Mapped[int] = mapped_column(SmallInteger, nullable=False, server_default="1")
    # {"kk": {title, description}} — казахская версия
    i18n: Mapped[dict | None] = mapped_column(JSONB)
    # ["RM","BA"] — курс только для сотрудников этих должностей (промоутеры не видят)
    staff_positions: Mapped[list | None] = mapped_column(JSONB)
    created_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    source: Mapped[str] = mapped_column(String(10), nullable=False, server_default="app")
    ext_id: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    lessons: Mapped[list["LmsLesson"]] = relationship(
        cascade="all, delete-orphan", back_populates="course",
        order_by="LmsLesson.position",
    )


class LmsLesson(Base):
    """Урок курса. kind:
      video/pdf — file_id; text — body (markdown); link — url;
      test — form_id (lms_form kind='test'), засчитывается при passed;
      blocks — лонгрид из блоков (конструктор), см. api/lms_courses.BLOCK_TYPES."""
    __tablename__ = "lms_lesson"
    __table_args__ = (
        Index("ix_lms_lesson_course", "course_id", "position"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    course_id: Mapped[int] = mapped_column(
        ForeignKey("lms_course.id", ondelete="CASCADE"), nullable=False
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    body: Mapped[str | None] = mapped_column(Text)
    file_id: Mapped[int | None] = mapped_column(ForeignKey("lms_file.id", ondelete="SET NULL"))
    url: Mapped[str | None] = mapped_column(String(1000))
    form_id: Mapped[int | None] = mapped_column(ForeignKey("lms_form.id", ondelete="SET NULL"))
    ext_id: Mapped[str | None] = mapped_column(String(64))
    blocks: Mapped[list | None] = mapped_column(JSONB)
    # {"kk": {title, body, url, file_id, blocks, items}} — казахская версия урока
    i18n: Mapped[dict | None] = mapped_column(JSONB)

    course: Mapped["LmsCourse"] = relationship(back_populates="lessons")


class LmsLessonProgress(Base):
    """Прохождение урока пользователем."""
    __tablename__ = "lms_lesson_progress"
    __table_args__ = (
        UniqueConstraint("user_id", "lesson_id", name="uq_lms_lesson_progress"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    lesson_id: Mapped[int] = mapped_column(
        ForeignKey("lms_lesson.id", ondelete="CASCADE"), nullable=False
    )
    # 'started' | 'completed'
    status: Mapped[str] = mapped_column(String(10), nullable=False, server_default="started")
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # вопросы-самопроверки урока: верных с первого ответа / всего (None — вопросов нет)
    quiz_right: Mapped[int | None] = mapped_column(SmallInteger)
    quiz_total: Mapped[int | None] = mapped_column(SmallInteger)
    # {block_id: {"tries": n, "right": bool}} — ответы проверяет сервер
    quiz_state: Mapped[dict | None] = mapped_column(JSONB)


class LmsCourseProgress(Base):
    """Итог по курсу на пользователя (для отчётов и истории из EKVIO, где по
    урокам данных нет). progress — 0..100."""
    __tablename__ = "lms_course_progress"
    __table_args__ = (
        UniqueConstraint("user_id", "course_id", name="uq_lms_course_progress"),
        Index("ix_lms_course_progress_course", "course_id", "status"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    course_id: Mapped[int] = mapped_column(
        ForeignKey("lms_course.id", ondelete="CASCADE"), nullable=False
    )
    # 'in_progress' | 'completed'
    status: Mapped[str] = mapped_column(String(12), nullable=False, server_default="in_progress")
    progress: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    score: Mapped[float | None] = mapped_column(Numeric(8, 2))
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    source: Mapped[str] = mapped_column(String(10), nullable=False, server_default="app")


# ── LMS: лента ───────────────────────────────────────────────────────────


class LmsPost(Base):
    """Пост ленты. Кому виден — lms_audience(object_type='post').
    Промоутер видит status='published' и publish_at <= now (отложенная публикация)."""
    __tablename__ = "lms_post"
    __table_args__ = (
        Index("ix_lms_post_feed", "status", "publish_at"),
        UniqueConstraint("source", "ext_id", name="uq_lms_post_ext"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    title: Mapped[str | None] = mapped_column(String(255))
    body: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    # Вложения: список lms_file.id в порядке показа (фото — галереей, прочее — файлами).
    file_ids: Mapped[list | None] = mapped_column(JSONB)
    pinned: Mapped[bool] = mapped_column(default=False, nullable=False)
    # Требует явного «Ознакомлен» (кнопкой), а не только авто-«прочитано».
    require_ack: Mapped[bool] = mapped_column(default=False, nullable=False)
    # Можно ли комментировать пост (по умолчанию — да)
    allow_comments: Mapped[bool] = mapped_column(default=True, server_default=text("true"), nullable=False)
    # 'draft' | 'published' | 'archived'
    status: Mapped[str] = mapped_column(String(10), nullable=False, server_default="draft")
    publish_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # {"kk": {title, body}} — казахская версия поста
    i18n: Mapped[dict | None] = mapped_column(JSONB)
    created_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    source: Mapped[str] = mapped_column(String(10), nullable=False, server_default="app")
    ext_id: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class LmsPostState(Base):
    """Состояние поста у пользователя: прочитал / ознакомился / лайкнул."""
    __tablename__ = "lms_post_state"
    __table_args__ = (
        UniqueConstraint("user_id", "post_id", name="uq_lms_post_state"),
        Index("ix_lms_post_state_post", "post_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    post_id: Mapped[int] = mapped_column(
        ForeignKey("lms_post.id", ondelete="CASCADE"), nullable=False
    )
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    acked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    liked: Mapped[bool] = mapped_column(default=False, nullable=False)


class LmsPostComment(Base):
    """Комментарий под постом ленты. Удаление — мягкое (deleted_at), чтобы
    у модерации оставался след; в ленте удалённые не показываем."""
    __tablename__ = "lms_post_comment"
    __table_args__ = (
        Index("ix_lms_post_comment_post", "post_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    post_id: Mapped[int] = mapped_column(
        ForeignKey("lms_post.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )


class FactCheckinDeleted(Base):
    """Архив удалённых отметок: копия строки fact_checkins (data = to_jsonb) +
    кто/когда/почему. Восстановление возвращает строку с тем же id. Фото не
    удаляются — пути лежат в data."""
    __tablename__ = "fact_checkins_deleted"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    checkin_id: Mapped[int] = mapped_column(BigInteger, unique=True, nullable=False)
    data: Mapped[dict] = mapped_column(JSONB, nullable=False)
    reason: Mapped[str | None] = mapped_column(Text)
    deleted_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    deleted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class LmsDocFolder(Base):
    """Папка раздела «Документы» (дерево через parent_id). Кому видна —
    lms_audience(object_type='doc_folder') у КОРНЕВОЙ папки; подпапки и
    документы наследуют адресацию корня."""
    __tablename__ = "lms_doc_folder"
    __table_args__ = (
        UniqueConstraint("source", "ext_id", name="uq_lms_doc_folder_ext"),
        Index("ix_lms_doc_folder_parent", "parent_id", "position"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    parent_id: Mapped[int | None] = mapped_column(ForeignKey("lms_doc_folder.id", ondelete="CASCADE"))
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    position: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    # Раздел: docs — «Документы», posm — «POSM», apk — «APK (Демо-ролики)»; своё дерево
    space: Mapped[str] = mapped_column(String(10), nullable=False, server_default="docs")
    # published | archived
    status: Mapped[str] = mapped_column(String(10), nullable=False, server_default="published")
    source: Mapped[str] = mapped_column(String(10), nullable=False, server_default="app")
    ext_id: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class LmsDocument(Base):
    """Документ: описание + текст + файл (pdf/doc/xls/картинка/видео) + обложка."""
    __tablename__ = "lms_document"
    __table_args__ = (
        UniqueConstraint("source", "ext_id", name="uq_lms_document_ext"),
        Index("ix_lms_document_folder", "folder_id", "position"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    folder_id: Mapped[int] = mapped_column(
        ForeignKey("lms_doc_folder.id", ondelete="CASCADE"), nullable=False
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    body: Mapped[str | None] = mapped_column(Text)
    file_id: Mapped[int | None] = mapped_column(ForeignKey("lms_file.id", ondelete="SET NULL"))
    cover_file_id: Mapped[int | None] = mapped_column(ForeignKey("lms_file.id", ondelete="SET NULL"))
    position: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    # published | draft | archived
    status: Mapped[str] = mapped_column(String(10), nullable=False, server_default="published")
    # Только сотрудникам (ДИ, реквизиты): промоутер не видит ни в папке, ни в поиске.
    staff_only: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    source: Mapped[str] = mapped_column(String(10), nullable=False, server_default="app")
    ext_id: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class LmsDocumentView(Base):
    """Кто открывал документ (для отчёта «ознакомлен»)."""
    __tablename__ = "lms_document_view"
    __table_args__ = (
        UniqueConstraint("document_id", "user_id", name="uq_lms_document_view"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    document_id: Mapped[int] = mapped_column(
        ForeignKey("lms_document.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    first_viewed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    last_viewed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    views: Mapped[int] = mapped_column(Integer, nullable=False, server_default="1")


class LmsGiftGroup(Base):
    """Группа подарков = одна карточка в каталоге с выбором варианта (форма:
    «Поло» → мужское/женское × размер). Картинка и описание — общие; лимит
    «не больше limit_qty штук за limit_months месяцев» на промоутера по всей группе."""
    __tablename__ = "lms_gift_group"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    image_file_id: Mapped[int | None] = mapped_column(ForeignKey("lms_file.id", ondelete="SET NULL"))
    limit_qty: Mapped[int | None] = mapped_column(Integer)
    limit_months: Mapped[int | None] = mapped_column(Integer)
    position: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class LmsBanner(Base):
    """Баннер на главной (карусель): картинка, необязательные заголовок/подзаголовок
    поверх и ссылка. Кому виден — lms_audience(object_type='banner')."""
    __tablename__ = "lms_banner"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)  # название в админке
    heading: Mapped[str | None] = mapped_column(String(255))
    subheading: Mapped[str | None] = mapped_column(String(255))
    image_file_id: Mapped[int | None] = mapped_column(ForeignKey("lms_file.id", ondelete="SET NULL"))
    link: Mapped[str | None] = mapped_column(Text)
    # Казахская версия: {"kk": {"heading", "subheading", "image_file_id"}}; пусто — русская
    i18n: Mapped[dict | None] = mapped_column(JSONB)
    position: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    # draft | published | archived
    status: Mapped[str] = mapped_column(String(10), nullable=False, server_default="draft")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class LmsQuizQuestion(Base):
    """Викторина дня: вопрос с вариантами на конкретный день (Алматы). Ведут
    контент-менеджеры, можно заранее. Верный ответ промоутеру не уходит, пока он
    не ответил. i18n: {"kk": {"question", "options": [...], "explanation"}}."""
    __tablename__ = "lms_quiz_question"
    __table_args__ = (Index("ix_lms_quiz_question_day", "day", "position"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    day: Mapped[date] = mapped_column(Date, nullable=False)
    position: Mapped[int] = mapped_column(SmallInteger, nullable=False, server_default="0")
    question: Mapped[str] = mapped_column(Text, nullable=False)
    options: Mapped[list] = mapped_column(JSONB, nullable=False)  # ["вариант", ...]
    correct: Mapped[int] = mapped_column(SmallInteger, nullable=False)  # индекс в options
    explanation: Mapped[str | None] = mapped_column(Text)
    points: Mapped[int] = mapped_column(SmallInteger, nullable=False, server_default="5")
    i18n: Mapped[dict | None] = mapped_column(JSONB)
    created_by_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class LmsQuizAnswer(Base):
    """Одна попытка на вопрос: строка создаётся при открытии вопроса (opened_at —
    старт таймера), ответ дописывается в неё же. Нет ответа в срок — неверно."""
    __tablename__ = "lms_quiz_answer"
    __table_args__ = (UniqueConstraint("question_id", "user_id", name="uq_lms_quiz_answer"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    question_id: Mapped[int] = mapped_column(
        ForeignKey("lms_quiz_question.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    opened_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    answered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    choice: Mapped[int | None] = mapped_column(SmallInteger)
    is_correct: Mapped[bool | None] = mapped_column(Boolean)


class LmsGift(Base):
    """Подарок в каталоге: цена в баллах, остаток (NULL = без ограничения).
    Кому виден — lms_audience(object_type='gift')."""
    __tablename__ = "lms_gift"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    image_file_id: Mapped[int | None] = mapped_column(ForeignKey("lms_file.id", ondelete="SET NULL"))
    price: Mapped[int] = mapped_column(Integer, nullable=False)
    stock: Mapped[int | None] = mapped_column(Integer)
    # Вариант внутри группы (форма: «Мужское · M»); без группы — обычный подарок
    group_id: Mapped[int | None] = mapped_column(ForeignKey("lms_gift_group.id", ondelete="SET NULL"))
    variant: Mapped[str | None] = mapped_column(String(80))
    position: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    # draft | published | archived
    status: Mapped[str] = mapped_column(String(10), nullable=False, server_default="draft")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class LmsGiftOrder(Base):
    """Заказ подарка. Баллы списываются при заказе (lms_points_tx reason='gift',
    ref_type='gift_order'); при отклонении/отмене возвращаются.
    status: new → approved → issued | rejected | cancelled."""
    __tablename__ = "lms_gift_order"
    __table_args__ = (
        Index("ix_lms_gift_order_status", "status", "created_at"),
        Index("ix_lms_gift_order_user", "user_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    gift_id: Mapped[int] = mapped_column(ForeignKey("lms_gift.id", ondelete="RESTRICT"), nullable=False)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    price: Mapped[int] = mapped_column(Integer, nullable=False)
    qty: Mapped[int] = mapped_column(Integer, nullable=False, server_default="1")
    # app | ekvio — перенесённая история (баллы по ней не списывались и не возвращаются)
    source: Mapped[str] = mapped_column(String(10), nullable=False, server_default="app")
    ext_id: Mapped[str | None] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(10), nullable=False, server_default="new")
    comment: Mapped[str | None] = mapped_column(Text)
    decided_by_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class PromoterShopTarget(Base):
    """«Витринный» план магазина на месяц — показывается ТОЛЬКО промоутеру
    (/promoter/me, «План магазина»), чтобы старались больше. Отчёты, выполнение
    KPI и бонус считаются по настоящему плану (shop_month_target).
    targets: {metric_key: число} по ключам схемы (ttl_tc, n600s, z9s, aiot, tws, pcpad)."""
    __tablename__ = "promoter_shop_target"
    __table_args__ = (UniqueConstraint("year_month", "shop_id", name="uq_promoter_shop_target"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    year_month: Mapped[str] = mapped_column(String(7), nullable=False)
    shop_id: Mapped[int] = mapped_column(ForeignKey("dim_shops.id", ondelete="CASCADE"), nullable=False)
    targets: Mapped[dict] = mapped_column(JSONB, nullable=False)
    note: Mapped[str | None] = mapped_column(Text)
    updated_by_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class PhoneCompare(Base):
    """Шпаргалка «наш смартфон vs конкуренты» (/promoter/compare): одна модель = столбец своего сегмента.
    specs: {ключ строки: текст} (ключи — app/api/phone_compare.SPEC_ROWS, прочие — как есть);
    prices: {"W44": "8+256: Sulpak … / Mechta …"} — цены по неделям, текстом."""
    __tablename__ = "phone_compare"
    __table_args__ = (UniqueConstraint("segment", "name", name="uq_phone_compare_segment_name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    # сегмент = лист таблицы (N Pro, N, Z9, …, PAD); seg_pos — порядок листов
    segment: Mapped[str] = mapped_column(String(50), nullable=False, server_default="N")
    seg_pos: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    is_ours: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    position: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="true")
    # модель по умолчанию на странице (одна): с ней открывается «1 на 1»
    featured: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    specs: Mapped[dict] = mapped_column(JSONB, nullable=False, server_default="{}")
    prices: Mapped[dict] = mapped_column(JSONB, nullable=False, server_default="{}")
    updated_by_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class PhoneSpecRow(Base):
    """Строка (характеристика) сравнения смартфонов — ведут на /app/compare.
    hint пусто — встроенное пояснение (frontend lib/specHints); better — для новых
    числовых строк в «1 на 1»: more — больше лучше, less — меньше лучше, "" — не
    сравнивать. active=false — скрыта."""
    __tablename__ = "phone_spec_row"

    key: Mapped[str] = mapped_column(String(50), primary_key=True)
    label: Mapped[str] = mapped_column(String(100), nullable=False)
    label_kk: Mapped[str | None] = mapped_column(String(100))
    hint: Mapped[str | None] = mapped_column(Text)
    hint_kk: Mapped[str | None] = mapped_column(Text)
    better: Mapped[str] = mapped_column(String(10), nullable=False, server_default="")
    position: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="true")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class PromoContest(Base):
    """Недельная мотивация промоутеров (05.11.2026 — «Kaspi Жума»): победители по %
    выполнения недельного плана магазина по показателю (metric: z9s | n600s | ttl_tc).
    prizes: {"<pool>": {"<группа>": [1 место ₸, 2 место ₸, 3 место ₸]}}; pool — канал
    (Evrika соревнуется вместе с Технодомом). Промоутер видит только свой магазин."""
    __tablename__ = "promo_contest"

    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    title_kk: Mapped[str | None] = mapped_column(String(200))
    starts_on: Mapped[date] = mapped_column(Date, nullable=False)
    ends_on: Mapped[date] = mapped_column(Date, nullable=False)
    show_until: Mapped[date] = mapped_column(Date, nullable=False)  # карточка висит до (итоги)
    week_key: Mapped[int] = mapped_column(Integer, nullable=False)  # неделя плана/факта
    metric: Mapped[str] = mapped_column(String(20), nullable=False)
    prizes: Mapped[dict] = mapped_column(JSONB, nullable=False, server_default="{}")
    source: Mapped[str | None] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class PromoContestTarget(Base):
    """План магазина в мотивации: группа (Group 1/2) и пул призов (канал)."""
    __tablename__ = "promo_contest_target"
    __table_args__ = (UniqueConstraint("contest_id", "shop_id", name="uq_promo_contest_shop"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    contest_id: Mapped[int] = mapped_column(ForeignKey("promo_contest.id", ondelete="CASCADE"), nullable=False)
    shop_id: Mapped[int] = mapped_column(ForeignKey("dim_shops.id", ondelete="CASCADE"), nullable=False)
    pool: Mapped[str] = mapped_column(String(20), nullable=False)
    grp: Mapped[str] = mapped_column(String(20), nullable=False)
    target: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False)


# ---------------------------------------------------------------------------
# ВИТРИНА — демо-телефоны в магазинах (app/api/showcase.py)
# ---------------------------------------------------------------------------


class ShowcaseCard(Base):
    """Карточка заставки на витринном телефоне: ролик, картинка, цена или акция.

    targets — кому показывать: {"channels": [...], "regions": [...], "cities": [...],
    "shop_ids": [...], "models": [...]}; пустой список = без ограничения, между
    признаками — И. Даты starts_on/ends_on включительно (Алматы), пусто = без срока.
    channel_prices — цена по сети, если отличается: {"MM": {"price": 1, "old_price": 2}}.
    """
    __tablename__ = "showcase_card"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # video | image | price | promo
    kind: Mapped[str] = mapped_column(String(10), nullable=False, server_default="promo")
    title: Mapped[str] = mapped_column(String(255), nullable=False)  # название в админке
    heading: Mapped[str | None] = mapped_column(String(255))
    body: Mapped[str | None] = mapped_column(Text)
    price: Mapped[int | None] = mapped_column(Integer)  # ₸
    old_price: Mapped[int | None] = mapped_column(Integer)  # ₸, зачёркнутая
    price_note: Mapped[str | None] = mapped_column(String(255))  # «Kaspi 0-0-12»
    channel_prices: Mapped[dict | None] = mapped_column(JSONB)
    file_id: Mapped[int | None] = mapped_column(ForeignKey("lms_file.id", ondelete="SET NULL"))
    duration_s: Mapped[int] = mapped_column(Integer, nullable=False, server_default="10")
    starts_on: Mapped[date | None] = mapped_column(Date)
    ends_on: Mapped[date | None] = mapped_column(Date)
    position: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    # draft | published | archived
    status: Mapped[str] = mapped_column(String(10), nullable=False, server_default="draft")
    targets: Mapped[dict] = mapped_column(JSONB, nullable=False, server_default="{}")
    # {"kk": {"heading", "body", "price_note"}} — пусто = русская
    i18n: Mapped[dict | None] = mapped_column(JSONB)
    # фон «Цены»/«Акции»: {"colors": ["#0B1D4F", "#5A2CA0"]} (1–3 цвета); картинка фоном — file_id
    bg: Mapped[dict | None] = mapped_column(JSONB)
    created_by_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class ShowcaseDevice(Base):
    """Витринный телефон: привязан к магазину QR-кодом, ходит на сервер по своему
    токену (в БД — только sha256). model — наше название модели (для адресации),
    android_model — что сообщил сам телефон (Build.MODEL)."""
    __tablename__ = "showcase_device"
    __table_args__ = (Index("ix_showcase_device_shop", "shop_id"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    shop_id: Mapped[int | None] = mapped_column(ForeignKey("dim_shops.id", ondelete="SET NULL"))
    model: Mapped[str | None] = mapped_column(String(100))
    android_model: Mapped[str | None] = mapped_column(String(100))
    manufacturer: Mapped[str | None] = mapped_column(String(100))
    app_version: Mapped[str | None] = mapped_column(String(30))
    label: Mapped[str | None] = mapped_column(String(100))  # «у кассы», «левый край»
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="true")
    registered_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_ip: Mapped[str | None] = mapped_column(String(64))
    battery: Mapped[int | None] = mapped_column(SmallInteger)
    charging: Mapped[bool | None] = mapped_column(Boolean)
    # последнее состояние от телефона: текущая карточка, скачанные файлы, место
    state: Mapped[dict | None] = mapped_column(JSONB)


class ShowcaseWall(Base):
    """«Стена» (с 0.5.0): несколько витринных телефонов в ряд показывают один ролик /
    картинку / бегущую строку — каждый свой кусок, по общим часам, будто один экран.
    device_ids — телефоны слева направо; gap_mm — зазор между экранами (рамки).
    kind: video | image | move (картинка проезжает, напр. машина) | text (бегущая строка) |
    numbers (номера для расстановки).
    style: {color, bg, size_pct — высота текста/картинки в % экрана, speed_mm_s, dir ltr|rtl, font}."""
    __tablename__ = "showcase_wall"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    device_ids: Mapped[list] = mapped_column(JSONB, nullable=False, server_default="[]")
    kind: Mapped[str] = mapped_column(String(10), nullable=False, server_default="numbers")
    file_id: Mapped[int | None] = mapped_column(ForeignKey("lms_file.id", ondelete="SET NULL"))
    text: Mapped[str | None] = mapped_column(Text)
    style: Mapped[dict | None] = mapped_column(JSONB)
    gap_mm: Mapped[int] = mapped_column(Integer, nullable=False, server_default="8")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class ShowcaseShow(Base):
    """Показы карточек на витрине: за день, по телефону и карточке (с 0.3.3).
    shows — сколько раз карточка выходила на экран, seconds — сколько секунд всего."""
    __tablename__ = "showcase_show"
    __table_args__ = (Index("ix_showcase_show_card_day", "card_id", "day"),)

    day: Mapped[date] = mapped_column(Date, primary_key=True)
    device_id: Mapped[int] = mapped_column(
        ForeignKey("showcase_device.id", ondelete="CASCADE"), primary_key=True)
    card_id: Mapped[int] = mapped_column(
        ForeignKey("showcase_card.id", ondelete="CASCADE"), primary_key=True)
    shows: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    seconds: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
