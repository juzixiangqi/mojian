from __future__ import annotations

import os
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import yaml

BASE_DIR = Path(__file__).resolve().parent.parent


@dataclass
class LLMSettings:
    provider: str = "openai-compatible"
    base_url: str = "https://api.openai.com/v1"
    api_key: str = ""
    model: str = "gpt-4o-mini"
    temperature: float = 0.2
    timeout: float = 120.0
    max_concurrency: int = 3
    json_mode: bool = True


@dataclass
class RetrievalSettings:
    vector_enabled: bool = False
    embedding_model: str = "BAAI/bge-small-zh-v1.5"
    fts_top_k: int = 12
    vector_top_k: int = 12
    rrf_k: int = 60
    max_chunks_per_chapter: int = 3
    vector_max_distance: float | None = 1.2


@dataclass
class PluginsSettings:
    hook_timeouts: dict[str, float] = field(default_factory=dict)
    breaker_threshold: int = 3
    breaker_cooldown_seconds: float = 60.0


@dataclass
class AppSettings:
    db_path: str = "data/moJian.db"
    host: str = "127.0.0.1"
    port: int = 8600
    max_chunk_chars: int = 500
    chunk_overlap: int = 50
    query_top_k: int = 8
    llm: LLMSettings = field(default_factory=LLMSettings)
    retrieval: RetrievalSettings = field(default_factory=RetrievalSettings)
    plugins: PluginsSettings = field(default_factory=PluginsSettings)


def _resolve_path(value: str) -> str:
    path = Path(value)
    if not path.is_absolute():
        path = BASE_DIR / path
    return str(path)


@lru_cache(maxsize=1)
def get_settings() -> AppSettings:
    """读取 config.yaml（可用 MOJIAN_CONFIG 覆盖路径，MOJIAN_DB_PATH 覆盖数据库路径）。"""
    config_path = Path(os.environ.get("MOJIAN_CONFIG", str(BASE_DIR / "config.yaml")))
    raw: dict = {}
    if config_path.exists():
        loaded = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        if isinstance(loaded, dict):
            raw = loaded
    app_raw = raw.get("app") or {}
    llm_raw = raw.get("llm") or {}
    retrieval_raw = raw.get("retrieval") or {}
    plugins_raw = raw.get("plugins") or {}

    llm = LLMSettings(
        provider=str(llm_raw.get("provider") or "openai-compatible"),
        base_url=str(llm_raw.get("base_url") or "https://api.openai.com/v1"),
        api_key=str(llm_raw.get("api_key") or ""),
        model=str(llm_raw.get("model") or "gpt-4o-mini"),
        temperature=float(llm_raw.get("temperature", 0.2)),
        timeout=float(llm_raw.get("timeout", 120)),
        max_concurrency=max(1, int(llm_raw.get("max_concurrency", 3))),
        json_mode=bool(llm_raw.get("json_mode", True)),
    )
    db_path = os.environ.get("MOJIAN_DB_PATH") or str(app_raw.get("db_path") or "data/moJian.db")

    max_distance_raw = retrieval_raw.get("vector_max_distance", 1.2)
    retrieval = RetrievalSettings(
        vector_enabled=bool(retrieval_raw.get("vector_enabled", False)),
        embedding_model=str(retrieval_raw.get("embedding_model") or "BAAI/bge-small-zh-v1.5"),
        fts_top_k=max(1, int(retrieval_raw.get("fts_top_k", 12))),
        vector_top_k=max(1, int(retrieval_raw.get("vector_top_k", 12))),
        rrf_k=max(1, int(retrieval_raw.get("rrf_k", 60))),
        max_chunks_per_chapter=max(1, int(retrieval_raw.get("max_chunks_per_chapter", 3))),
        vector_max_distance=None if max_distance_raw is None else float(max_distance_raw),
    )

    plugins = PluginsSettings(
        hook_timeouts={
            str(name): min(20.0, max(3.0, float(seconds)))
            for name, seconds in (plugins_raw.get("hook_timeouts") or {}).items()
        },
        breaker_threshold=max(1, int(plugins_raw.get("breaker_threshold", 3))),
        breaker_cooldown_seconds=max(
            1.0, float(plugins_raw.get("breaker_cooldown_seconds", 60))
        ),
    )

    return AppSettings(
        db_path=_resolve_path(db_path),
        host=str(app_raw.get("host") or "127.0.0.1"),
        port=int(app_raw.get("port", 8600)),
        max_chunk_chars=max(100, int(app_raw.get("max_chunk_chars", 500))),
        chunk_overlap=max(0, int(app_raw.get("chunk_overlap", 50))),
        query_top_k=max(1, int(app_raw.get("query_top_k", 8))),
        llm=llm,
        retrieval=retrieval,
        plugins=plugins,
    )
