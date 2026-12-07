from __future__ import annotations

import json

from app import db
from app.config import get_settings
from app.text import content_hash
from app.utils import now_iso

SUMMARY = {"summary": "林砚在码头找到半截断剑，剑上刻着裴字。", "key_events": ["找到断剑"],
           "characters": [], "open_threads": ["断剑的旧主是谁"]}


def _seed_memory(book_id: int, chapter_one: dict, chapter_two: dict) -> None:
    character_id = db.execute(
        "INSERT INTO characters(book_id, name, aliases, description, updated_at) VALUES(?,?,?,?,?)",
        (book_id, "林砚", "[]", "", now_iso()),
    )
    db.execute(
        """INSERT INTO facts(subject_type, subject_id, attribute, value, valid_from_chapter,
                              valid_to_chapter, source_chapter_id, source_excerpt, created_at)
           VALUES('character', ?, '持有物', '半截断剑', 1, NULL, ?, '林砚握紧断剑', ?)""",
        (character_id, chapter_one["id"], now_iso()),
    )
    db.execute(
        "INSERT INTO settings(book_id, name, type, keys, content, updated_at) VALUES(?,?,?,?,?,?)",
        (book_id, "雾港", "location", json.dumps(["港口"], ensure_ascii=False), "终年大雾。", now_iso()),
    )
    db.execute(
        """INSERT INTO foreshadowings(book_id, title, description, planted_chapter_id,
                                      planted_excerpt, expected_payoff, progress_notes,
                                      status, created_at, updated_at)
           VALUES(?,?,?,?,?,?,?, 'planted', ?, ?)""",
        (
            book_id,
            "断剑上的裴字",
            "剑柄刻着陌生的姓。",
            chapter_one["id"],
            "剑上刻着裴字",
            "揭示林砚身世",
            "",
            now_iso(),
            now_iso(),
        ),
    )
    db.execute(
        """INSERT INTO foreshadowings(book_id, title, description, planted_chapter_id,
                                      planted_excerpt, expected_payoff, progress_notes,
                                      status, created_at, updated_at)
           VALUES(?,?,?,?,?,?,?, 'paid_off', ?, ?)""",
        (
            book_id,
            "已经回收的线索",
            "不应再进入写作记忆。",
            chapter_one["id"],
            "",
            "",
            "",
            now_iso(),
            now_iso(),
        ),
    )
    db.execute(
        """INSERT INTO chapter_summaries(chapter_id, book_id, summary, key_events,
                                         characters, open_threads, content_hash, generated_at)
           VALUES(?,?,?,?,?,?,?,?)""",
        (
            chapter_one["id"],
            book_id,
            SUMMARY["summary"],
            json.dumps(SUMMARY["key_events"], ensure_ascii=False),
            "[]",
            json.dumps(SUMMARY["open_threads"], ensure_ascii=False),
            content_hash(chapter_one["content"]),
            now_iso(),
        ),
    )


