from __future__ import annotations

import logging
from typing import Any

from .. import db
from ..config import get_settings
from . import embeddings

logger = logging.getLogger("mojian.vectors")


class VectorError(RuntimeError):
    """sqlite-vec 表或向量检索失败。"""


_state: dict[str, Any] = {"conn": None, "dim": None}


def is_enabled() -> bool:
    return get_settings().retrieval.vector_enabled


def _require_vec() -> None:
    error = db.vec_error()
    if error:
        raise VectorError(error)


def _table_exists() -> bool:
    row = db.query_one(
        "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'chunks_vec'"
    )
    return row is not None


def _ensure_table(dim: int) -> None:
    """按模型实际维度创建 vec0 表；维度变化时重建（旧向量由后续回填补齐）。"""
    if dim <= 0:
        raise VectorError("嵌入模型返回了非法维度")
    conn = db.get_conn()
    if _state["conn"] is conn and _state["dim"] == dim and _table_exists():
        return
    _require_vec()
    try:
        with db.transaction() as tx:
            exists = (
                tx.execute(
                    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chunks_vec'"
                ).fetchone()
                is not None
            )
            meta = tx.execute("SELECT value FROM vector_meta WHERE key = 'dim'").fetchone()
            stored = int(meta["value"]) if meta else None
            if exists and stored != dim:
                tx.execute("DROP TABLE chunks_vec")
                exists = False
            if not exists:
                tx.execute(f"CREATE VIRTUAL TABLE chunks_vec USING vec0(embedding float[{dim}])")
            tx.execute(
                """INSERT INTO vector_meta(key, value) VALUES('dim', ?)
                   ON CONFLICT(key) DO UPDATE SET value = excluded.value""",
                (str(dim),),
            )
    except Exception as exc:
        raise VectorError(f"初始化向量表失败：{exc}") from exc
    _state["conn"] = conn
    _state["dim"] = dim


def _existing_rowids() -> set[int]:
    if not _table_exists():
        return set()
    return {int(row["rowid"]) for row in db.query_all("SELECT rowid FROM chunks_vec")}


def _write_vectors(conn, rows: list[dict], vectors: list[list[float]]) -> None:
    import sqlite_vec

    for row, vector in zip(rows, vectors):
        payload = sqlite_vec.serialize_float32(vector)
        chunk_id = int(row["id"])
        conn.execute("DELETE FROM chunks_vec WHERE rowid = ?", (chunk_id,))
        conn.execute(
            "INSERT INTO chunks_vec(rowid, embedding) VALUES(?, ?)", (chunk_id, payload)
        )


def index_chapter(chapter_id: int) -> int:
    """同步重建某章全部 chunk 的向量（保存正文 / 分析后调用）。"""
    if not is_enabled():
        return 0
    _require_vec()
    chunks = db.query_all(
        "SELECT id, text FROM chunks WHERE chapter_id = ? ORDER BY seq", (chapter_id,)
    )
    if not chunks:
        return 0
    vectors = embeddings.embed_texts([row["text"] or "" for row in chunks])
    _ensure_table(len(vectors[0]))
    with db.transaction() as conn:
        _write_vectors(conn, chunks, vectors)
    return len(chunks)


def ensure_book_indexed(book_id: int, batch_size: int = 32) -> int:
    """为缺失向量的 chunk 补建索引（历史数据 / 维度变化后的回填）。"""
    if not is_enabled():
        return 0
    _require_vec()
    chunks = db.query_all(
        """SELECT c.id, c.text FROM chunks c
           JOIN chapters ch ON ch.id = c.chapter_id
           WHERE ch.book_id = ? ORDER BY c.id""",
        (book_id,),
    )
    if not chunks:
        return 0
    existing = _existing_rowids()
    missing = [row for row in chunks if int(row["id"]) not in existing]
    indexed = 0
    for start in range(0, len(missing), batch_size):
        batch = missing[start : start + batch_size]
        vectors = embeddings.embed_texts([row["text"] or "" for row in batch])
        _ensure_table(len(vectors[0]))
        with db.transaction() as conn:
            _write_vectors(conn, batch, vectors)
        indexed += len(batch)
    return indexed


def delete_chunk_vectors(chunk_ids: list[int]) -> None:
    """清理已删除 chunk 的向量，失败不阻断主流程（join 时也不会命中）。"""
    ids = [int(chunk_id) for chunk_id in chunk_ids]
    if not ids or not is_enabled() or not _table_exists():
        return
    placeholders = ",".join("?" for _ in ids)
    try:
        db.execute(f"DELETE FROM chunks_vec WHERE rowid IN ({placeholders})", tuple(ids))
    except Exception:  # pragma: no cover - 清理属于尽力而为
        logger.warning("清理旧 chunk 向量失败", exc_info=True)


def search_vectors(book_id: int, question: str, top_k: int) -> list[dict[str, Any]]:
    if not is_enabled():
        return []
    _require_vec()
    vectors = embeddings.embed_texts([question])
    if not vectors:
        return []
    _ensure_table(len(vectors[0]))
    import sqlite_vec

    payload = sqlite_vec.serialize_float32(vectors[0])
    fetch_k = max(int(top_k) * 4, int(top_k))
    try:
        with db.transaction() as conn:
            rows = conn.execute(
                f"""SELECT rowid AS chunk_id, distance FROM chunks_vec
                    WHERE embedding MATCH ? AND k = {int(fetch_k)}
                    ORDER BY distance""",
                (payload,),
            ).fetchall()
    except Exception as exc:
        raise VectorError(f"向量检索失败：{exc}") from exc
    if not rows:
        return []

    chunk_ids = [int(row["chunk_id"]) for row in rows]
    placeholders = ",".join("?" for _ in chunk_ids)
    chunk_rows = db.query_all(
        f"""SELECT c.id AS chunk_id, c.chapter_id, c.seq, c.text
            FROM chunks c JOIN chapters ch ON ch.id = c.chapter_id
            WHERE c.id IN ({placeholders}) AND ch.book_id = ?""",
        tuple(chunk_ids) + (book_id,),
    )
    by_id = {int(row["chunk_id"]): row for row in chunk_rows}

    max_distance = get_settings().retrieval.vector_max_distance
    results: list[dict[str, Any]] = []
    for row in rows:
        chunk_id = int(row["chunk_id"])
        hit = by_id.get(chunk_id)
        if hit is None:
            continue
        distance = float(row["distance"])
        if max_distance is not None and distance > max_distance:
            continue
        results.append({**hit, "distance": distance})
        if len(results) >= top_k:
            break
    return results
