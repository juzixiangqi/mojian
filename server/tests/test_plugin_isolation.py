from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path

import pytest

from app.plugins.manager import PluginManager
from app.plugins.registry import ANALYSIS_CHECK, PluginRegistry
from app.plugins.types import AnalysisContext


def _context() -> AnalysisContext:
    return AnalysisContext(book_id=1, chapter={}, content="", chapter_no=1, extraction={})


def test_slow_sync_hook_does_not_block_event_loop():
    registry = PluginRegistry(timeouts={"analysis.check": 5})

    def slow(context):
        time.sleep(0.25)
        return [{"slow": True}]

    registry.add_hook(ANALYSIS_CHECK, slow, plugin_id="demo", hook_id="slow")

    async def scenario():
        ticked = asyncio.Event()

        async def ticker():
            await asyncio.sleep(0.05)
            ticked.set()

        task = asyncio.create_task(ticker())
        groups = await registry.invoke(ANALYSIS_CHECK, _context())
        await task
        return ticked.is_set(), groups

    ticked, groups = asyncio.run(scenario())
    assert ticked is True
    assert groups == [[{"slow": True}]]


def test_timeout_is_isolated_to_one_hook():
    registry = PluginRegistry(
        timeouts={"analysis.check": 0.1}, breaker_threshold=5
    )

    async def slow(context):
        await asyncio.sleep(0.6)
        return [{"slow": True}]

    def fast(context):
        return [{"fast": True}]

    registry.add_hook(
        ANALYSIS_CHECK, slow, plugin_id="demo", hook_id="slow", priority=10
    )
    registry.add_hook(
        ANALYSIS_CHECK, fast, plugin_id="other", hook_id="fast", priority=20
    )

    started = time.monotonic()
    groups = asyncio.run(registry.invoke(ANALYSIS_CHECK, _context()))
    elapsed = time.monotonic() - started

    assert groups == [[{"fast": True}]]
    assert elapsed < 0.5
    failures = registry.pop_failures()
    assert len(failures) == 1
    assert failures[0]["plugin"] == "demo"
    assert "超时" in failures[0]["reason"]
    assert "超时" in (registry.plugin_error("demo") or "")


def test_consecutive_failures_open_breaker_and_get_exposed(tmp_path: Path):
    registry = PluginRegistry(breaker_threshold=2, breaker_cooldown=10)
    _write_plugin(
        tmp_path,
        "boom",
        hooks=["analysis.check"],
        backend="""
def register(registry, ctx):
    registry.add_hook("analysis.check", _fail, plugin_id="boom", hook_id="fail")

def _fail(context):
    raise RuntimeError("boom")
""",
    )
    manager = PluginManager(plugins_dir=tmp_path, registry=registry)
    statuses = manager.load_all()
    assert statuses[0].backend_loaded is True

    for _ in range(2):
        groups = asyncio.run(registry.invoke(ANALYSIS_CHECK, _context()))
        assert groups == []
    assert registry.is_open("boom") is True

    calls_before = registry.pop_failures()
    assert len(calls_before) == 2
    # 熔断期间不再执行
    assert asyncio.run(registry.invoke(ANALYSIS_CHECK, _context())) == []

    listed = manager.statuses()
    assert listed[0]["circuit_open"] is True
    assert "RuntimeError" in (listed[0]["last_error"] or "")
    assert "Traceback" not in (listed[0]["last_error"] or "")


def test_breaker_half_open_recovers_after_cooldown():
    registry = PluginRegistry(breaker_threshold=1, breaker_cooldown=0.1)
    state = {"fail": True, "calls": 0}

    def flaky(context):
        state["calls"] += 1
        if state["fail"]:
            raise RuntimeError("still broken")
        return [{"recovered": True}]

    registry.add_hook(ANALYSIS_CHECK, flaky, plugin_id="demo", hook_id="flaky")
    assert asyncio.run(registry.invoke(ANALYSIS_CHECK, _context())) == []
    assert registry.is_open("demo") is True

    # 冷却期内直接跳过
    assert asyncio.run(registry.invoke(ANALYSIS_CHECK, _context())) == []
    assert state["calls"] == 1

    time.sleep(0.12)
    state["fail"] = False
    assert asyncio.run(registry.invoke(ANALYSIS_CHECK, _context())) == [
        [{"recovered": True}]
    ]
    assert state["calls"] == 2
    assert registry.is_open("demo") is False

    # 恢复后连续失败计数已重置
    state["fail"] = True
    assert asyncio.run(registry.invoke(ANALYSIS_CHECK, _context())) == []
    time.sleep(0.12)
    state["fail"] = False
    assert asyncio.run(registry.invoke(ANALYSIS_CHECK, _context())) == [
        [{"recovered": True}]
    ]


def test_unknown_hook_in_manifest_is_rejected(tmp_path: Path):
    _write_plugin(
        tmp_path,
        "evil",
        hooks=["analysis.check", "evil.hook"],
        backend="""
def register(registry, ctx):
    pass
""",
    )
    _write_plugin(
        tmp_path,
        "good",
        hooks=["analysis.check"],
        backend="""
def register(registry, ctx):
    registry.add_hook("analysis.check", lambda context: [], plugin_id="good", hook_id="ok")
""",
    )

    statuses = {status.id: status for status in PluginManager(tmp_path).load_all()}
    assert statuses["evil"].backend_loaded is False
    assert "未知 hook" in (statuses["evil"].error or "")
    assert "evil.hook" in (statuses["evil"].error or "")
    assert statuses["good"].backend_loaded is True


def test_core_hook_exception_still_propagates():
    registry = PluginRegistry()

    def boom(context):
        raise RuntimeError("core exploded")

    registry.add_hook(ANALYSIS_CHECK, boom, plugin_id="core", hook_id="core")
    with pytest.raises(RuntimeError, match="core exploded"):
        asyncio.run(registry.invoke(ANALYSIS_CHECK, _context()))
    assert registry.is_open("core") is False


def _write_plugin(root: Path, plugin_id: str, *, hooks: list[str], backend: str) -> None:
    directory = root / plugin_id
    (directory / "backend").mkdir(parents=True)
    (directory / "frontend").mkdir(parents=True)
    (directory / "plugin.json").write_text(
        json.dumps(
            {
                "id": plugin_id,
                "name": f"插件 {plugin_id}",
                "version": "0.1.0",
                "apiVersion": 1,
                "enabled": True,
                "backend": {"entry": "backend/plugin.py", "hooks": hooks},
                "frontend": {"entry": "frontend/index.tsx"},
            }
        ),
        encoding="utf-8",
    )
    (directory / "backend" / "plugin.py").write_text(backend, encoding="utf-8")
    (directory / "frontend" / "index.tsx").write_text(
        "export function register(ctx) {}\n", encoding="utf-8"
    )


def _load_failing_plugin(root: Path, registry: PluginRegistry):
    _write_plugin(
        root,
        "boom",
        hooks=["analysis.check"],
        backend="""
def register(registry, ctx):
    registry.add_hook("analysis.check", _fail, plugin_id="boom", hook_id="fail")

def _fail(context):
    raise RuntimeError("boom")
""",
    )
    return PluginManager(plugins_dir=root, registry=registry).load_all()