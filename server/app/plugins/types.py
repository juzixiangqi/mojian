from __future__ import annotations

import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable, Mapping

IssueResults = list[dict[str, Any]]
HookHandler = Callable[..., IssueResults | Awaitable[IssueResults] | None]


@dataclass(frozen=True)
class IssueTypeSpec:
    id: str
    label: str = ""
    default_severity: str = "warning"


@dataclass(frozen=True)
class Hook:
    kind: str
    plugin_id: str
    hook_id: str
    handler: HookHandler
    priority: int = 100


@dataclass(frozen=True)
class AnalysisContext:
    """分析检查钩子的只读上下文。"""

    book_id: int
    chapter: Mapping[str, Any]
    content: str
    chapter_no: int
    extraction: Mapping[str, Any]
    progress: Callable[[int, str], None] | None = None


@dataclass
class IssueDraft:
    """外部插件产出的 issue 草稿，由核心统一校验并落库。"""

    type: str
    severity: str
    start_offset: int
    end_offset: int
    excerpt: str
    message: str
    evidence: list[dict[str, Any]] = field(default_factory=list)


@dataclass(frozen=True)
class PluginContext:
    """传给插件 register(registry, ctx) 的运行时上下文。"""

    meta: Mapping[str, Any]
    config: Mapping[str, Any]
    plugin_dir: Path
    logger: logging.Logger


@dataclass(frozen=True)
class RetrievalContext:
    book_id: int
    query: str
    limit: int
    fts_top_k: int
    vector_top_k: int
    rrf_k: int
    max_chunks_per_chapter: int
    vector_enabled: bool
    source_results: tuple[list[dict[str, Any]], ...] = ()


@dataclass(frozen=True)
class ContentSavedEvent:
    chapter_id: int
    book_id: int
    content: str
    word_count: int
