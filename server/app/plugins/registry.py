from __future__ import annotations

import inspect
import logging
from threading import RLock
from typing import Any

from .types import Hook, HookHandler, IssueTypeSpec

ANALYSIS_CHECK = "analysis.check"
ISSUE_TYPES = "issue.types"
LLM_PROVIDER = "llm.provider"
RETRIEVAL_SOURCE = "retrieval.source"
RETRIEVAL_RERANK = "retrieval.rerank"
CONTENT_SAVED = "content.saved"
JOB_TYPE = "job.type"
HTTP_ROUTER = "http.router"

logger = logging.getLogger("mojian.plugins")


class PluginRegistry:
    """内核自插件化注册表：内置能力与本地目录插件统一注册。"""

    def __init__(self) -> None:
        self._hooks: dict[str, list[Hook]] = {}
        self._issue_types: dict[str, tuple[str, IssueTypeSpec]] = {}
        self._llm_providers: dict[str, tuple[str, Any]] = {}
        self._job_types: dict[str, tuple[str, Any]] = {}
        self._routers: list[tuple[str, Any]] = []
        self._plugin_errors: dict[str, str] = {}
        self._failures: list[dict[str, str]] = []
        self._lock = RLock()

    def add_issue_type(self, spec: IssueTypeSpec, *, plugin_id: str = "core") -> None:
        with self._lock:
            if spec.id in self._issue_types:
                raise ValueError(f"issue 类型重复注册：{spec.id}")
            self._issue_types[spec.id] = (plugin_id, spec)

    def add_hook(
        self,
        kind: str,
        handler: HookHandler,
        *,
        plugin_id: str,
        hook_id: str,
        priority: int = 100,
    ) -> None:
        with self._lock:
            hooks = self._hooks.setdefault(kind, [])
            if any(hook.plugin_id == plugin_id and hook.hook_id == hook_id for hook in hooks):
                raise ValueError(f"钩子重复注册：{kind}/{plugin_id}/{hook_id}")
            hooks.append(
                Hook(
                    kind=kind,
                    plugin_id=plugin_id,
                    hook_id=hook_id,
                    handler=handler,
                    priority=priority,
                )
            )
            hooks.sort(key=lambda hook: (hook.priority, hook.plugin_id, hook.hook_id))

    def hooks(self, kind: str) -> tuple[Hook, ...]:
        with self._lock:
            return tuple(self._hooks.get(kind, ()))

    def add_llm_provider(self, name: str, factory: Any, *, plugin_id: str = "core") -> None:
        with self._lock:
            if name in self._llm_providers:
                raise ValueError(f"LLM provider 重复注册：{name}")
            self._llm_providers[name] = (plugin_id, factory)

    def resolve_llm_provider(self, name: str) -> Any | None:
        with self._lock:
            entry = self._llm_providers.get(name)
            return entry[1] if entry else None

    def add_job_type(self, name: str, handler: Any, *, plugin_id: str = "core") -> None:
        with self._lock:
            if name in self._job_types:
                raise ValueError(f"job 类型重复注册：{name}")
            self._job_types[name] = (plugin_id, handler)

    def resolve_job_type(self, name: str) -> Any | None:
        with self._lock:
            entry = self._job_types.get(name)
            return entry[1] if entry else None

    def add_router(self, router: Any, *, plugin_id: str) -> None:
        with self._lock:
            self._routers.append((plugin_id, router))

    def routers(self) -> tuple[tuple[str, Any], ...]:
        with self._lock:
            return tuple(self._routers)

    def issue_types(self) -> frozenset[str]:
        with self._lock:
            return frozenset(self._issue_types)

    def plugin_error(self, plugin_id: str) -> str | None:
        with self._lock:
            return self._plugin_errors.get(plugin_id)

    def pop_failures(self) -> list[dict[str, str]]:
        with self._lock:
            failures = list(self._failures)
            self._failures.clear()
            return failures

    def remove_plugin(self, plugin_id: str) -> None:
        """插件注册中途失败时回滚它已注册的钩子与类型。"""
        with self._lock:
            for kind in list(self._hooks):
                kept = [hook for hook in self._hooks[kind] if hook.plugin_id != plugin_id]
                if kept:
                    self._hooks[kind] = kept
                else:
                    del self._hooks[kind]
            self._issue_types = {
                type_id: entry
                for type_id, entry in self._issue_types.items()
                if entry[0] != plugin_id
            }
            self._llm_providers = {
                name: entry
                for name, entry in self._llm_providers.items()
                if entry[0] != plugin_id
            }
            self._job_types = {
                name: entry
                for name, entry in self._job_types.items()
                if entry[0] != plugin_id
            }
            self._routers = [
                item for item in self._routers if item[0] != plugin_id
            ]
            self._plugin_errors.pop(plugin_id, None)

    async def invoke(self, kind: str, *args: Any, **kwargs: Any) -> list[Any]:
        results: list[Any] = []
        for hook in self.hooks(kind):
            try:
                result = hook.handler(*args, **kwargs)
                if inspect.isawaitable(result):
                    result = await result
            except Exception as exc:  # 外部插件隔离；内核异常照常向上抛出
                if hook.plugin_id == "core":
                    raise
                self._record_failure(hook, exc)
                continue
            if result is not None:
                results.append(result)
        return results

    async def transform(self, kind: str, value: Any, *args: Any) -> Any:
        """顺序变换型钩子：每个 handler 接收 (args..., 当前值) 并返回新值。"""
        for hook in self.hooks(kind):
            try:
                result = hook.handler(*args, value)
                if inspect.isawaitable(result):
                    result = await result
            except Exception as exc:
                if hook.plugin_id == "core":
                    raise
                self._record_failure(hook, exc)
                continue
            if result is not None:
                value = result
        return value

    def _record_failure(self, hook: Hook, exc: Exception) -> None:
        reason = f"{type(exc).__name__}: {exc}"
        with self._lock:
            self._plugin_errors[hook.plugin_id] = f"{hook.kind}: {reason}"
            self._failures.append(
                {"plugin": hook.plugin_id, "hook": hook.kind, "reason": reason}
            )
        logger.warning(
            "插件钩子执行失败 plugin=%s hook=%s: %s", hook.plugin_id, hook.kind, exc
        )


plugin_registry = PluginRegistry()
