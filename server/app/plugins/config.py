from __future__ import annotations

from pathlib import Path
from types import MappingProxyType
from typing import Any, Mapping

import yaml


def load_plugin_config(plugin_dir: Path, defaults: Mapping[str, Any]) -> Mapping[str, Any]:
    """插件配置：manifest defaults ← plugins/<id>/config.yaml。"""
    config: dict[str, Any] = dict(defaults or {})
    config_path = plugin_dir / "config.yaml"
    if config_path.exists():
        data = yaml.safe_load(config_path.read_text(encoding="utf-8")) or {}
        if not isinstance(data, dict):
            raise ValueError("config.yaml 顶层必须是对象")
        config.update(data)
    return MappingProxyType(config)
