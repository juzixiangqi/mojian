from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

FIXTURE = Path(__file__).parent / "fixtures" / "openapi.json"


def _stable_schema() -> dict[str, Any]:
    from app.main import app

    schema = app.openapi()
    schema.pop("servers", None)
    return json.loads(json.dumps(schema, sort_keys=True, ensure_ascii=False))


def _diff(expected: Any, actual: Any, path: str = "") -> list[str]:
    location = path or "root"
    if type(expected) is not type(actual):
        return [
            f"{location}: 类型变化 {type(expected).__name__} -> {type(actual).__name__}"
        ]
    if isinstance(expected, dict):
        diffs = []
        for key in sorted(set(expected) - set(actual)):
            diffs.append(f"{location}.{key}: 快照存在但当前 schema 缺失")
        for key in sorted(set(actual) - set(expected)):
            diffs.append(f"{location}.{key}: 当前 schema 新增（快照未包含）")
        for key in sorted(set(expected) & set(actual)):
            diffs.extend(_diff(expected[key], actual[key], f"{location}.{key}"))
        return diffs
    if isinstance(expected, list):
        if len(expected) != len(actual):
            return [f"{location}: 列表长度 {len(expected)} -> {len(actual)}"]
        diffs = []
        for index, (left, right) in enumerate(zip(expected, actual)):
            diffs.extend(_diff(left, right, f"{location}[{index}]"))
        return diffs
    if expected != actual:
        return [f"{location}: {expected!r} -> {actual!r}"]
    return []


