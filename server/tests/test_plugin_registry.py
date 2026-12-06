from __future__ import annotations

import asyncio

import pytest

from app.plugins.registry import ANALYSIS_CHECK, PluginRegistry, plugin_registry
from app.plugins.types import AnalysisContext, IssueTypeSpec

CORE_ISSUE_TYPES = {
    "fact_conflict",
    "logic",
    "timeline",
    "repetition",
    "pov",
    "foreshadow_suggestion",
}


def test_core_issue_sources_registered():
    hooks = [
        hook
        for hook in plugin_registry.hooks(ANALYSIS_CHECK)
        if hook.plugin_id == "core"
    ]
    assert [hook.hook_id for hook in hooks] == [
        "consistency",
        "resources",
        "foreshadow",
        "repetition",
    ]
    assert CORE_ISSUE_TYPES <= plugin_registry.issue_types()


def test_registry_invokes_sources_in_priority_order():
    registry = PluginRegistry()
    calls: list[str] = []

    async def async_hook(context: AnalysisContext):
        calls.append("async")
        return [{"type": "async"}]

    def sync_hook(context: AnalysisContext):
        calls.append("sync")
        return [{"type": "sync"}]

    registry.add_hook(
        ANALYSIS_CHECK, async_hook, plugin_id="core", hook_id="async", priority=20
    )
    registry.add_hook(
        ANALYSIS_CHECK, sync_hook, plugin_id="core", hook_id="sync", priority=10
    )
    context = AnalysisContext(
        book_id=1, chapter={}, content="", chapter_no=1, extraction={}
    )
    groups = asyncio.run(registry.invoke(ANALYSIS_CHECK, context))
    assert calls == ["sync", "async"]
    assert groups == [[{"type": "sync"}], [{"type": "async"}]]


def test_duplicate_registration_rejected():
    registry = PluginRegistry()
    registry.add_issue_type(IssueTypeSpec(id="logic"), plugin_id="core")
    with pytest.raises(ValueError):
        registry.add_issue_type(IssueTypeSpec(id="logic"), plugin_id="core")

    registry.add_hook(ANALYSIS_CHECK, lambda context: [], plugin_id="core", hook_id="x")
    with pytest.raises(ValueError):
        registry.add_hook(ANALYSIS_CHECK, lambda context: [], plugin_id="core", hook_id="x")
