from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping

from .constants import ALLOWED_HOOKS

PLUGIN_API_VERSION = 1
ID_PATTERN = re.compile(r"^[a-z][a-z0-9-]{2,39}$")
VERSION_PATTERN = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$")


class ManifestError(ValueError):
    """plugin.json 缺失或字段不合法。"""


@dataclass(frozen=True)
class PluginManifest:
    id: str
    name: str
    version: str
    api_version: int
    enabled: bool
    order: int
    raw: Mapping[str, Any]
    plugin_dir: Path
    backend_entry: Path
    frontend_entry: str | None
    hooks: tuple[str, ...]
    config_defaults: Mapping[str, Any]
    migrations_dir: Path | None = None


def load_manifest(plugin_dir: Path) -> PluginManifest:
    manifest_path = plugin_dir / "plugin.json"
    if not manifest_path.exists():
        raise ManifestError("缺少 plugin.json")
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ManifestError(f"plugin.json 解析失败：{exc.msg}（第 {exc.lineno} 行）") from exc
    if not isinstance(raw, dict):
        raise ManifestError("plugin.json 顶层必须是对象")

    plugin_id = str(raw.get("id") or "").strip()
    if not ID_PATTERN.match(plugin_id):
        raise ManifestError(f"id 不合法：{plugin_id!r}")
    if plugin_dir.name != plugin_id:
        raise ManifestError(f"目录名 {plugin_dir.name} 与 id {plugin_id} 不一致")

    name = str(raw.get("name") or "").strip()
    if not name:
        raise ManifestError("缺少 name")
    version = str(raw.get("version") or "").strip()
    if not VERSION_PATTERN.match(version):
        raise ManifestError(f"version 不是语义化版本：{version!r}")

    raw_api_version = raw.get("apiVersion", raw.get("api_version"))
    if raw_api_version is None:
        raise ManifestError("缺少 apiVersion")
    try:
        api_version = int(raw_api_version)
    except (TypeError, ValueError) as exc:
        raise ManifestError(f"apiVersion 不合法：{raw_api_version!r}") from exc
    if api_version != PLUGIN_API_VERSION:
        raise ManifestError(
            f"apiVersion={api_version} 与核心 {PLUGIN_API_VERSION} 不兼容"
        )

    backend = raw.get("backend") or {}
    if not isinstance(backend, dict):
        raise ManifestError("backend 必须是对象")
    backend_entry_raw = str(backend.get("entry") or "").strip()
    if not backend_entry_raw:
        raise ManifestError("缺少 backend.entry")
    backend_entry = _resolve_path(plugin_dir, backend_entry_raw)
    if not backend_entry.is_file():
        raise ManifestError(f"backend.entry 不存在：{backend_entry_raw}")

    frontend = raw.get("frontend") or {}
    if not isinstance(frontend, dict):
        raise ManifestError("frontend 必须是对象")
    frontend_entry_raw = str(frontend.get("entry") or "").strip()
    if frontend_entry_raw:
        _resolve_path(plugin_dir, frontend_entry_raw)

    config = raw.get("config") or {}
    if not isinstance(config, dict):
        raise ManifestError("config 必须是对象")
    defaults = config.get("defaults") or {}
    if not isinstance(defaults, dict):
        raise ManifestError("config.defaults 必须是对象")

    hooks = tuple(
        str(item).strip() for item in (backend.get("hooks") or ()) if str(item).strip()
    )
    unknown_hooks = sorted({hook for hook in hooks if hook not in ALLOWED_HOOKS})
    if unknown_hooks:
        raise ManifestError(
            "未知 hook：" + "、".join(unknown_hooks) + "（不在设计文档允许列表内）"
        )

    migrations_raw = str(backend.get("migrations") or "").strip()
    if migrations_raw:
        migrations_dir = _resolve_path(plugin_dir, migrations_raw)
        if not migrations_dir.is_dir():
            raise ManifestError(f"backend.migrations 不是目录：{migrations_raw}")
    else:
        default_dir = plugin_dir / "migrations"
        migrations_dir = default_dir if default_dir.is_dir() else None

    return PluginManifest(
        id=plugin_id,
        name=name,
        version=version,
        api_version=api_version,
        enabled=bool(raw.get("enabled", True)),
        order=int(raw.get("order", 100)),
        raw=raw,
        plugin_dir=plugin_dir,
        backend_entry=backend_entry,
        frontend_entry=frontend_entry_raw or None,
        hooks=hooks,
        config_defaults=dict(defaults),
        migrations_dir=migrations_dir,
    )


def _resolve_path(plugin_dir: Path, relative: str) -> Path:
    base = plugin_dir.resolve()
    candidate = (base / relative).resolve()
    if candidate != base and base not in candidate.parents:
        raise ManifestError(f"入口路径越界：{relative}")
    return candidate