def test_openapi_matches_snapshot():
    actual = _stable_schema()
    if os.environ.get("MOJIAN_UPDATE_OPENAPI") == "1":
        FIXTURE.parent.mkdir(parents=True, exist_ok=True)
        FIXTURE.write_text(
            json.dumps(actual, sort_keys=True, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    expected = json.loads(FIXTURE.read_text(encoding="utf-8"))
    diffs = _diff(expected, actual)
    assert not diffs, (
        "OpenAPI 快照不一致（设置 MOJIAN_UPDATE_OPENAPI=1 可更新）：\n"
        + "\n".join(diffs[:40])
    )


def _assert_keys(payload: dict, expected: set[str]) -> None:
    assert set(payload) == expected, (
        f"字段不一致：缺少 {sorted(expected - set(payload))}，"
        f"多出 {sorted(set(payload) - expected)}"
    )


def test_key_response_shapes(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("契约校验")
    _assert_keys(book, {"id", "title", "created_at", "updated_at"})

    books = client.get("/api/books").json()
    assert isinstance(books, list)
    _assert_keys(books[0], {"id", "title", "created_at", "updated_at"})

    content = "沈砚拔出长剑。沈砚拔出长剑。"
    chapter = create_chapter(book["id"], "第一章", 1, content)
    chapters = client.get(f"/api/books/{book['id']}/chapters").json()
    _assert_keys(
        chapters[0],
        {"id", "book_id", "title", "sort_order", "word_count", "updated_at"},
    )
    detail = client.get(f"/api/chapters/{chapter['id']}").json()
    _assert_keys(
        detail,
        {
            "id",
            "book_id",
            "title",
            "sort_order",
            "content",
            "word_count",
            "updated_at",
        },
    )

    saved = client.put(
        f"/api/chapters/{chapter['id']}/content", json={"content": content}
    )
    assert saved.status_code == 200
    saved_body = saved.json()
    _assert_keys(
        saved_body, {"word_count", "saved_at", "updated_at", "reindex_status"}
    )
    assert isinstance(saved_body["word_count"], int)
    assert saved_body["reindex_status"] in {"ok", "failed", "skipped"}
    assert saved_body["updated_at"] == saved_body["saved_at"]

    def handler(system: str, user: str) -> dict:
        if "一致性校对" in system:
            return {
                "issues": [
                    {
                        "type": "logic",
                        "severity": "warning",
                        "quote": "沈砚拔出长剑。",
                        "start_offset": 0,
                        "end_offset": 7,
                        "message": "重复动作",
                        "evidence": [
                            {
                                "chapter_id": chapter["id"],
                                "quote": "沈砚拔出长剑。",
                                "note": "同章重复",
                            }
                        ],
                    }
                ]
            }
        return {
            "characters": [{"name": "沈砚", "aliases": ["沈研"]}],
            "facts": [
                {
                    "subject": "沈砚",
                    "attribute": "身份",
                    "value": "捕快",
                    "evidence_quote": "沈砚拔出长剑。",
                }
            ],
            "timeline": [
                {
                    "story_time_label": "夜里",
                    "description": "沈砚拔剑",
                    "evidence_quote": "沈砚拔出长剑。",
                }
            ],
            "foreshadow_candidates": [
                {"quote": "沈砚拔出长剑。", "reason": "剑的来历未交代"}
            ],
            "relations": [],
        }

    mock_llm(handler)
    job = analyze_chapter(chapter["id"])
    assert job["status"] == "done"

    issues = client.get(f"/api/chapters/{chapter['id']}/issues").json()
    assert issues
    _assert_keys(
        issues[0],
        {
            "id",
            "chapter_id",
            "type",
            "severity",
            "start_offset",
            "end_offset",
            "excerpt",
            "message",
            "evidence",
            "status",
            "created_at",
        },
    )
    assert issues[0]["severity"] in {"error", "warning", "info"}
    assert issues[0]["status"] == "open"
    assert isinstance(issues[0]["evidence"], list)

    characters = client.get(f"/api/books/{book['id']}/characters").json()
    _assert_keys(
        characters[0],
        {"id", "book_id", "name", "aliases", "description", "updated_at"},
    )
    assert isinstance(characters[0]["aliases"], list)
    character = client.get(f"/api/characters/{characters[0]['id']}").json()
    _assert_keys(
        character,
        {
            "id",
            "book_id",
            "name",
            "aliases",
            "description",
            "updated_at",
            "facts",
            "appearances",
            "relations",
        },
    )
    assert character["facts"]
    _assert_keys(
        character["facts"][0],
        {
            "id",
            "subject_type",
            "subject_id",
            "attribute",
            "value",
            "valid_from_chapter",
            "valid_to_chapter",
            "source_chapter_id",
            "source_excerpt",
            "created_at",
        },
    )
    _assert_keys(character["appearances"][0], {"chapter_id", "title", "sort_order"})
    assert isinstance(character["relations"], list)

    facts = client.get(
        f"/api/characters/{characters[0]['id']}/facts", params={"as_of_chapter": 1}
    ).json()
    assert isinstance(facts, list)
    _assert_keys(
        facts[0],
        {
            "id",
            "subject_type",
            "subject_id",
            "attribute",
            "value",
            "valid_from_chapter",
            "valid_to_chapter",
            "source_chapter_id",
            "source_excerpt",
            "created_at",
        },
    )

    setting = client.post(
        f"/api/books/{book['id']}/settings",
        json={
            "name": "雾港",
            "type": "location",
            "keys": ["雾港", "港口"],
            "content": "终年有雾。",
        },
    ).json()
    _assert_keys(
        setting,
        {"id", "book_id", "name", "type", "keys", "content", "updated_at"},
    )
    assert isinstance(setting["keys"], list)
    assert setting["type"] in {"faction", "location", "item", "system", "other"}

    foreshadow = client.post(
        f"/api/books/{book['id']}/foreshadowings",
        json={
            "title": "长剑的来历",
            "description": "剑身有旧铭文。",
            "planted_chapter_id": chapter["id"],
            "planted_excerpt": "沈砚拔出长剑。",
            "expected_payoff": "揭示剑的旧主。",
            "status": "planted",
        },
    ).json()
    _assert_keys(
        foreshadow,
        {
            "id",
            "book_id",
            "title",
            "description",
            "planted_chapter_id",
            "planted_excerpt",
            "expected_payoff",
            "progress_notes",
            "status",
            "created_at",
            "updated_at",
        },
    )
    assert foreshadow["status"] in {"planted", "advancing", "paid_off", "abandoned"}
    listed_foreshadow = client.get(
        f"/api/books/{book['id']}/foreshadowings"
    ).json()
    assert isinstance(listed_foreshadow, list)
    _assert_keys(listed_foreshadow[0], set(foreshadow))

    timeline = client.get(f"/api/books/{book['id']}/timeline").json()
    assert timeline
    _assert_keys(
        timeline[0], {"chapter_id", "chapter_title", "sort_order", "events"}
    )
    assert timeline[0]["events"]
    _assert_keys(
        timeline[0]["events"][0],
        {
            "id",
            "chapter_id",
            "story_time_label",
            "description",
            "evidence_quote",
            "sort_key",
            "issue_id",
        },
    )
    assert timeline[0]["events"][0]["issue_id"] is None or isinstance(
        timeline[0]["events"][0]["issue_id"], int
    )

    def qa_handler(system: str, user: str) -> dict:
        return {"answer": "沈砚确实拔出了长剑 [片段1]。", "citations": []}

    mock_llm(qa_handler)
    query = client.post(
        f"/api/books/{book['id']}/query", json={"question": "沈砚拔剑了吗？"}
    ).json()
    _assert_keys(query, {"answer", "citations"})
    assert isinstance(query["answer"], str)
    assert query["citations"]
    _assert_keys(
        query["citations"][0],
        {"chapter_id", "start_offset", "end_offset", "excerpt"},
    )

    plugins = client.get("/api/plugins").json()
    assert isinstance(plugins, list)
    _assert_keys(
        plugins[0],
        {
            "id",
            "name",
            "version",
            "enabled",
            "backend_loaded",
            "frontend_entry",
            "error",
            "last_error",
            "circuit_open",
        },
    )
    assert isinstance(plugins[0]["enabled"], bool)
    assert isinstance(plugins[0]["backend_loaded"], bool)
    assert isinstance(plugins[0]["circuit_open"], bool)
