from __future__ import annotations

from datetime import datetime, timedelta, timezone


def now_iso() -> str:
    """统一时间戳：UTC ISO-8601，秒级精度。"""
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def now_iso_after(previous: str | None = None) -> str:
    """微秒级时间戳，且严格晚于 previous，保证连续保存可区分版本。"""
    now = datetime.now(timezone.utc)
    if previous:
        try:
            parsed = datetime.fromisoformat(previous)
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            if now <= parsed:
                now = parsed + timedelta(microseconds=1)
        except ValueError:
            pass
    return now.isoformat(timespec="microseconds")
