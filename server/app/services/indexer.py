from __future__ import annotations

from typing import Any

from .. import db
from ..config import get_settings
from ..text import chunk_ranges, fts_match_query, fts_text
from . import vectors


def reindex_chapter(chapter_id: int, content: str) -> int:
    """重建某章的 chunks 与 FTS 索引；返回 chunk 数。

    chunks_fts 是 external content 表，但索引文本使用 jieba 预处理后的 token，
    因此这里手动维护索引（写入时显式 rowid，删除时使用 FTS5 'delete' 指令）。
    """
    settings = get_settings()
    content = content or ""
    ranges = chunk_ranges(content, settings.max_chunk_chars, settings.chunk_overlap)
    with db.transaction() as conn:
        old_rows = conn.execute(
            "SELECT id, text FROM chunks WHERE chapter_id = ? ORDER BY seq", (chapter_id,)
        ).fetchall()
        for row in old_rows:
            conn.execute(
                "INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES('delete', ?, ?)",
                (row["id"], fts_text(row["text"] or "")),
            )
        conn.execute("DELETE FROM chunks WHERE chapter_id = ?", (chapter_id,))
        for seq, (start, end) in enumerate(ranges):
            text = content[start:end]
            cursor = conn.execute(
                "INSERT INTO chunks(chapter_id, seq, text) VALUES(?, ?, ?)",
                (chapter_id, seq, text),
            )
            conn.execute(
                "INSERT INTO chunks_fts(rowid, text) VALUES(?, ?)",
                (cursor.lastrowid, fts_text(text)),
            )
    vectors.delete_chunk_vectors([int(row["id"]) for row in old_rows])
    return len(ranges)


def search_chunks(book_id: int, question: str, limit: int | None = None) -> list[dict[str, Any]]:
    """FTS5 检索本书记忆片段，按 bm25 相关性排序。"""
    match = fts_match_query(question or "")
    if not match:
        return []
    top_k = limit or get_settings().query_top_k
    return db.query_all(
        """SELECT c.id AS chunk_id, c.chapter_id, c.seq, c.text, bm25(chunks_fts) AS score
           FROM chunks_fts
           JOIN chunks c ON c.id = chunks_fts.rowid
           JOIN chapters ch ON ch.id = c.chapter_id
           WHERE chunks_fts MATCH ? AND ch.book_id = ?
           ORDER BY score
           LIMIT ?""",
        (match, book_id, top_k),
    )
