from __future__ import annotations

import asyncio
import inspect
import logging
import time
from dataclasses import dataclass
from threading import RLock
from typing import Any

from .constants import (
    DEFAULT_BREAKER_COOLDOWN_SECONDS,
    DEFAULT_BREAKER_THRESHOLD,
    HOOK_TIMEOUTS,
)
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

_SKIPPED = object()


@dataclass
class _Circuit:
    failures: int = 0
    open_until: float | None = None
    trial: bool = False


def _runtime_defaults() -> tuple[dict[str, float], int, float]:
    try:
        from ..config import get_settings

        settings = get_settings().plugins
        return (
            dict(settings.hook_timeouts),
            settings.breaker_threshold,
            settings.breaker_cooldown_seconds,
        )
    except Exception:  # pragma: no cover - 配置读取失败时退回内置默认值
        return {}, DEFAULT_BREAKER_THRESHOLD, DEFAULT_BREAKER_COOLDOWN_SECONDS


class PluginRegistry:
    """内核自插件化注册表：内置能力与本地目录插件统一注册。"""

    def __init__(
        self,
        *,
        timeouts: dict[str, float] | None = None,
        breaker_threshold: int | None = None,
        breaker_cooldown: float | None = None,
    ) -> None:
        config_timeouts, config_threshold, config_cooldown = _runtime_defaults()
        self._timeouts: dict[str, float] = {
            **HOOK_TIMEOUTS,
            **{name: float(value) for name, value in config_timeouts.items()},
            **({name: float(value) for name, value in timeouts.items()} if timeouts else {}),
        }
        self._breaker_threshold = (
            config_threshold if breaker_threshold is None else breaker_threshold
        )
        self._breaker_cooldown = (
            config_cooldown if breaker_cooldown is None else breaker_cooldown
        )
        self._hooks: dict[str, list[Hook]] = {}
        self._issue_types: dict[str, tuple[str, IssueTypeSpec]] = {}
        self._llm_providers: dict[str, tuple[str, Any]] = {}
        self._job_types: dict[str, tuple[str, Any]] = {}
        self._routers: list[tuple[str, Any]] = []
        self._plugin_errors: dict[str, str] = {}
        self._failures: list[dict[str, str]] = []
        self._circuits: dict[tuple[str, str, str], _Circuit] = {}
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

    def is_open(self, plugin_id: str) -> bool:
        """该插件是否存在处于冷却期的熔断 hook。"""
        now = time.monotonic()
        with self._lock:
            return any(
                key[0] == plugin_id
                and state.open_until is not None
                and now < state.open_until
                for key, state in self._circuits.items()
            )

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
            self._routers = [item for item in self._routers if item[0] != plugin_id]
            self._circuits = {
                key: state
                for key, state in self._circuits.items()
                if key[0] != plugin_id
            }
            self._plugin_errors.pop(plugin_id, None)

    async def invoke(self, kind: str, *args: Any, **kwargs: Any) -> list[Any]:
        results: list[Any] = []
        for hook in self.hooks(kind):
            if hook.plugin_id == "core":
                result = hook.handler(*args, **kwargs)
                if inspect.isawaitable(result):
                    result = await result
            else:
                result = await self._invoke_external(hook, args, kwargs)
                if result is _SKIPPED:
                    continue
            if result is not None:
                results.append(result)
        return results

    async def transform(self, kind: str, value: Any, *args: Any) -> Any:
        """顺序变换型钩子：每个 handler 接收 (args..., 当前值) 并返回新值。"""
        for hook in self.hooks(kind):
            if hook.plugin_id == "core":
                result = hook.handler(*args, value)
                if inspect.isawaitable(result):
                    result = await result
            else:
                result = await self._invoke_external(hook, (*args, value), {})
                if result is _SKIPPED:
                    continue
            if result is not None:
                value = result
        return value

    async def _invoke_external(
        self, hook: Hook, args: tuple[Any, ...], kwargs: dict[str, Any]
    ) -> Any:
        key = (hook.plugin_id, hook.kind, hook.hook_id)
        decision = self._begin_call(key)
        if decision == "skip":
            return _SKIPPED
        timeout = self._timeouts.get(hook.kind, 10.0)
        try:
            if inspect.iscoroutinefunction(hook.handler):
                result = await asyncio.wait_for(
                    hook.handler(*args, **kwargs), timeout=timeout
                )
            else:
                # 同步 hook 放线程池，避免阻塞事件循环；超时只取消等待，不动线程本身。
                result = await asyncio.wait_for(
                    asyncio.to_thread(hook.handler, *args, **kwargs), timeout=timeout
                )
                if inspect.isawaitable(result):
                    result = await result
        except asyncio.TimeoutError:
            self._record_failure(
                hook, TimeoutError(f"hook {hook.kind} 超时（{timeout:g}s）"), decision
            )
            return _SKIPPED
        except Exception as exc:
            self._record_failure(hook, exc, decision)
            return _SKIPPED
        self._record_success(key)
        return result

    def _begin_call(self, key: tuple[str, str, str]) -> str:
        with self._lock:
            state = self._circuits.setdefault(key, _Circuit())
            now = time.monotonic()
            if state.open_until is None:
                return "run"
            if now < state.open_until:
                return "skip"
            if state.trial:
                return "skip"
            state.trial = True
            return "half_open"

    def _record_success(self, key: tuple[str, str, str]) -> None:
        with self._lock:
            state = self._circuits.setdefault(key, _Circuit())
            state.failures = 0
            state.open_until = None
            state.trial = False

    def _record_failure(self, hook: Hook, exc: Exception, decision: str) -> None:
        reason = f"{type(exc).__name__}: {str(exc)[:200]}"
        now = time.monotonic()
        key = (hook.plugin_id, hook.kind, hook.hook_id)
        with self._lock:
            state = self._circuits.setdefault(key, _Circuit())
            state.failures += 1
            state.trial = False
            if decision == "half_open" or state.failures >= self._breaker_threshold:
                state.open_until = now + self._breaker_cooldown
            self._plugin_errors[hook.plugin_id] = f"{hook.kind}: {reason}"
            self._failures.append(
                {"plugin": hook.plugin_id, "hook": hook.kind, "reason": reason}
            )
        logger.warning(
            "插件钩子执行失败 plugin=%s hook=%s: %s", hook.plugin_id, hook.kind, reason
        )


plugin_registry = PluginRegistry()
