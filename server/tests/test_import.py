from __future__ import annotations

import asyncio
import json
import time

import pytest

from app import db
from app.services import importer
from app.utils import now_iso

SAMPLE = (
    "第一章 初入雾港\n"
    "沈砚背着旧剑走进雾港。\n"
    "\n"
    "第二章 夜雨\n"
    "夜雨中有人叩门。\n"
    "\n"
    "第三章 旧约\n"
    "旧约在灯下摊开。\n"
)

SAMPLE_TITLES = ["第一章 初入雾港", "第二章 夜雨", "第三章 旧约"]
SAMPLE_CONTENTS = ["沈砚背着旧剑走进雾港。", "夜雨中有人叩门。", "旧约在灯下摊开。"]


def _preview(client, data: bytes, filename: str = "雾港纪事.txt", **form):
    return client.post(
        "/api/import/preview",
        files={"file": (filename, data, "text/plain")},
        data=form,
    )


def _import(client, data: bytes, filename: str = "雾港纪事.txt", **form):
    return client.post(
        "/api/import",
        files={"file": (filename, data, "text/plain")},
        data=form,
    )


def _books() -> list[dict]:
    return db.query_all("SELECT * FROM books ORDER BY id")


def _rows(table: str) -> list[dict]:
    return db.query_all(f"SELECT * FROM {table}")


def test_preview_utf8_chapters(client):
    response = _preview(client, SAMPLE.encode("utf-8"))
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["encoding"] == "utf-8"
    assert body["encoding_fallback"] is False
    assert body["total_chars"] == len(SAMPLE)
    assert body["suggested_title"] == "雾港纪事"
    assert body["warnings"] == []

    assert [chapter["index"] for chapter in body["chapters"]] == [1, 2, 3]
    assert [chapter["title"] for chapter in body["chapters"]] == SAMPLE_TITLES
    assert [chapter["char_count"] for chapter in body["chapters"]] == [
        len(content) for content in SAMPLE_CONTENTS
    ]
    for chapter, content in zip(body["chapters"], SAMPLE_CONTENTS):
        assert chapter["preview"] == content
        assert len(chapter["preview"]) <= 80


def test_import_utf8_and_readable_afterwards(client):
    response = _import(client, SAMPLE.encode("utf-8"), title="")
    assert response.status_code == 200, response.text
    body = response.json()

    assert set(body) == {
        "book_id",
        "chapters_created",
        "total_chars",
        "index_status",
        "warnings",
    }
    assert body["chapters_created"] == 3
    assert body["total_chars"] == len(SAMPLE)
    assert body["index_status"] == "fts_only"
    assert any("向量索引已跳过" in warning for warning in body["warnings"])
    assert _rows("jobs") == []

    book_id = body["book_id"]
    books = client.get("/api/books").json()
    imported = next(book for book in books if book["id"] == book_id)
    assert imported["title"] == "雾港纪事"

    chapters = client.get(f"/api/books/{book_id}/chapters").json()
    assert [chapter["title"] for chapter in chapters] == SAMPLE_TITLES
    assert [chapter["word_count"] for chapter in chapters] == [
        len(content) for content in SAMPLE_CONTENTS
    ]

    for chapter, content in zip(chapters, SAMPLE_CONTENTS):
        detail = client.get(f"/api/chapters/{chapter['id']}").json()
        assert detail["content"] == content
        assert "第一章" not in detail["content"]
        chunk_count = db.query_one(
            "SELECT COUNT(*) AS total FROM chunks WHERE chapter_id = ?",
            (chapter["id"],),
        )
        assert chunk_count["total"] >= 1

    from app.services.indexer import search_chunks

    hits = search_chunks(book_id, "沈砚")
    assert hits
    assert all(hit["chapter_id"] in {chapter["id"] for chapter in chapters} for hit in hits)


def test_utf8_bom_detected_and_stripped(client):
    data = b"\xef\xbb\xbf" + SAMPLE.encode("utf-8")
    body = _preview(client, data).json()
    assert body["encoding"] == "utf-8-sig"
    assert body["encoding_fallback"] is False
    assert body["chapters"][0]["preview"] == SAMPLE_CONTENTS[0]

    imported = _import(client, data).json()
    first = client.get(
        f"/api/books/{imported['book_id']}/chapters"
    ).json()[0]
    detail = client.get(f"/api/chapters/{first['id']}").json()
    assert not detail["content"].startswith("\ufeff")
    assert detail["content"] == SAMPLE_CONTENTS[0]


def test_gbk_decodes_with_fallback_warning(client):
    data = SAMPLE.encode("gbk")
    response = _preview(client, data)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["encoding"].lower() in {"gbk", "gb18030", "gb2312", "cp936"}
    assert [chapter["title"] for chapter in body["chapters"]] == SAMPLE_TITLES
    if body["encoding_fallback"]:
        assert any("GB18030" in warning for warning in body["warnings"])

    imported = _import(client, data).json()
    book_id = imported["book_id"]
    chapters = client.get(f"/api/books/{book_id}/chapters").json()
    detail = client.get(f"/api/chapters/{chapters[0]['id']}").json()
    assert detail["content"] == SAMPLE_CONTENTS[0]


