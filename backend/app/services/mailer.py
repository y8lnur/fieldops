"""Отправка почты через SMTP (по умолчанию — Gmail, тот же аккаунт, что IMAP).

Небольшая обёртка над smtplib: STARTTLS, вложения, текст+HTML.
Учётка и отправитель берутся из settings (см. smtp_login / smtp_sender).
"""
from __future__ import annotations

import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid

from app.core.config import settings


class Attachment:
    """Файл-вложение письма."""

    def __init__(self, filename: str, content: bytes,
                 maintype: str = "application", subtype: str = "octet-stream"):
        self.filename = filename
        self.content = content
        self.maintype = maintype
        self.subtype = subtype


def send_email(
    to: list[str],
    subject: str,
    html: str,
    *,
    text: str | None = None,
    attachments: list[Attachment] | None = None,
    cc: list[str] | None = None,
    bcc: list[str] | None = None,
    from_name: str | None = None,
) -> None:
    """Отправляет одно письмо. Бросает исключение при сбое SMTP.

    to / cc / bcc — списки адресов (cc виден получателям, bcc — нет). html — тело;
    text — плейн-фолбэк (если нет, берётся заглушка). attachments — список Attachment.
    """
    user, password = settings.smtp_login
    sender = settings.smtp_sender
    if not user or not password or not sender:
        raise RuntimeError("SMTP не настроен: заданы smtp_user/smtp_password (или imap_*).")

    # домен для Message-ID из адреса отправителя (легитимнее, чем localhost)
    domain = sender.split("@")[-1] if "@" in sender else "localhost"
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = formataddr((from_name or "FieldOps", sender))
    msg["To"] = ", ".join(to)
    if cc:
        msg["Cc"] = ", ".join(cc)
    msg["Reply-To"] = sender
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid(domain=domain)
    msg.set_content(text or "Письмо в формате HTML. Откройте в почтовом клиенте с поддержкой HTML.")
    msg.add_alternative(html, subtype="html")

    for a in attachments or []:
        msg.add_attachment(a.content, maintype=a.maintype, subtype=a.subtype, filename=a.filename)

    recipients = list(to) + list(cc or []) + list(bcc or [])
    ctx = ssl.create_default_context()
    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=30) as s:
        s.ehlo()
        s.starttls(context=ctx)
        s.login(user, password)
        s.send_message(msg, from_addr=sender, to_addrs=recipients)


XLSX_MIME = ("application", "vnd.openxmlformats-officedocument.spreadsheetml.sheet")
