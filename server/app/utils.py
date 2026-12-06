from __future__ import annotations

from datetime import datetime, timezone


def now_iso() -> str:
    """统一时间戳：UTC ISO-8601，秒级精度。"""
    return datetime.now(timezone.utc).isoformat(timespec="seconds")
