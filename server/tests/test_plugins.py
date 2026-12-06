from __future__ import annotations

import asyncio
import json
from pathlib import Path

from app.plugins.manager import PluginManager
from app.plugins.registry import ANALYSIS_CHECK, PluginRegistry
from app.plugins.types import AnalysisContext

REPO_PLUGINS = Path(__file__).resolve().parents[2] / "plugins"

DEMO_BACKEND = """
from app.plugins.types import IssueTypeSpec

def register(registry, ctx):
    registry.add_issue_type(IssueTypeSpec(id="demo.flag", label="演示"), plugin_id="demo")
    registry.add_hook("analysis.check", _check, plugin_id="demo", hook_id="demo")

def _check(context):
    return [{"type": "demo.flag", "severity": "info", "start_offset": 0,
             "end_offset": 1, "excerpt": "演", "message": "ok"}]
"""


def _context(content: str = "") -> AnalysisContext:
    return AnalysisContext(
        book_id=1, chapter={}, content=content, chapter_no=1, extraction={}
    )


def _write_plugin(
    root: Path,
    plugin_id: str,
    *,
    enabled: bool = True,
    backend_code: str = DEMO_BACKEND,
    manifest: dict | None = None,
) -> Path:
    directory = root / plugin_id
    (directory / "backend").mkdir(parents=True)
    (directory / "frontend").mkdir(parents=True)
    payload = manifest or {
        "id": plugin_id,
        "name": f"插件 {plugin_id}",
        "version": "0.1.0",
        "apiVersion": 1,
        "enabled": enabled,
        "backend": {"entry": "backend/plugin.py", "hooks": ["issue.types", "analysis.check"]},
        "frontend": {"entry": "frontend/index.tsx"},
    }
    (directory / "plugin.json").write_text(
        json.dumps(payload, ensure_ascii=False), encoding="utf-8"
    )
    (directory / "backend" / "plugin.py").write_text(backend_code, encoding="utf-8")
    (directory / "frontend" / "index.tsx").write_text(
        "export function register(ctx) { void ctx }\n", encoding="utf-8"
    )
    return directory


def test_discovers_and_loads_enabled_plugin(tmp_path):
    registry = PluginRegistry()
    _write_plugin(tmp_path, "demo")
    manager = PluginManager(plugins_dir=tmp_path, registry=registry)

    statuses = manager.load_all()
    assert len(statuses) == 1
    status = statuses[0]
    assert status.id == "demo"
    assert status.enabled is True
    assert status.backend_loaded is True
    assert status.frontend_entry == "frontend/index.tsx"
    assert status.error is None
    assert "demo.flag" in registry.issue_types()

    groups = asyncio.run(registry.invoke(ANALYSIS_CHECK, _context()))
    assert groups == [
        [
            {
                "type": "demo.flag",
                "severity": "info",
                "start_offset": 0,
                "end_offset": 1,
                "excerpt": "演",
                "message": "ok",
            }
        ]
    ]

    # 重复 load_all 不应重复注册
    again = manager.load_all()
    assert again[0].backend_loaded is True
    assert again[0].error is None


def test_disabled_plugin_is_not_loaded(tmp_path):
    registry = PluginRegistry()
    _write_plugin(tmp_path, "demo", enabled=False)
    manager = PluginManager(plugins_dir=tmp_path, registry=registry)

    statuses = manager.load_all()
    assert statuses[0].enabled is False
    assert statuses[0].backend_loaded is False
    assert "demo.flag" not in registry.issue_types()
    assert registry.hooks(ANALYSIS_CHECK) == ()


def test_bad_manifest_does_not_block_other_plugins(tmp_path):
    broken = tmp_path / "broken"
    broken.mkdir()
    (broken / "plugin.json").write_text("{ not json", encoding="utf-8")

    _write_plugin(tmp_path, "demo")
    manager = PluginManager(plugins_dir=tmp_path, registry=PluginRegistry())

    statuses = {status.id: status for status in manager.load_all()}
    assert statuses["broken"].backend_loaded is False
    assert "解析失败" in (statuses["broken"].error or "")
    assert statuses["demo"].backend_loaded is True


