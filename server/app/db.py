from __future__ import annotations

import re
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Iterator

from .config import get_settings
from .utils import now_iso

BASELINE_SQL = """
CREATE TABLE IF NOT EXISTS books(
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS chapters(
    id INTEGER PRIMARY KEY,
    book_id INTEGER REFERENCES books,
    title TEXT,
    sort_order INTEGER,
    content TEXT DEFAULT '',
    word_count INTEGER DEFAULT 0,
    created_at TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS characters(
    id INTEGER PRIMARY KEY,
    book_id INTEGER,
    name TEXT NOT NULL,
    aliases TEXT DEFAULT '[]',
    description TEXT DEFAULT '',
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS facts(
    id INTEGER PRIMARY KEY,
    subject_type TEXT CHECK(subject_type IN ('character', 'setting')),
    subject_id INTEGER,
    attribute TEXT,
    value TEXT,
    valid_from_chapter INTEGER NOT NULL,
    valid_to_chapter INTEGER,
    source_chapter_id INTEGER,
    source_excerpt TEXT,
    created_at TEXT
);

CREATE TABLE IF NOT EXISTS settings(
    id INTEGER PRIMARY KEY,
    book_id INTEGER,
    name TEXT,
    type TEXT,
    keys TEXT DEFAULT '[]',
    content TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS foreshadowings(
    id INTEGER PRIMARY KEY,
    book_id INTEGER,
    title TEXT,
    description TEXT,
    planted_chapter_id INTEGER,
    planted_excerpt TEXT,
    expected_payoff TEXT,
    progress_notes TEXT DEFAULT '',
    status TEXT CHECK(status IN ('planted', 'advancing', 'paid_off', 'abandoned')),
    created_at TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS timeline_events(
    id INTEGER PRIMARY KEY,
    book_id INTEGER,
    chapter_id INTEGER,
    story_time_label TEXT,
    description TEXT,
    evidence_quote TEXT DEFAULT '',
    sort_key REAL
);

CREATE TABLE IF NOT EXISTS issues(
    id INTEGER PRIMARY KEY,
    chapter_id INTEGER,
    type TEXT,
    severity TEXT,
    start_offset INTEGER,
    end_offset INTEGER,
    excerpt TEXT,
    message TEXT,
    evidence TEXT DEFAULT '[]',
    status TEXT DEFAULT 'open',
    created_at TEXT
);

CREATE TABLE IF NOT EXISTS jobs(
    id INTEGER PRIMARY KEY,
    type TEXT,
    target_id INTEGER,
    status TEXT,
    progress INTEGER DEFAULT 0,
    message TEXT DEFAULT '',
    result TEXT,
    created_at TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS chunks(
    id INTEGER PRIMARY KEY,
    chapter_id INTEGER,
    seq INTEGER,
    text TEXT
);

CREATE TABLE IF NOT EXISTS relations(
    id INTEGER PRIMARY KEY,
    book_id INTEGER,
    from_character_id INTEGER,
    to_character_id INTEGER,
    label TEXT,
    description TEXT DEFAULT '',
    valid_from_chapter INTEGER,
    source_chapter_id INTEGER,
    source_excerpt TEXT DEFAULT '',
    created_at TEXT
);

CREATE TABLE IF NOT EXISTS vector_meta(
    key TEXT PRIMARY KEY,
    value TEXT
);

CREATE TABLE IF NOT EXISTS plugin_migrations(
    plugin_id TEXT NOT NULL,
    version TEXT NOT NULL,
    applied_at TEXT,
    PRIMARY KEY(plugin_id, version)
);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
    text,
    content='chunks',
    content_rowid='id'
);

CREATE INDEX IF NOT EXISTS idx_chapters_book ON chapters(book_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_characters_book ON characters(book_id);
CREATE INDEX IF NOT EXISTS idx_facts_subject ON facts(subject_type, subject_id, attribute);
CREATE INDEX IF NOT EXISTS idx_settings_book ON settings(book_id);
CREATE INDEX IF NOT EXISTS idx_foreshadowings_book ON foreshadowings(book_id, status);
CREATE INDEX IF NOT EXISTS idx_timeline_book ON timeline_events(book_id, chapter_id);
CREATE INDEX IF NOT EXISTS idx_issues_chapter ON issues(chapter_id, status);
CREATE INDEX IF NOT EXISTS idx_chunks_chapter ON chunks(chapter_id, seq);
CREATE INDEX IF NOT EXISTS idx_relations_book ON relations(book_id);
CREATE INDEX IF NOT EXISTS idx_relations_from ON relations(from_character_id);
CREATE INDEX IF NOT EXISTS idx_relations_to ON relations(to_character_id);
"""

