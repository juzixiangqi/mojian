from __future__ import annotations

import json
import re
from typing import Any

import httpx

from .config import LLMSettings, get_settings
from .plugins.registry import plugin_registry


class LLMError(RuntimeError):
    """LLM 调用或输出解析失败。"""


_FENCE_RE = re.compile(r"```(?:json|JSON)?\s*(.*?)```", re.S)


def extract_json(text: str) -> dict[str, Any] | None:
    """从 LLM 输出中容错提取 JSON 对象（允许前后有杂文字/代码块围栏）。"""
    if not text:
        return None
    candidates = [text.strip()]
    fence = _FENCE_RE.search(text)
    if fence:
        candidates.insert(0, fence.group(1).strip())
    decoder = json.JSONDecoder()
    for candidate in candidates:
        if not candidate:
            continue
        try:
            data = json.loads(candidate)
            if isinstance(data, dict):
                return data
        except (json.JSONDecodeError, TypeError, ValueError):
            pass
        for index, char in enumerate(candidate):
            if char not in "{[":
                continue
            try:
                data, _ = decoder.raw_decode(candidate[index:])
            except (json.JSONDecodeError, ValueError):
                continue
            if isinstance(data, dict):
                return data
    return None


def is_configured(settings: LLMSettings | None = None) -> bool:
    """判断模型服务是否已配置：远程服务需要 api_key，本地地址允许空 key（如 ollama）。"""
    cfg = settings or get_settings().llm
    base_url = (cfg.base_url or "").strip()
    if not base_url:
        return False
    if (cfg.api_key or "").strip():
        return True
    lowered = base_url.lower()
    return any(host in lowered for host in ("localhost", "127.0.0.1", "0.0.0.0", "[::1]"))


class LLMClient:
    def __init__(self, settings: LLMSettings):
        self.settings = settings

    async def chat(self, system: str, user: str, temperature: float | None = None) -> str:
        base_url = (self.settings.base_url or "").rstrip("/")
        if not base_url:
            raise LLMError("未配置 llm.base_url")
        url = f"{base_url}/chat/completions"
        payload: dict[str, Any] = {
            "model": self.settings.model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "temperature": self.settings.temperature if temperature is None else temperature,
            "stream": False,
        }
        headers = {"Content-Type": "application/json"}
        if self.settings.api_key:
            headers["Authorization"] = f"Bearer {self.settings.api_key}"

        attempts = [True, False] if self.settings.json_mode else [False]
        last_error: str = ""
        async with httpx.AsyncClient(timeout=self.settings.timeout) as client:
            for use_json_mode in attempts:
                body = dict(payload)
                if use_json_mode:
                    body["response_format"] = {"type": "json_object"}
                try:
                    response = await client.post(url, json=body, headers=headers)
                except httpx.HTTPError as exc:
                    raise LLMError(f"调用 LLM 失败: {exc}") from exc
                if use_json_mode and response.status_code in (400, 404, 422):
                    # 部分 OpenAI 兼容服务不支持 response_format，降级重试
                    last_error = f"LLM 接口不支持 JSON 模式（HTTP {response.status_code}）"
                    continue
                if response.status_code >= 400:
                    raise LLMError(f"LLM 接口返回 HTTP {response.status_code}: {response.text[:300]}")
                try:
                    data = response.json()
                except ValueError as exc:
                    raise LLMError("LLM 接口返回的不是 JSON") from exc
                content = _extract_content(data)
                if content is None:
                    raise LLMError("LLM 返回内容为空")
                return content
        raise LLMError(last_error or "调用 LLM 失败")

    async def chat_json(self, system: str, user: str, retries: int = 1) -> dict[str, Any]:
        text = await self.chat(system, user)
        data = extract_json(text)
        for _ in range(retries):
            if data is not None:
                break
            strict_user = (
                user
                + "\n\n注意：上一次回复无法解析为 JSON。请只输出一个合法的 JSON 对象，"
                "不要输出任何解释、Markdown 代码块或额外的故事内容。"
            )
            text = await self.chat(system, strict_user)
            data = extract_json(text)
        if data is None:
            raise LLMError("LLM 输出无法解析为 JSON")
        return data


def _extract_content(data: dict[str, Any]) -> str | None:
    choices = data.get("choices")
    if isinstance(choices, list) and choices:
        choice = choices[0] or {}
        message = choice.get("message") or {}
        content = message.get("content")
        if isinstance(content, list):
            parts = []
            for item in content:
                if isinstance(item, dict) and isinstance(item.get("text"), str):
                    parts.append(item["text"])
            content = "".join(parts)
        if isinstance(content, str) and content.strip():
            return content
        text = choice.get("text")
        if isinstance(text, str) and text.strip():
            return text
    return None


_client: LLMClient | None = None
_client_key: tuple[str, str, str] | None = None


def get_llm() -> LLMClient:
    """按 llm.provider 从注册表解析实现，默认 core 的 OpenAI 兼容客户端。"""
    global _client, _client_key
    config = get_settings().llm
    provider_name = (config.provider or "openai-compatible").strip()
    key = (provider_name, config.base_url, config.model)
    if _client is None or _client_key != key:
        factory = plugin_registry.resolve_llm_provider(provider_name)
        if factory is None:
            raise LLMError(f"未注册的 LLM provider: {provider_name}")
        _client = factory(config)
        _client_key = key
    return _client


async def complete_json(system: str, user: str) -> dict[str, Any]:
    """统一入口：要求 LLM 输出 JSON，并做容错解析（解析失败重试一次）。"""
    return await get_llm().chat_json(system, user)


plugin_registry.add_llm_provider("openai-compatible", LLMClient, plugin_id="core")
