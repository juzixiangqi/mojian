from __future__ import annotations


def test_books_crud(client):
    response = client.post("/api/books", json={"title": "长夜将明"})
    assert response.status_code == 200, response.text
    book = response.json()
    assert book["id"] > 0
    assert book["title"] == "长夜将明"
    assert book["created_at"]

    response = client.get("/api/books")
    assert response.status_code == 200
    assert [item["title"] for item in response.json()] == ["长夜将明"]


def test_chapters_crud_and_word_count(client, create_book):
    book = create_book("章节测试")
    response = client.post(
        f"/api/books/{book['id']}/chapters", json={"title": "第一章", "sort_order": 1}
    )
    assert response.status_code == 200, response.text
    chapter = response.json()
    assert chapter["book_id"] == book["id"]
    assert chapter["sort_order"] == 1
    assert chapter["content"] == ""
    assert chapter["word_count"] == 0

    second = client.post(f"/api/books/{book['id']}/chapters", json={"title": "第二章"}).json()
    assert second["sort_order"] == 2

    chapters = client.get(f"/api/books/{book['id']}/chapters").json()
    assert [item["title"] for item in chapters] == ["第一章", "第二章"]
    assert "content" not in chapters[0]

    content = "第一段。\n\n第二段。"
    response = client.put(f"/api/chapters/{chapter['id']}/content", json={"content": content})
    assert response.status_code == 200, response.text
    saved = response.json()
    assert saved["word_count"] == 8
    assert saved["saved_at"]

    full = client.get(f"/api/chapters/{chapter['id']}").json()
    assert full["content"] == content
    assert full["word_count"] == 8
    assert full["updated_at"] == saved["saved_at"]


def test_error_shape_is_string_detail(client):
    assert client.get("/api/chapters/9999").status_code == 404
    response = client.post("/api/books/9999/chapters", json={"title": "x"})
    assert response.status_code == 404
    assert isinstance(response.json()["detail"], str)

    response = client.post("/api/books", json={"title": ""})
    assert response.status_code == 422
    assert isinstance(response.json()["detail"], str)


def test_chunks_overlap_and_fts_reindex(client, create_book, create_chapter):
    from app import db
    from app.services.indexer import search_chunks

    book = create_book("检索测试")
    sentence = "李慕白在雨夜来到城南破庙，与苏晚晴约定三日后相见。"
    chapter = create_chapter(book["id"], "第一章", 1, content=sentence * 40)

    chunks = db.query_all(
        "SELECT * FROM chunks WHERE chapter_id = ? ORDER BY seq", (chapter["id"],)
    )
    assert len(chunks) > 1
    assert all(len(row["text"]) <= 500 for row in chunks)
    assert chunks[1]["text"][:50] == chunks[0]["text"][-50:]

    hits = search_chunks(book["id"], "破庙 相见", limit=5)
    assert hits, "FTS 应命中含关键词的片段"
    assert hits[0]["chapter_id"] == chapter["id"]

    client.put(
        f"/api/chapters/{chapter['id']}/content",
        json={"content": "这一章只讲顾长风独闯黑风寨。"},
    )
    assert search_chunks(book["id"], "破庙") == []
    hits = search_chunks(book["id"], "顾长风")
    assert hits and hits[0]["chapter_id"] == chapter["id"]


def test_wal_mode_and_persistence(client, create_book):
    from app import db

    row = db.query_one("PRAGMA journal_mode")
    assert row["journal_mode"].lower() == "wal"

    book = create_book("持久化测试")
    db.close()  # 模拟进程重启
    books = client.get("/api/books").json()
    assert any(item["id"] == book["id"] for item in books)


def test_cors_allows_both_vite_origins(client):
    for origin in ("http://localhost:5173", "http://127.0.0.1:5173"):
        response = client.options(
            "/api/books",
            headers={"Origin": origin, "Access-Control-Request-Method": "GET"},
        )
        assert response.status_code == 200
        assert response.headers.get("access-control-allow-origin") == origin
