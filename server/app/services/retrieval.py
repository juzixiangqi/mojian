from __future__ import annotations

import asyncio
from dataclasses import replace
from typing import Any

from ..config import get_settings
from ..plugins.registry import RETRIEVAL_RERANK, RETRIEVAL_SOURCE, plugin_registry
from ..plugins.types import RetrievalContext
from . import indexer, vectors


def hybrid_search(book_id: int, question: str, final_k: int | None = None) -> list[dict[str, Any]]:
    """FTS5 + 向量检索，RRF 融合后做去重与章节多样性限制。"""
    settings = get_settings()
    retrieval = settings.retrieval
    context = RetrievalContext(
        book_id=book_id,
        query=question,
        limit=final_k or settings.query_top_k,
        fts_top_k=retrieval.fts_top_k,
        vector_top_k=retrieval.vector_top_k,
        rrf_k=retrieval.rrf_k,
        max_chunks_per_chapter=retrieval.max_chunks_per_chapter,
        vector_enabled=vectors.is_enabled(),
    )
    return asyncio.run(_hybrid_search_async(context))


async def _hybrid_search_async(context: RetrievalContext) -> list[dict[str, Any]]:
    groups = await plugin_registry.invoke(RETRIEVAL_SOURCE, context)
    source_results = tuple(list(group or []) for group in groups)
    context = replace(context, source_results=source_results)
    flat = [hit for group in source_results for hit in group]
    return await plugin_registry.transform(RETRIEVAL_RERANK, flat, context)


def _fts_source(context: RetrievalContext) -> list[dict[str, Any]]:
    return indexer.search_chunks(context.book_id, context.query, context.fts_top_k)


def _vector_source(context: RetrievalContext) -> list[dict[str, Any]]:
    if not context.vector_enabled:
        return []
    # 先检索一次（必要时会按模型维度建表）；随后补齐缺失向量并重检，
    # 这样历史数据、维度变化都能在首次查询时自动回填。
    hits = vectors.search_vectors(context.book_id, context.query, context.vector_top_k)
    if vectors.ensure_book_indexed(context.book_id):
        hits = vectors.search_vectors(context.book_id, context.query, context.vector_top_k)
    return hits


def _rrf_rerank(context: RetrievalContext, hits: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not context.vector_enabled:
        return list(context.source_results[0]) if context.source_results else []
    lists = [list(group) for group in context.source_results if group]
    if not lists:
        return []
    return _rrf_lists(lists, context.rrf_k)


def _diversify_rerank(
    context: RetrievalContext, hits: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    if not context.vector_enabled:
        return list(hits)[: context.limit]
    return diversify(list(hits), context.limit, context.max_chunks_per_chapter)


def _rrf_lists(lists: list[list[dict[str, Any]]], k: int) -> list[dict[str, Any]]:
    scores: dict[int, float] = {}
    payload: dict[int, dict[str, Any]] = {}
    for hits in lists:
        for rank, hit in enumerate(hits, start=1):
            chunk_id = int(hit["chunk_id"])
            scores[chunk_id] = scores.get(chunk_id, 0.0) + 1.0 / (k + rank)
            payload.setdefault(chunk_id, hit)
    ordered = sorted(scores.items(), key=lambda item: (-item[1], item[0]))
    return [{**payload[chunk_id], "rrf_score": score} for chunk_id, score in ordered]


def rrf_fuse(
    fts_hits: list[dict[str, Any]],
    vector_hits: list[dict[str, Any]],
    k: int = 60,
) -> list[dict[str, Any]]:
    """Reciprocal Rank Fusion：score = Σ 1 / (k + rank)。"""
    return _rrf_lists([fts_hits, vector_hits], k)


def diversify(
    hits: list[dict[str, Any]], limit: int, max_per_chapter: int
) -> list[dict[str, Any]]:
    """去掉重复文本，并限制单章片段数量，避免同一章占满上下文。"""
    seen: set[str] = set()
    per_chapter: dict[int, int] = {}
    results: list[dict[str, Any]] = []
    for hit in hits:
        key = "".join(str(hit.get("text") or "").split())[:120]
        if key and key in seen:
            continue
        chapter_id = int(hit["chapter_id"])
        if per_chapter.get(chapter_id, 0) >= max_per_chapter:
            continue
        if key:
            seen.add(key)
        per_chapter[chapter_id] = per_chapter.get(chapter_id, 0) + 1
        results.append(hit)
        if len(results) >= limit:
            break
    return results


plugin_registry.add_hook(
    RETRIEVAL_SOURCE, _fts_source, plugin_id="core", hook_id="fts", priority=10
)
plugin_registry.add_hook(
    RETRIEVAL_SOURCE, _vector_source, plugin_id="core", hook_id="vector", priority=20
)
plugin_registry.add_hook(
    RETRIEVAL_RERANK, _rrf_rerank, plugin_id="core", hook_id="rrf", priority=10
)
plugin_registry.add_hook(
    RETRIEVAL_RERANK, _diversify_rerank, plugin_id="core", hook_id="diversify", priority=20
)
