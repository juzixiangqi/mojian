from __future__ import annotations

import asyncio
import json

from fastapi import FastAPI
from fastapi.testclient import TestClient as MiniClient

from app.plugins.manager import PluginManager
from app.plugins.registry import (
    ANALYSIS_CHECK,
    CONTENT_SAVED,
    RETRIEVAL_RERANK,
    RETRIEVAL_SOURCE,
    PluginRegistry,
    plugin_registry,
)
from app.plugins.types import AnalysisContext, ContentSavedEvent, RetrievalContext

ROUTER_PLUGIN = """
from fastapi import APIRouter

def register(registry, ctx):
    router = APIRouter()

    @router.get("/ping")
    def ping():
        return {"plugin": ctx.meta["id"], "ok": True}

    registry.add_router(router, plugin_id=ctx.meta["id"])
"""


def _retrieval_context() -> RetrievalContext:
    return RetrievalContext(
        book_id=1,
        query="q",
        limit=8,
        fts_top_k=8,
        vector_top_k=8,
        rrf_k=60,
        max_chunks_per_chapter=4,
        vector_enabled=True,
    )


def test_core_llm_provider_is_resolved_from_registry():
    from app import llm

    factory = plugin_registry.resolve_llm_provider("openai-compatible")
    assert factory is llm.LLMClient
    assert isinstance(llm.get_llm(), llm.LLMClient)


def test_plugin_can_register_llm_provider():
    registry = PluginRegistry()
    registry.add_llm_provider("mock", lambda config: "mock-client", plugin_id="demo")
    assert registry.resolve_llm_provider("mock")("cfg") == "mock-client"
    assert registry.resolve_llm_provider("missing") is None
    try:
        registry.add_llm_provider("mock", lambda config: None, plugin_id="demo")
    except ValueError as exc:
        assert "重复注册" in str(exc)
    else:  # pragma: no cover
        raise AssertionError("重复 provider 应报错")


def test_core_retrieval_sources_and_rerankers_registered():
    sources = [
        hook.hook_id
        for hook in plugin_registry.hooks(RETRIEVAL_SOURCE)
        if hook.plugin_id == "core"
    ]
    reranks = [
        hook.hook_id
        for hook in plugin_registry.hooks(RETRIEVAL_RERANK)
        if hook.plugin_id == "core"
    ]
    assert sources == ["fts", "vector"]
    assert reranks == ["rrf", "diversify"]


def test_external_retrieval_source_and_rerank_participate():
    registry = PluginRegistry()

    def source(context):
        return [{"chunk_id": 9, "chapter_id": 1, "seq": 0, "text": "外部"}]

    def rerank(context, hits):
        return [dict(hit, touched=True) for hit in hits]

    registry.add_hook(RETRIEVAL_SOURCE, source, plugin_id="demo", hook_id="extra")
    registry.add_hook(RETRIEVAL_RERANK, rerank, plugin_id="demo", hook_id="extra")
    groups = asyncio.run(registry.invoke(RETRIEVAL_SOURCE, _retrieval_context()))
    assert len(groups) == 1
    flat = [hit for group in groups for hit in group]
    result = asyncio.run(registry.transform(RETRIEVAL_RERANK, flat, _retrieval_context()))
    assert result == [{"chunk_id": 9, "chapter_id": 1, "seq": 0, "text": "外部", "touched": True}]


def test_core_content_saved_hook_and_external_isolation():
    core_hooks = [
        hook.hook_id
        for hook in plugin_registry.hooks(CONTENT_SAVED)
        if hook.plugin_id == "core"
    ]
    assert core_hooks == ["reindex"]

    registry = PluginRegistry()

    async def broken(event):
        raise RuntimeError("saved hook boom")

    registry.add_hook(CONTENT_SAVED, broken, plugin_id="demo", hook_id="broken")
    event = ContentSavedEvent(chapter_id=1, book_id=1, content="x", word_count=1)
    asyncio.run(registry.invoke(CONTENT_SAVED, event))
    assert "RuntimeError" in (registry.plugin_error("demo") or "")


