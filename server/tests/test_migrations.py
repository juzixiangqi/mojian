from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest

from app import db
from app.plugins.manager import PluginManager


def _connect(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(path), isolation_level=None)
    conn.row_factory = sqlite3.Row
    return conn


def _table_names(conn: sqlite3.Connection) -> set[str]:
    return {
        row["name"]
        for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')"
        ).fetchall()
    }


def test_fresh_database_applies_all_migrations(tmp_path: Path):
    conn = _connect(tmp_path / "fresh.db")
    try:
        assert db.apply_migrations(conn) == ["001", "002", "003", "004", "005"]
        tables = _table_names(conn)
        assert {
            "books",
            "chapters",
            "characters",
            "facts",
            "settings",
            "foreshadowings",
            "timeline_events",
            "issues",
            "jobs",
            "chunks",
            "chunks_fts",
            "relations",
            "vector_meta",
            "resource_entries",
            "chapter_snapshots",
            "chapter_summaries",
            "schema_migrations",
            "plugin_migrations",
        } <= tables
        columns = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(timeline_events)").fetchall()
        }
        assert "evidence_quote" in columns
        chapter_columns = {
            row["name"] for row in conn.execute("PRAGMA table_info(chapters)").fetchall()
        }
        assert {"analyzed_content_hash", "analyzed_at"} <= chapter_columns
        job_columns = {
            row["name"] for row in conn.execute("PRAGMA table_info(jobs)").fetchall()
        }
        assert {"cancel_requested", "payload", "progress_json"} <= job_columns
        versions = [
            row["version"]
            for row in conn.execute(
                "SELECT version FROM schema_migrations ORDER BY version"
            ).fetchall()
        ]
        assert versions == ["001", "002", "003", "004", "005"]
        # 重复启动不再执行
        assert db.apply_migrations(conn) == []
    finally:
        conn.close()


def test_existing_database_is_taken_over_without_data_loss(tmp_path: Path):
    conn = _connect(tmp_path / "legacy.db")
    try:
        conn.executescript(
            """
            CREATE TABLE books(id INTEGER PRIMARY KEY, title TEXT NOT NULL,
                created_at TEXT, updated_at TEXT);
            INSERT INTO books(id, title) VALUES(1, '旧书');
            CREATE TABLE timeline_events(id INTEGER PRIMARY KEY, book_id INTEGER,
                chapter_id INTEGER, story_time_label TEXT, description TEXT,
                sort_key REAL);
            INSERT INTO timeline_events(id, book_id, description)
                VALUES(1, 1, '旧事件');
            """
        )
        assert "schema_migrations" not in _table_names(conn)

        assert db.apply_migrations(conn) == ["001", "002", "003", "004", "005"]
        assert conn.execute("SELECT title FROM books WHERE id = 1").fetchone()["title"] == "旧书"
        event = conn.execute(
            "SELECT description, evidence_quote FROM timeline_events WHERE id = 1"
        ).fetchone()
        assert event["description"] == "旧事件"
        assert event["evidence_quote"] == ""
        assert db.apply_migrations(conn) == []
        assert conn.execute("SELECT COUNT(*) AS n FROM books").fetchone()["n"] == 1
    finally:
        conn.close()


def test_failed_migration_rolls_back_entirely(tmp_path: Path):
    conn = _connect(tmp_path / "broken.db")

    def ok(connection: sqlite3.Connection) -> None:
        connection.execute("CREATE TABLE first_ok(id INTEGER)")

    def bad(connection: sqlite3.Connection) -> None:
        connection.execute("CREATE TABLE second_should_rollback(id INTEGER)")
        raise RuntimeError("boom")

    try:
        with pytest.raises(RuntimeError, match="002"):
            db.apply_migrations(conn, (("001", ok), ("002", bad)))
        tables = _table_names(conn)
        assert "first_ok" in tables
        assert "second_should_rollback" not in tables
        versions = [
            row["version"]
            for row in conn.execute("SELECT version FROM schema_migrations").fetchall()
        ]
        assert versions == ["001"]
    finally:
        conn.close()


def _write_plugin(
    root: Path,
    plugin_id: str,
    *,
    migrations: dict[str, str] | None = None,
    backend: str = "def register(registry, ctx):\n    pass\n",
) -> None:
    directory = root / plugin_id
    (directory / "backend").mkdir(parents=True)
    (directory / "frontend").mkdir(parents=True)
    (directory / "plugin.json").write_text(
        json.dumps(
            {
                "id": plugin_id,
                "name": f"插件 {plugin_id}",
                "version": "0.1.0",
                "apiVersion": 1,
                "enabled": True,
                "backend": {"entry": "backend/plugin.py"},
                "frontend": {"entry": "frontend/index.tsx"},
            }
        ),
        encoding="utf-8",
    )
    (directory / "backend" / "plugin.py").write_text(backend, encoding="utf-8")
    (directory / "frontend" / "index.tsx").write_text(
        "export function register(ctx) {}\n", encoding="utf-8"
    )
    if migrations:
        (directory / "migrations").mkdir()
        for name, sql in migrations.items():
            (directory / "migrations" / name).write_text(sql, encoding="utf-8")


def test_plugin_migrations_are_recorded_and_idempotent(client, tmp_path: Path):
    _write_plugin(
        tmp_path,
        "demo",
        migrations={
            "001_init.sql": (
                "CREATE TABLE plugin_demo_notes(id INTEGER PRIMARY KEY, body TEXT);"
            ),
            "002_seed.sql": (
                "INSERT INTO plugin_demo_notes(id, body) VALUES(1, 'seed');"
            ),
        },
    )
    statuses = PluginManager(plugins_dir=tmp_path).load_all()
    assert statuses[0].backend_loaded is True
    assert statuses[0].error is None

    rows = db.query_all(
        "SELECT version FROM plugin_migrations WHERE plugin_id = ? ORDER BY version",
        ("demo",),
    )
    assert [row["version"] for row in rows] == ["001_init", "002_seed"]
    assert db.query_one("SELECT body FROM plugin_demo_notes WHERE id = 1")["body"] == "seed"

    # 再次启动不重复执行
    statuses = PluginManager(plugins_dir=tmp_path).load_all()
    assert statuses[0].backend_loaded is True
    count = db.query_one(
        "SELECT COUNT(*) AS n FROM plugin_migrations WHERE plugin_id = ?", ("demo",)
    )["n"]
    assert count == 2
    assert db.query_one("SELECT COUNT(*) AS n FROM plugin_demo_notes")["n"] == 1


def test_plugin_illegal_table_name_disables_only_that_plugin(client, tmp_path: Path):
    _write_plugin(
        tmp_path,
        "badmig",
        migrations={"001_bad.sql": "CREATE TABLE notes(id INTEGER PRIMARY KEY);"},
    )
    _write_plugin(tmp_path, "good")

    statuses = {status.id: status for status in PluginManager(plugins_dir=tmp_path).load_all()}
    assert statuses["badmig"].backend_loaded is False
    assert "plugin_badmig_" in (statuses["badmig"].error or "")
    assert statuses["good"].backend_loaded is True
    assert "notes" not in db.query_all(
        "SELECT name FROM sqlite_master WHERE type = 'table'"
    )[0].values()
    assert client.get("/api/books").status_code == 200
