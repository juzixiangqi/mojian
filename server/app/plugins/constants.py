from __future__ import annotations

# 设计文档中允许插件声明的 hook 名；未列出的 hook 在 manifest 校验阶段拒绝。
ALLOWED_HOOKS = frozenset(
    {
        "analysis.extract.post",
        "analysis.check",
        "issue.types",
        "llm.provider",
        "retrieval.strategy",
        "retrieval.source",
        "retrieval.rerank",
        "content.saved",
        "job.type",
        "http.router",
    }
)

# 外部插件每类 hook 的默认超时（秒），配置可覆盖，但限制在 3–20 秒。
HOOK_TIMEOUTS: dict[str, float] = {
    "analysis.extract.post": 20.0,
    "analysis.check": 20.0,
    "content.saved": 10.0,
    "retrieval.source": 5.0,
    "retrieval.rerank": 5.0,
    "job.type": 20.0,
    "llm.provider": 3.0,
    "issue.types": 3.0,
    "http.router": 3.0,
}

DEFAULT_BREAKER_THRESHOLD = 3
DEFAULT_BREAKER_COOLDOWN_SECONDS = 60.0