def test_save_rebuilds_chunks_fts_and_vectors(client, create_book, create_chapter):
    from app import db

    book = create_book("索引副作用")
    chapter = create_chapter(book["id"], "第一章", 1, "灯塔在雾里亮起。")
    response = client.put(
        f"/api/chapters/{chapter['id']}/content",
        json={"content": "灯塔在雾里亮起。\n\n潮水声很轻。"},
    )
    assert response.status_code == 200
    chunks = db.query_all("SELECT * FROM chunks WHERE chapter_id = ?", (chapter["id"],))
    assert chunks
    hits = db.query_all(
        "SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH ?", ("灯塔",)
    )
    assert hits
    assert db.query_one("SELECT COUNT(1) AS c FROM chunks_vec")["c"] >= 1


def test_job_dispatch_uses_registered_job_type(client, monkeypatch):
    from app import db, jobs

    async def fake_run_analysis(target_id: int, progress):
        progress(50, "半程")
        return {"target": target_id}

    monkeypatch.setattr(jobs, "run_analysis", fake_run_analysis)
    job_id = db.execute(
        """INSERT INTO jobs(type, target_id, status, progress, message, result, created_at, updated_at)
           VALUES('analyze', 42, 'queued', 0, '', '', '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00')"""
    )
    asyncio.run(jobs.job_queue._run_job(job_id))
    row = db.query_one("SELECT status, message, result FROM jobs WHERE id = ?", (job_id,))
    assert row["status"] == "done"
    assert row["message"] == "分析完成"
    assert json.loads(row["result"]) == {"target": 42}

    unknown_id = db.execute(
        """INSERT INTO jobs(type, target_id, status, progress, message, result, created_at, updated_at)
           VALUES('unknown', 1, 'queued', 0, '', '', '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00')"""
    )
    asyncio.run(jobs.job_queue._run_job(unknown_id))
    unknown = db.query_one("SELECT status, message FROM jobs WHERE id = ?", (unknown_id,))
    assert unknown["status"] == "error"
    assert unknown["message"] == "ValueError: 未知任务类型: unknown"


def test_plugin_router_is_mounted(tmp_path):
    directory = tmp_path / "router-demo"
    (directory / "backend").mkdir(parents=True)
    (directory / "frontend").mkdir(parents=True)
    (directory / "plugin.json").write_text(
        json.dumps(
            {
                "id": "router-demo",
                "name": "路由演示",
                "version": "0.1.0",
                "apiVersion": 1,
                "enabled": True,
                "backend": {"entry": "backend/plugin.py"},
                "frontend": {"entry": "frontend/index.tsx"},
            }
        ),
        encoding="utf-8",
    )
    (directory / "backend" / "plugin.py").write_text(ROUTER_PLUGIN, encoding="utf-8")
    (directory / "frontend" / "index.tsx").write_text("export function register(ctx) {}\n")

    manager = PluginManager(plugins_dir=tmp_path, registry=PluginRegistry())
    statuses = manager.load_all()
    assert statuses[0].backend_loaded is True

    app = FastAPI()
    for plugin_id, plugin_router in manager.routers():
        app.include_router(plugin_router, prefix=f"/api/plugins/{plugin_id}")
    response = MiniClient(app).get("/api/plugins/router-demo/ping")
    assert response.status_code == 200
    assert response.json() == {"plugin": "router-demo", "ok": True}


def test_analysis_context_still_uses_registry():
    registry = PluginRegistry()

    def hook(context: AnalysisContext):
        return [{"type": "demo.flag"}]

    registry.add_hook(ANALYSIS_CHECK, hook, plugin_id="demo", hook_id="demo")
    context = AnalysisContext(book_id=1, chapter={}, content="", chapter_no=1, extraction={})
    groups = asyncio.run(registry.invoke(ANALYSIS_CHECK, context))
    assert groups == [[{"type": "demo.flag"}]]
