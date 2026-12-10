from pydantic import BaseModel, ConfigDict, Field


class LoginRequest(BaseModel):
    # login = email или phone. Сохраняем поле "email" в схеме для
    # обратной совместимости со старыми фронтами, но принимаем и phone.
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=1, max_length=200)


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    email: str | None
    phone: str | None = None
    full_name: str | None
    role: str
    is_active: bool
    channels: list[str] = []
    regions: list[str] = []
    cities: list[str] = []
    can_edit_promoter_status: bool = False
    can_edit_ihs: bool = False
    can_manage_promoters: bool = False
    can_fill_ba_report: bool = False
    can_edit_ir_outlets: bool = False
    can_view_kpi_achievement: bool = False
    can_manage_content: bool = False
    can_manage_posm: bool = False
    can_manage_docs: bool = False
    limited_access: bool = False
    can_review_checkins: bool = False
    position: str | None = None
    checkin_regions: str | None = None
    ba_city: str | None = None
    avatar_url: str | None = None


class UserCreate(BaseModel):
    email: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=32)
    password: str = Field(min_length=8, max_length=200)
    full_name: str | None = None
    role: str = Field(pattern="^(admin|manager|promoter)$")
    channels: list[str] = []
    regions: list[str] = []
    cities: list[str] = []
    can_edit_promoter_status: bool = False
    can_edit_ihs: bool = False
    can_manage_promoters: bool = False
    can_fill_ba_report: bool = False
    can_edit_ir_outlets: bool = False
    can_view_kpi_achievement: bool = False
    can_manage_content: bool = False
    can_manage_posm: bool = False
    can_manage_docs: bool = False
    limited_access: bool = False
    can_review_checkins: bool = False
    position: str | None = Field(default=None, pattern="^(RM|BA|TRAINER|KAM)$")
    checkin_regions: str | None = None
    ba_city: str | None = None


class UserUpdate(BaseModel):
    full_name: str | None = None
    role: str | None = Field(default=None, pattern="^(admin|manager|promoter)$")
    channels: list[str] | None = None
    regions: list[str] | None = None
    cities: list[str] | None = None
    is_active: bool | None = None
    can_edit_promoter_status: bool | None = None
    can_edit_ihs: bool | None = None
    can_manage_promoters: bool | None = None
    can_fill_ba_report: bool | None = None
    can_edit_ir_outlets: bool | None = None
    can_view_kpi_achievement: bool | None = None
    can_manage_content: bool | None = None
    can_manage_posm: bool | None = None
    can_manage_docs: bool | None = None
    limited_access: bool | None = None
    can_review_checkins: bool | None = None
    position: str | None = Field(default=None, pattern="^(RM|BA|TRAINER|KAM|NONE)$")
    checkin_regions: str | None = None
    ba_city: str | None = None


class PasswordReset(BaseModel):
    password: str = Field(min_length=8, max_length=200)
