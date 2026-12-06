from __future__ import annotations

from app.plugins.types import AnalysisContext, IssueDraft, IssueTypeSpec, PluginContext

ISSUE_TYPE = "long_paragraph"


def register(registry, ctx: PluginContext) -> None:
    plugin_id = str(ctx.meta.get("id"))
    registry.add_issue_type(
        IssueTypeSpec(id=ISSUE_TYPE, label="段落过长", default_severity="info"),
        plugin_id=plugin_id,
    )
    registry.add_hook(
        "analysis.check",
        _check_long_paragraphs(ctx),
        plugin_id=plugin_id,
        hook_id="long-paragraph",
        priority=40,
    )


def _check_long_paragraphs(ctx: PluginContext):
    max_chars = int(ctx.config.get("max_chars", 200))
    severity = str(ctx.config.get("severity", "info"))

    async def check(context: AnalysisContext) -> list[IssueDraft]:
        issues: list[IssueDraft] = []
        for start, end, text in _paragraphs(context.content):
            length = len(text)
            if length <= max_chars:
                continue
            issues.append(
                IssueDraft(
                    type=ISSUE_TYPE,
                    severity=severity,
                    start_offset=start,
                    end_offset=end,
                    excerpt=text[:120],
                    message=f"本段 {length} 字，超过阈值 {max_chars} 字，建议拆分。",
                )
            )
        return issues

    return check


def _paragraphs(content: str):
    offset = 0
    for line in (content or "").splitlines(keepends=True):
        start = offset
        offset += len(line)
        text = line.strip()
        if not text:
            continue
        leading = len(line) - len(line.lstrip())
        yield start + leading, start + leading + len(text), text
