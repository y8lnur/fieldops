"""
Create or update an admin user. Admin видит все каналы и все регионы.

Usage:
    cd backend
    .\\.venv\\Scripts\\python.exe -m scripts.create_admin <email> <password> [<full_name>]

Если email уже существует — обновит пароль и роль.
"""
from __future__ import annotations

import sys
from pathlib import Path

from sqlalchemy import select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.auth.security import hash_password  # noqa: E402
from app.db.models import User, UserChannel, UserRegion  # noqa: E402
from app.db.session import SessionLocal  # noqa: E402
from scripts.seed_dims import CANONICAL_CHANNELS  # noqa: E402

ALL_REGIONS = [
    "South 1",
    "South 2",
    "North",
    "East/Center",
    "West",
    "KGZ",
    "RU",
    "Unknown",  # для авто-созданных магазинов которых нет в shop_map.xlsx
]


def upsert_admin(email: str, password: str, full_name: str | None = None) -> None:
    with SessionLocal() as session:
        user = session.execute(
            select(User).where(User.email == email)
        ).scalar_one_or_none()

        if user is None:
            user = User(
                email=email,
                password_hash=hash_password(password),
                full_name=full_name,
                role="admin",
                is_active=True,
            )
            session.add(user)
            session.flush()
            action = "created"
        else:
            user.password_hash = hash_password(password)
            user.role = "admin"
            user.is_active = True
            if full_name:
                user.full_name = full_name
            session.execute(
                UserChannel.__table__.delete().where(UserChannel.user_id == user.id)
            )
            session.execute(
                UserRegion.__table__.delete().where(UserRegion.user_id == user.id)
            )
            action = "updated"

        for ch in sorted(CANONICAL_CHANNELS):
            session.add(UserChannel(user_id=user.id, channel=ch))
        for r in ALL_REGIONS:
            session.add(UserRegion(user_id=user.id, region=r))
        session.commit()

        print(f"admin {action}: id={user.id}, email={user.email}")
        print(f"  channels: {sorted(CANONICAL_CHANNELS)}")
        print(f"  regions:  {ALL_REGIONS}")


def main() -> None:
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    email = sys.argv[1]
    password = sys.argv[2]
    full_name = sys.argv[3] if len(sys.argv) > 3 else None
    upsert_admin(email, password, full_name)


if __name__ == "__main__":
    main()
