from __future__ import annotations

from typing import Any

from .. import llm
from ..prompts import SETTINGS_ORGANIZER_SYSTEM

SETTING_TYPES = {"faction", "location", "item", "system", "other"}
MAX_ITEMS = 20
MAX_KEYS = 6
MAX_NAME_CHARS = 20


def _text(value: Any) -> str:
    return str(value or "").strip()


def normalize_setting_draft(raw: Any) -> dict | None:
    """把模型返回的条目收敛成设定库能接受的结构，非法类型回落到 other。"""
    if not isinstance(raw, dict):
        return None
    name = _text(raw.get("name"))
    if not name:
        return None
    if len(name) > MAX_NAME_CHARS:
        name = name[:MAX_NAME_CHARS]

    setting_type = _text(raw.get("type"))
    if setting_type not in SETTING_TYPES:
        setting_type = "other"

    keys: list[str] = []
    raw_keys = raw.get("keys")
    if isinstance(raw_keys, list):
        for key in raw_keys:
            value = _text(key)
            if value and value not in keys:
                keys.append(value)
            if len(keys) >= MAX_KEYS:
                break

    return {
        "name": name,
        "type": setting_type,
        "keys": keys,
        "content": _text(raw.get("content")),
    }


async def organize_settings(text: str) -> list[dict]:
    """调用模型把自由书写草稿整理成设定条目；只返回草稿，不直接写库。"""
    data = await llm.complete_json(SETTINGS_ORGANIZER_SYSTEM, f"【自由书写草稿】\n{text.strip()}")
    raw_items = data.get("items")
    if not isinstance(raw_items, list):
        return []

    items: list[dict] = []
    seen: set[str] = set()
    for raw in raw_items:
        item = normalize_setting_draft(raw)
        if item is None:
            continue
        dedupe_key = item["name"].replace(" ", "")
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)
        items.append(item)
        if len(items) >= MAX_ITEMS:
            break
    return items