def test_memory_context_returns_layers_and_budget(
    client, create_book, create_chapter
):
    book = create_book("记忆分层")
    chapter_one = create_chapter(
        book["id"], "第一章", 1, "林砚在码头捡到半截断剑，剑上刻着裴字。"
    )
    chapter_two = create_chapter(
        book["id"], "第二章", 2, "林砚握紧断剑，望向雾港深处。"
    )
    _seed_memory(book["id"], chapter_one, chapter_two)

    response = client.get(
        f"/api/books/{book['id']}/chapters/{chapter_two['id']}/memory-context",
        params={"query": "断剑"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["book_id"] == book["id"]
    assert body["chapter_id"] == chapter_two["id"]
    assert body["chapter_sort_order"] == 2

    layers = {layer["id"]: layer for layer in body["layers"]}
    assert {"working", "facts", "settings", "foreshadows", "summaries", "retrieval"} <= set(layers)
    assert "林砚握紧断剑" in layers["working"]["text"]
    assert "持有物 = 半截断剑" in layers["facts"]["text"]
    assert "雾港" in layers["settings"]["text"]
    assert "断剑上的裴字" in layers["foreshadows"]["text"]
    assert "已经回收的线索" not in layers["foreshadows"]["text"]
    assert SUMMARY["summary"] in layers["summaries"]["text"]
    assert "第二章" not in layers["retrieval"]["text"]
    assert "第一章" in layers["retrieval"]["text"]

    budget = body["budget"]
    assert budget["used_chars"] <= budget["total_chars"]
    assert budget["remaining_chars"] == budget["total_chars"] - budget["used_chars"]
    assert budget["approx_tokens"] > 0
    assert body["prompt"].startswith("【当前章工作记忆】")


def test_memory_budget_caps_every_layer(client, create_book, create_chapter, monkeypatch):
    book = create_book("记忆预算")
    chapter = create_chapter(
        book["id"], "第一章", 1, "林砚握紧断剑。" * 200
    )
    _seed_memory(book["id"], chapter, chapter)

    memory = get_settings().memory
    monkeypatch.setattr(memory, "total_chars", 420)
    monkeypatch.setattr(memory, "working_chars", 120)
    monkeypatch.setattr(memory, "facts_chars", 80)
    monkeypatch.setattr(memory, "settings_chars", 80)
    monkeypatch.setattr(memory, "foreshadow_chars", 80)
    monkeypatch.setattr(memory, "resources_chars", 80)
    monkeypatch.setattr(memory, "summaries_chars", 80)
    monkeypatch.setattr(memory, "retrieval_chars", 80)

    body = client.get(
        f"/api/books/{book['id']}/chapters/{chapter['id']}/memory-context"
    ).json()
    assert body["budget"]["used_chars"] <= 420
    assert body["budget"]["remaining_chars"] >= 0
    assert any(layer["truncated"] for layer in body["layers"])
    for layer in body["layers"]:
        if not layer["skipped"]:
            assert layer["chars"] <= layer["cap"]


def test_summary_stale_is_marked_in_memory(
    client, create_book, create_chapter
):
    book = create_book("摘要过期记忆")
    chapter = create_chapter(book["id"], "第一章", 1, "林砚握紧断剑。")
    later = create_chapter(book["id"], "第二章", 2, "雾更浓了。")
    db.execute(
        """INSERT INTO chapter_summaries(chapter_id, book_id, summary, key_events,
                                         characters, open_threads, content_hash, generated_at)
           VALUES(?,?,?, '[]', '[]', '[]', ?, ?)""",
        (chapter["id"], book["id"], "旧摘要内容。", "stale-hash", now_iso()),
    )

    body = client.get(
        f"/api/books/{book['id']}/chapters/{later['id']}/memory-context"
    ).json()
    summaries = next(layer for layer in body["layers"] if layer["id"] == "summaries")
    assert "旧摘要内容" in summaries["text"]
    assert "摘要已过期" in summaries["text"]


def test_consistency_prompt_includes_cross_chapter_summary(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("一致性记忆")
    first = create_chapter(book["id"], "第一章", 1, "林砚在码头捡到半截断剑。")
    second = create_chapter(book["id"], "第二章", 2, "林砚握紧断剑，望向雾港深处。")
    calls: list[dict] = []

    def handler(system: str, user: str) -> dict:
        calls.append({"system": system, "user": user})
        if "章节摘要" in system:
            return SUMMARY
        if "一致性校对" in system:
            return {"issues": []}
        return {
            "characters": [{"name": "林砚", "aliases": []}],
            "facts": [], "timeline": [], "relations": [],
            "foreshadow_candidates": [], "resources": [],
        }

    mock_llm(handler)
    assert analyze_chapter(first["id"])["status"] == "done"
    assert analyze_chapter(second["id"])["status"] == "done"

    second_prompt = next(
        call["user"] for call in calls
        if "一致性校对" in call["system"] and "【当前章节】第2章" in call["user"]
    )
    assert "【前文摘要（AI 生成，非原文）】" in second_prompt
    assert SUMMARY["summary"] in second_prompt


def test_memory_context_rejects_other_book_chapter(
    client, create_book, create_chapter
):
    book = create_book("记忆越界")
    other = create_book("别的书")
    chapter = create_chapter(other["id"], "第一章", 1, "正文。")
    response = client.get(
        f"/api/books/{book['id']}/chapters/{chapter['id']}/memory-context"
    )
    assert response.status_code == 404
