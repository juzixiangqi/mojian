from __future__ import annotations


def _current_version(client, chapter_id: int) -> str:
    response = client.get(f"/api/chapters/{chapter_id}")
    assert response.status_code == 200
    return response.json()["updated_at"]


def test_reindex_failure_still_saves_with_failed_status(
    client, create_book, create_chapter, monkeypatch
):
    from app.routers import content as content_router

    def boom(chapter_id: int, content: str) -> None:
        raise RuntimeError("fts rebuild down")

    monkeypatch.setattr(content_router, "reindex_chapter", boom)

    book = create_book("索引失败")
    chapter = create_chapter(book["id"], "第一章", 1, "旧正文")
    version = _current_version(client, chapter["id"])

    response = client.put(
        f"/api/chapters/{chapter['id']}/content",
        json={"content": "新正文已保存", "base_updated_at": version},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["reindex_status"] == "failed"
    assert body["word_count"] == 6
    assert body["updated_at"] == body["saved_at"]
    assert body["updated_at"] != version

    latest = client.get(f"/api/chapters/{chapter['id']}").json()
    assert latest["content"] == "新正文已保存"
    assert latest["updated_at"] == body["updated_at"]
    assert latest["word_count"] == 6


def test_reindex_success_reports_ok(client, create_book, create_chapter):
    book = create_book("索引成功")
    chapter = create_chapter(book["id"], "第一章", 1, "正文")

    response = client.put(
        f"/api/chapters/{chapter['id']}/content", json={"content": "更新后的正文"}
    )
    assert response.status_code == 200
    assert response.json()["reindex_status"] == "ok"


def test_reindex_skipped_when_vector_disabled(
    client, create_book, create_chapter, monkeypatch
):
    from app.services import vectors

    monkeypatch.setattr(vectors, "is_enabled", lambda: False)
    book = create_book("索引跳过")
    chapter = create_chapter(book["id"], "第一章", 1, "正文")

    response = client.put(
        f"/api/chapters/{chapter['id']}/content", json={"content": "另一段正文"}
    )
    assert response.status_code == 200
    assert response.json()["reindex_status"] == "skipped"