# 兼容旧引用名
SCHEMA = BASELINE_SQL

try:
    import sqlite_vec
except Exception as _exc:  # pragma: no cover - 依赖缺失时延迟报错
    sqlite_vec = None
    _VEC_LOAD_ERROR: str | None = f"sqlite-vec 导入失败：{_exc}"
else:
    _VEC_LOAD_ERROR = None

_lock = threading.RLock()
_conn: sqlite3.Connection | None = None


def _split_statements(sql: str) -> list[str]:
    cleaned = re.sub(r"--[^\n]*", "", sql or "")
    return [statement.strip() for statement in cleaned.split(";") if statement.strip()]


def _migration_001(conn: sqlite3.Connection) -> None:
    for statement in _split_statements(BASELINE_SQL):
        conn.execute(statement)


def _migration_002(conn: sqlite3.Connection) -> None:
    columns = {
        row["name"] for row in conn.execute("PRAGMA table_info(timeline_events)").fetchall()
    }
    if "evidence_quote" not in columns:
        conn.execute("ALTER TABLE timeline_events ADD COLUMN evidence_quote TEXT DEFAULT ''")


MIGRATION_003_SQL = """
CREATE TABLE IF NOT EXISTS resource_entries(
    id INTEGER PRIMARY KEY,
    book_id INTEGER NOT NULL,
    chapter_id INTEGER NOT NULL,
    holder_type TEXT NOT NULL CHECK(holder_type IN ('character', 'setting')),
    holder_id INTEGER NOT NULL,
    item TEXT NOT NULL,
    delta REAL NOT NULL,
    unit TEXT DEFAULT '',
    reason TEXT DEFAULT '',
    evidence_quote TEXT DEFAULT '',
    created_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_resources_book_holder
    ON resource_entries(book_id, holder_type, holder_id);
CREATE INDEX IF NOT EXISTS idx_resources_chapter ON resource_entries(chapter_id);
CREATE INDEX IF NOT EXISTS idx_resources_item ON resource_entries(book_id, item);

CREATE TABLE IF NOT EXISTS chapter_snapshots(
    id INTEGER PRIMARY KEY,
    book_id INTEGER NOT NULL,
    chapter_id INTEGER NOT NULL,
    snapshot_json TEXT NOT NULL,
    created_at TEXT,
    UNIQUE(book_id, chapter_id)
);
"""


def _migration_003(conn: sqlite3.Connection) -> None:
    for statement in _split_statements(MIGRATION_003_SQL):
        conn.execute(statement)


def _migration_004(conn: sqlite3.Connection) -> None:
    """全书体检：章节分析指纹 + 任务取消/进度/载荷。旧库按列存在性安全补齐。"""
    chapter_columns = {
        row["name"] for row in conn.execute("PRAGMA table_info(chapters)").fetchall()
    }
    if "analyzed_content_hash" not in chapter_columns:
        conn.execute("ALTER TABLE chapters ADD COLUMN analyzed_content_hash TEXT")
    if "analyzed_at" not in chapter_columns:
        conn.execute("ALTER TABLE chapters ADD COLUMN analyzed_at TEXT")

    job_columns = {row["name"] for row in conn.execute("PRAGMA table_info(jobs)").fetchall()}
    if "cancel_requested" not in job_columns:
        conn.execute(
            "ALTER TABLE jobs ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0"
        )
    if "payload" not in job_columns:
        conn.execute("ALTER TABLE jobs ADD COLUMN payload TEXT")
    if "progress_json" not in job_columns:
        conn.execute("ALTER TABLE jobs ADD COLUMN progress_json TEXT")


