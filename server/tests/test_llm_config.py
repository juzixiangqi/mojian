from __future__ import annotations

from app.config import LLMSettings
from app.llm import is_configured


def test_is_configured_rules():
    assert is_configured(LLMSettings(base_url="http://127.0.0.1:11434/v1", api_key=""))
    assert is_configured(LLMSettings(base_url="http://localhost:11434/v1", api_key=""))
    assert is_configured(LLMSettings(base_url="https://api.deepseek.com/v1", api_key="sk-x"))
    assert not is_configured(LLMSettings(base_url="https://api.openai.com/v1", api_key=""))
    assert not is_configured(LLMSettings(base_url="", api_key="sk-x"))