def test_gbk_with_explicit_encoding(client):
    response = _import(client, SAMPLE.encode("gbk"), encoding="gbk")
    assert response.status_code == 200, response.text
    body = response.json()
    assert not any("GB18030" in warning for warning in body["warnings"])

    book_id = body["book_id"]
    chapters = client.get(f"/api/books/{book_id}/chapters").json()
    assert [chapter["title"] for chapter in chapters] == SAMPLE_TITLES


def test_no_headings_imports_single_chapter(client):
    data = "沈砚走进雾港。\n夜雨落下。".encode("utf-8")
    body = _preview(client, data, filename="无标题.txt").json()
    assert len(body["chapters"]) == 1
    assert body["chapters"][0]["title"] == "无标题"
    assert any("未识别到章节标题" in warning for warning in body["warnings"])

    imported = _import(client, data, filename="无标题.txt").json()
    assert imported["chapters_created"] == 1
    chapters = client.get(f"/api/books/{imported['book_id']}/chapters").json()
    assert chapters[0]["title"] == "无标题"


def test_mixed_heading_styles(client):
    data = (
        "楔子\n雪落无声。\n"
        "第一章 雪夜\n沈砚推门而入。\n"
        "Chapter 2 The Gate\n城门大开。\n"
        "番外 旧梦\n旧梦难醒。\n"
    ).encode("utf-8")
    body = _preview(client, data).json()
    assert [chapter["title"] for chapter in body["chapters"]] == [
        "楔子",
        "第一章 雪夜",
        "Chapter 2 The Gate",
        "番外 旧梦",
    ]
    assert body["warnings"] == []


def test_empty_chapter_skipped_with_warning(client):
    data = "第一章 空章\n\n第二章 有内容\n沈砚推门。\n".encode("utf-8")
    body = _preview(client, data).json()
    assert [chapter["title"] for chapter in body["chapters"]] == ["第二章 有内容"]
    assert any("内容为空，已跳过" in warning for warning in body["warnings"])

    imported = _import(client, data).json()
    assert imported["chapters_created"] == 1


def test_preamble_becomes_foreword(client):
    data = "写在前面的话。\n\n第一章 开端\n沈砚出城。\n".encode("utf-8")
    body = _preview(client, data).json()
    assert [chapter["title"] for chapter in body["chapters"]] == ["前言", "第一章 开端"]
    assert any("前言" in warning for warning in body["warnings"])


def test_preview_and_import_agree_on_chapters(client):
    data = SAMPLE.encode("utf-8")
    preview = _preview(client, data).json()
    imported = _import(client, data).json()
    assert len(preview["chapters"]) == imported["chapters_created"]
    chapters = client.get(f"/api/books/{imported['book_id']}/chapters").json()
    assert [chapter["title"] for chapter in chapters] == [
        chapter["title"] for chapter in preview["chapters"]
    ]


def test_single_split_mode(client):
    imported = _import(client, SAMPLE.encode("utf-8"), split="single").json()
    assert imported["chapters_created"] == 1
    assert any("单章模式" in warning for warning in imported["warnings"])
    chapters = client.get(f"/api/books/{imported['book_id']}/chapters").json()
    assert chapters[0]["title"] == "雾港纪事"
    detail = client.get(f"/api/chapters/{chapters[0]['id']}").json()
    assert "第一章 初入雾港" in detail["content"]


def test_invalid_split_mode_returns_400(client):
    response = _import(client, SAMPLE.encode("utf-8"), split="weird")
    assert response.status_code == 400
    assert "split" in response.json()["detail"]


def test_duplicate_title_gets_suffix(client):
    first = _import(client, SAMPLE.encode("utf-8"), title="重名之书").json()
    second = _import(client, SAMPLE.encode("utf-8"), title="重名之书").json()
    titles = [
        db.query_one("SELECT title FROM books WHERE id = ?", (book_id,))["title"]
        for book_id in (first["book_id"], second["book_id"])
    ]
    assert titles == ["重名之书", "重名之书（2）"]


def _many_chapters(count: int) -> str:
    return "\n".join(
        f"第{index}章 标题{index}\n内容{index}" for index in range(1, count + 1)
    )


def test_import_more_than_500_chapters(client):
    """章数不再有硬上限，1000+ 章可通过预览与同步导入。"""
    data = _many_chapters(1001).encode("utf-8")
    preview = _preview(client, data)
    assert preview.status_code == 200, preview.text
    assert len(preview.json()["chapters"]) == 1001

    response = _import(client, data)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["chapters_created"] == 1001
    chapters = client.get(f"/api/books/{body['book_id']}/chapters").json()
    assert len(chapters) == 1001