MIGRATION_005_SQL = """
CREATE TABLE IF NOT EXISTS chapter_summaries(
    chapter_id INTEGER PRIMARY KEY,
    book_id INTEGER NOT NULL,
    summary TEXT NOT NULL,
    key_events TEXT DEFAULT '[]',
    characters TEXT DEFAULT '[]',
    open_threads TEXT DEFAULT '[]',
    content_hash TEXT,
    generated_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_summaries_book ON chapter_summaries(book_id);
"""


def _migration_005(conn: sqlite3.Connection) -> None:
    for statement in _split_statements(MIGRATION_005_SQL):
        conn.execute(statement)


MIGRATIONS: tuple[tuple[str, Callable[[sqlite3.Connection], None]], ...] = (
    ("001", _migration_001),
    ("002", _migration_002),
    ("003", _migration_003),
    ("004", _migration_004),
    ("005", _migration_005),
)


def apply_migrations(
    conn: sqlite3.Connection,
    migrations: tuple[tuple[str, Callable[[sqlite3.Connection], None]], ...] | None = None,
) -> list[str]:
    """按版本顺序执行未应用迁移；每个版本独立事务，失败回滚并抛错。"""
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations("
        "version TEXT PRIMARY KEY, applied_at TEXT)"
    )
    applied = {
        str(row["version"])
        for row in conn.execute("SELECT version FROM schema_migrations").fetchall()
    }
    executed: list[str] = []
    for version, migrate in migrations or MIGRATIONS:
        if version in applied:
            continue
        conn.execute("BEGIN IMMEDIATE")
        try:
            migrate(conn)
            conn.execute(
                "INSERT INTO schema_migrations(version, applied_at) VALUES(?, ?)",
                (version, now_iso()),
            )
            conn.execute("COMMIT")
        except Exception as exc:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise RuntimeError(f"schema 迁移 {version} 失败：{exc}") from exc
        executed.append(version)
        applied.add(version)
    return executed


def _connect() -> sqlite3.Connection:
    global _VEC_LOAD_ERROR
    path = Path(get_settings().db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), check_same_thread=False, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    if sqlite_vec is not None:
        try:
            conn.enable_load_extension(True)
            sqlite_vec.load(conn)
            conn.enable_load_extension(False)
            _VEC_LOAD_ERROR = None
        except Exception as exc:
            _VEC_LOAD_ERROR = f"sqlite-vec 扩展加载失败：{exc}"
    apply_migrations(conn)
    return conn


def vec_error() -> str | None:
    """sqlite-vec 不可用时返回原因，供向量服务显式报错。"""
    return _VEC_LOAD_ERROR


def get_conn() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        with _lock:
            if _conn is None:
                _conn = _connect()
    return _conn


def init_db() -> None:
    get_conn()


def close() -> None:
    global _conn
    with _lock:
        if _conn is not None:
            _conn.close()
            _conn = None


@contextmanager
def transaction() -> Iterator[sqlite3.Connection]:
    with _lock:
        conn = get_conn()
        started = not conn.in_transaction
        if started:
            conn.execute("BEGIN IMMEDIATE")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise


def query_all(sql: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
    with _lock:
        rows = get_conn().execute(sql, params).fetchall()
        return [dict(row) for row in rows]


def query_one(sql: str, params: tuple[Any, ...] = ()) -> dict[str, Any] | None:
    with _lock:
        row = get_conn().execute(sql, params).fetchone()
        return dict(row) if row is not None else None


def execute(sql: str, params: tuple[Any, ...] = ()) -> int:
    with transaction() as conn:
        cursor = conn.execute(sql, params)
        return int(cursor.lastrowid or 0)


def execute_rowcount(sql: str, params: tuple[Any, ...] = ()) -> int:
    """执行写语句并返回受影响行数，用于乐观锁的原子更新。"""
    with transaction() as conn:
        cursor = conn.execute(sql, params)
        return int(cursor.rowcount)
