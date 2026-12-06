from __future__ import annotations

import importlib.util
import json
import logging
import os
import sys
from dataclasses import dataclass
from pathlib import Path
from types import MappingProxyType
from typing import Any

from .config import load_plugin_config
from .manifest import ManifestError, PluginManifest, load_manifest
from .migrations import PluginMigrationError, run_plugin_migrations
from .registry import PluginRegistry, plugin_registry
from .types import PluginContext

logger = logging.getLogger("mojian.plugins")

DEFAULT_PLUGINS_DIR = Path(__file__).resolve().parents[3] / "plugins"


@dataclass
class PluginStatus:
    id: str
    name: str
    version: str
    enabled: bool
    backend_loaded: bool = False
    frontend_entry: str | None = None
    error: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "version": self.version,
            "enabled": self.enabled,
            "backend_loaded": self.backend_loaded,
            "frontend_entry": self.frontend_entry,
            "error": self.error,
        }


class PluginManager:
    """扫描本地 plugins/<id>/ 目录并按 plugin.json 加载后端入口。"""

    def __init__(
        self,
        plugins_dir: Path | str | None = None,
        registry: PluginRegistry | None = None,
    ) -> None:
        self._plugins_dir = Path(
            plugins_dir or os.environ.get("MOJIAN_PLUGINS_DIR") or DEFAULT_PLUGINS_DIR
        )
        self._registry = registry or plugin_registry
        self._statuses: list[PluginStatus] = []
        self._loaded: set[str] = set()

    def load_all(self) -> list[PluginStatus]:
        self._statuses = []
        if not self._plugins_dir.exists():
            return []
        try:
            directories = sorted(
                (item for item in self._plugins_dir.iterdir() if item.is_dir()),
                key=lambda item: item.name,
            )
        except OSError as exc:  # pragma: no cover - 目录读取失败
            logger.warning("扫描插件目录失败：%s", exc)
            return []

        state = self._load_state()
        seen_ids: set[str] = set()
        for directory in directories:
            raw_id = _peek_id(directory)
            status = PluginStatus(
                id=raw_id or directory.name,
                name=directory.name,
                version="",
                enabled=False,
            )
            self._statuses.append(status)

            if raw_id and raw_id in seen_ids:
                status.error = f"重复的插件 id：{raw_id}（目录 {directory.name}）"
                logger.warning("插件未被加载：%s", status.error)
                continue

            try:
                manifest = load_manifest(directory)
            except (ManifestError, OSError, ValueError) as exc:
                status.error = str(exc)
                logger.warning("插件清单无效 directory=%s: %s", directory.name, exc)
                continue

            seen_ids.add(manifest.id)
            status.id = manifest.id
            status.name = manifest.name
            status.version = manifest.version
            status.frontend_entry = manifest.frontend_entry
            status.enabled = _effective_enabled(manifest, state)
            if not status.enabled:
                continue
            if manifest.id in self._loaded:
                status.backend_loaded = True
                continue

            try:
                run_plugin_migrations(manifest.id, manifest.migrations_dir)
                self._load_backend(manifest)
            except PluginMigrationError as exc:
                self._registry.remove_plugin(manifest.id)
                status.error = str(exc)
                logger.warning("插件迁移失败 id=%s: %s", manifest.id, exc)
                continue
            except Exception as exc:
                self._registry.remove_plugin(manifest.id)
                status.error = f"加载失败：{type(exc).__name__}: {exc}"
                logger.warning("插件加载失败 id=%s: %s", manifest.id, exc)
                continue

            self._loaded.add(manifest.id)
            status.backend_loaded = True
            logger.info("插件已加载：%s %s", manifest.id, manifest.version)
        return self._statuses

    def statuses(self) -> list[dict[str, Any]]:
        result = []
        for status in self._statuses:
            item = status.as_dict()
            item["last_error"] = self._registry.plugin_error(status.id)
            item["circuit_open"] = self._registry.is_open(status.id)
            if item["error"] is None and status.backend_loaded:
                item["error"] = item["last_error"]
            result.append(item)
        return result

    def routers(self) -> tuple[tuple[str, Any], ...]:
        return self._registry.routers()

    def _load_backend(self, manifest: PluginManifest) -> None:
        module_name = f"mojian_plugin_{manifest.id.replace('-', '_')}"
        spec = importlib.util.spec_from_file_location(module_name, manifest.backend_entry)
        if spec is None or spec.loader is None:
            raise ValueError(f"无法加载后端入口：{manifest.backend_entry}")
        module = importlib.util.module_from_spec(spec)
        sys.modules[module_name] = module
        try:
            spec.loader.exec_module(module)
            register = getattr(module, "register", None)
            if not callable(register):
                raise ValueError("backend entry 必须暴露 register(registry, ctx)")
            context = PluginContext(
                meta=MappingProxyType(manifest.raw),
                config=load_plugin_config(manifest.plugin_dir, manifest.config_defaults),
                plugin_dir=manifest.plugin_dir,
                logger=logging.getLogger(f"mojian.plugin.{manifest.id}"),
            )
            register(self._registry, context)
        except Exception:
            sys.modules.pop(module_name, None)
            raise

    def _load_state(self) -> dict[str, Any]:
        state_path = self._plugins_dir / ".state.json"
        if not state_path.exists():
            return {}
        try:
            data = json.loads(state_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("plugins/.state.json 无法解析，已忽略：%s", exc)
            return {}
        return data if isinstance(data, dict) else {}


def _peek_id(directory: Path) -> str | None:
    try:
        data = json.loads((directory / "plugin.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(data, dict):
        return None
    value = str(data.get("id") or "").strip()
    return value or None


def _effective_enabled(manifest: PluginManifest, state: dict[str, Any]) -> bool:
    disabled_env = {
        item.strip()
        for item in os.environ.get("MOJIAN_PLUGINS_DISABLED", "").split(",")
        if item.strip()
    }
    if manifest.id in disabled_env:
        return False
    override = state.get(manifest.id)
    if isinstance(override, dict) and "enabled" in override:
        return bool(override["enabled"])
    return manifest.enabled


plugin_manager = PluginManager()