def _wait_job(client, job_id: int, timeout: float = 60.0) -> dict:
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        last = client.get(f"/api/jobs/{job_id}").json()
        if last["status"] in ("done", "error", "canceled"):
            return last
        time.sleep(0.05)
    raise AssertionError(f"导入任务超时: {last}")


def test_import_job_batches_many_chapters(client):
    data = _many_chapters(1001).encode("utf-8")
    response = client.post(
        "/api/import/jobs",
        files={"file": ("长篇.txt", data, "text/plain")},
    )
    assert response.status_code == 202, response.text
    body = response.json()
    assert body["total"] == 1001
    assert body["job_id"]

    job = _wait_job(client, body["job_id"])
    assert job["status"] == "done", job
    assert job["progress"]["completed"] == 1001
    assert job["result"]["chapters_created"] == 1001
    book_id = job["result"]["book_id"]
    chapters = client.get(f"/api/books/{book_id}/chapters").json()
    assert len(chapters) == 1001


def test_import_job_resumes_from_existing_chapters(client, tmp_path):
    """已有部分章节时从下一章继续，不重复插入。"""
    from app import jobs

    text = _many_chapters(5)
    source = tmp_path / "续跑.txt"
    source.write_text(text, encoding="utf-8")
    chapters, _warnings = importer.split_chapters(text, fallback_title="续跑之书")
    timestamp = now_iso()
    with db.transaction() as conn:
        book_id = conn.execute(
            "INSERT INTO books(title, created_at, updated_at) VALUES(?,?,?)",
            ("续跑之书", timestamp, timestamp),
        ).lastrowid
        importer.insert_chapter_range(conn, book_id, chapters, 0, 2, timestamp)

    payload = {
        "upload_path": str(source),
        "filename": "续跑.txt",
        "title": "续跑之书",
        "split": "auto",
        "encoding": "utf-8",
        "book_id": book_id,
        "total_chapters": 5,
    }
    job_id = db.execute(
        """INSERT INTO jobs(type, target_id, status, progress, message, payload,
                            progress_json, created_at, updated_at)
           VALUES('import_txt', NULL, 'queued', 0, '排队中', ?, ?, ?, ?)""",
        (
            json.dumps(payload, ensure_ascii=False),
            json.dumps({"total": 5, "completed": 2}, ensure_ascii=False),
            timestamp,
            timestamp,
        ),
    )
    asyncio.run(jobs.job_queue._run_job(job_id))

    row = db.query_one("SELECT status, result FROM jobs WHERE id = ?", (job_id,))
    assert row["status"] == "done"
    result = json.loads(row["result"])
    assert result["book_id"] == book_id
    assert result["chapters_created"] == 5
    count = db.query_one(
        "SELECT COUNT(*) AS total FROM chapters WHERE book_id = ?", (book_id,)
    )["total"]
    assert count == 5
    assert not source.exists()


def test_file_too_large_returns_400(client):
    data = b"a" * (importer.MAX_FILE_BYTES + 1)
    for response in (_preview(client, data), _import(client, data)):
        assert response.status_code == 400
        assert "10MB" in response.json()["detail"]


def test_binary_file_returns_400(client):
    data = b"\x89PNG\r\n\x1a\n" + b"\x00" * 200
    response = _preview(client, data)
    assert response.status_code == 400
    assert "二进制" in response.json()["detail"] or "编码" in response.json()["detail"]


def test_empty_file_returns_400(client):
    response = _import(client, b"")
    assert response.status_code == 400
    assert "文件为空" in response.json()["detail"]


def test_wrong_explicit_encoding_returns_400(client):
    response = _preview(client, SAMPLE.encode("gbk"), encoding="utf-8")
    assert response.status_code == 400
    assert "utf-8" in response.json()["detail"]

    unsupported = _preview(client, SAMPLE.encode("utf-8"), encoding="not-a-codec")
    assert unsupported.status_code == 400
    assert "不支持的编码" in unsupported.json()["detail"]


def test_transaction_rollback_leaves_no_partial_book(client, monkeypatch):
    existing = client.post("/api/books", json={"title": "已有之书"}).json()
    real_count = importer.count_words
    calls = {"count": 0}

    def flaky_count_words(content: str) -> int:
        calls["count"] += 1
        if calls["count"] >= 2:
            raise RuntimeError("模拟写入失败")
        return real_count(content)

    monkeypatch.setattr(importer, "count_words", flaky_count_words)
    with pytest.raises(RuntimeError):
        importer.import_txt(SAMPLE.encode("utf-8"), "雾港纪事.txt")

    assert [book["title"] for book in _books()] == ["已有之书"]
    assert _rows("chapters") == []
    assert _rows("chunks") == []
    assert _rows("chunks_fts") == []
    assert db.query_one("SELECT id FROM books WHERE id = ?", (existing["id"],)) is not None


def test_suggested_title_cleans_filename():
    assert importer.suggested_title(r"C:\docs\我的:小说?.txt") == "我的小说"
    assert importer.suggested_title("") == "未命名作品"
    assert importer.suggested_title("雾港纪事") == "雾港纪事"
