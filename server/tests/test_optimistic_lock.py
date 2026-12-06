from __future__ import annotations

from datetime import datetime


def _get_chapter(client, chapter_id: int) -> dict:
    response = client.get(f"/api/chapters/{chapter_id}")
    assert response.status_code == 200, response.text
    return response.json()


def test_save_with_matching_version_succeeds(client, create_book, create_chapter):
    book = create_book("乐观锁-一致")
    chapter = create_chapter(book["id"], "第一章", 1, "初稿")
    current = _get_chapter(client, chapter["id"])

    response = client.put(
        f"/api/chapters/{chapter['id']}/content",
        json={"content": "第二稿", "base_updated_at": current["updated_at"]},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["word_count"] == 3
    assert body["updated_at"] == body["saved_at"]
    assert body["updated_at"] != current["updated_at"]

    latest = _get_chapter(client, chapter["id"])
    assert latest["content"] == "第二稿"
    assert latest["updated_at"] == body["updated_at"]


def test_stale_version_returns_409_without_changing_content(
    client, create_book, create_chapter
):
    book = create_book("乐观锁-冲突")
    chapter = create_chapter(book["id"], "第一章", 1, "原始正文")
    original = _get_chapter(client, chapter["id"])

    first = client.put(
        f"/api/chapters/{chapter['id']}/content",
        json={"content": "第一次保存", "base_updated_at": original["updated_at"]},
    )
    assert first.status_code == 200
    first_version = first.json()["updated_at"]

    conflict = client.put(
        f"/api/chapters/{chapter['id']}/content",
        json={"content": "第二次保存", "base_updated_at": original["updated_at"]},
    )
    assert conflict.status_code == 409
    payload = conflict.json()
    assert payload["current_updated_at"] == first_version
    assert payload["detail"]

    latest = _get_chapter(client, chapter["id"])
    assert latest["content"] == "第一次保存"
    assert latest["updated_at"] == first_version


def test_save_without_version_overwrites(client, create_book, create_chapter):
    book = create_book("乐观锁-强制覆盖")
    chapter = create_chapter(book["id"], "第一章", 1, "A")

    first = client.put(
        f"/api/chapters/{chapter['id']}/content", json={"content": "B"}
    )
    second = client.put(
        f"/api/chapters/{chapter['id']}/content", json={"content": "C"}
    )
    assert first.status_code == 200
    assert second.status_code == 200
    assert datetime.fromisoformat(second.json()["updated_at"]) > datetime.fromisoformat(
        first.json()["updated_at"]
    )
    assert _get_chapter(client, chapter["id"])["content"] == "C"


def test_old_version_is_invalid_after_consecutive_saves(
    client, create_book, create_chapter
):
    book = create_book("乐观锁-连续保存")
    chapter = create_chapter(book["id"], "第一章", 1, "v0")
    version0 = _get_chapter(client, chapter["id"])["updated_at"]

    first = client.put(
        f"/api/chapters/{chapter['id']}/content",
        json={"content": "v1", "base_updated_at": version0},
    )
    assert first.status_code == 200
    version1 = first.json()["updated_at"]

    second = client.put(
        f"/api/chapters/{chapter['id']}/content",
        json={"content": "v2", "base_updated_at": version1},
    )
    assert second.status_code == 200
    version2 = second.json()["updated_at"]

    stale = client.put(
        f"/api/chapters/{chapter['id']}/content",
        json={"content": "v3", "base_updated_at": version0},
    )
    assert stale.status_code == 409
    assert stale.json()["current_updated_at"] == version2
    assert _get_chapter(client, chapter["id"])["content"] == "v2"