def test_duplicate_id_is_rejected(tmp_path):
    registry = PluginRegistry()
    _write_plugin(tmp_path, "demo")
    duplicate_manifest = {
        "id": "demo",
        "name": "重复插件",
        "version": "0.1.0",
        "apiVersion": 1,
        "enabled": True,
        "backend": {"entry": "backend/plugin.py"},
        "frontend": {"entry": "frontend/index.tsx"},
    }
    _write_plugin(tmp_path, "zzz", manifest=duplicate_manifest)

    statuses = PluginManager(plugins_dir=tmp_path, registry=registry).load_all()
    duplicated = [status for status in statuses if status.id == "demo"]
    assert len(duplicated) == 2
    assert sum(1 for status in duplicated if status.backend_loaded) == 1
    assert any("重复的插件 id" in (status.error or "") for status in duplicated)


def test_hook_exception_is_isolated(tmp_path):
    registry = PluginRegistry()
    backend = """
from app.plugins.types import IssueTypeSpec

def register(registry, ctx):
    registry.add_issue_type(IssueTypeSpec(id="boom.err"), plugin_id="boom")
    registry.add_hook("analysis.check", _raise, plugin_id="boom", hook_id="boom")
    registry.add_hook("analysis.check", _after, plugin_id="boom", hook_id="after", priority=200)

async def _raise(context):
    raise RuntimeError("boom")

def _after(context):
    return [{"type": "boom.err", "severity": "info", "start_offset": 0,
             "end_offset": 1, "excerpt": "续", "message": "仍然执行"}]
"""
    _write_plugin(tmp_path, "boom", backend_code=backend)
    manager = PluginManager(plugins_dir=tmp_path, registry=registry)
    assert manager.load_all()[0].backend_loaded is True

    groups = asyncio.run(registry.invoke(ANALYSIS_CHECK, _context()))
    assert len(groups) == 1
    assert groups[0][0]["message"] == "仍然执行"
    failures = registry.pop_failures()
    assert failures and failures[0]["plugin"] == "boom"
    assert "RuntimeError" in failures[0]["reason"]
    assert "analysis.check" in (registry.plugin_error("boom") or "")
    assert "RuntimeError" in (manager.statuses()[0]["error"] or "")


def test_sample_plugin_produces_long_paragraph_draft():
    registry = PluginRegistry()
    manager = PluginManager(plugins_dir=REPO_PLUGINS, registry=registry)
    statuses = manager.load_all()
    status = next(item for item in statuses if item.id == "sample-paragraph")
    assert status.enabled is True
    assert status.backend_loaded is True
    assert status.error is None
    assert "long_paragraph" in registry.issue_types()

    content = "短段落。\n" + "长" * 250
    groups = asyncio.run(registry.invoke(ANALYSIS_CHECK, _context(content)))
    drafts = [draft for group in groups for draft in group]
    assert len(drafts) == 1
    draft = drafts[0]
    assert draft.type == "long_paragraph"
    assert draft.severity == "info"
    assert draft.start_offset == 5
    assert draft.end_offset == 255
    assert "250 字" in draft.message


def test_plugins_endpoint_lists_sample_plugin(client):
    response = client.get("/api/plugins")
    assert response.status_code == 200
    data = response.json()
    item = next(item for item in data if item["id"] == "sample-paragraph")
    assert item["enabled"] is True
    assert item["backend_loaded"] is True
    assert item["frontend_entry"] == "frontend/index.tsx"
    assert item["error"] is None


def test_sample_plugin_issue_reaches_pipeline(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    def handler(system: str, user: str) -> dict:
        if "一致性校对" in system:
            return {"issues": []}
        return {
            "characters": [],
            "facts": [],
            "timeline": [],
            "relations": [],
            "foreshadow_candidates": [],
        }

    mock_llm(handler)
    book = create_book("插件管线")
    chapter = create_chapter(
        book["id"], "第一章", 1, "短段落。\n" + "长" * 250
    )
    job = analyze_chapter(chapter["id"])
    assert job["status"] == "done", job
    issues = client.get(f"/api/chapters/{chapter['id']}/issues").json()
    long_paragraphs = [item for item in issues if item["type"] == "long_paragraph"]
    assert len(long_paragraphs) == 1
    assert long_paragraphs[0]["severity"] == "info"
