from __future__ import annotations

import re
from pathlib import Path

from .. import db
from ..utils import now_iso

_PREFIX_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(r"^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s(]+)", re.I),
        "table",
    ),
    (
        re.compile(
            r"^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+([^\s(]+)",
            re.I,
        ),
        "table",
    ),
    (re.compile(r"^ALTER\s+TABLE\s+([^\s(]+)", re.I), "table"),
    (re.compile(r"^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([^\s(]+)", re.I), "table"),
    (re.compile(r"^INSERT\s+INTO\s+([^\s(]+)", re.I), "table"),
    (re.compile(r"^UPDATE\s+([^\s(]+)", re.I), "table"),
    (re.compile(r"^DELETE\s+FROM\s+([^\s(]+)", re.I), "table"),
)


class PluginMigrationError(RuntimeError):
    """插件迁移文件不合法或执行失败。"""


def table_prefix(plugin_id: str) -> str:
    return "plugin_" + plugin_id.replace("-", "_").lower() + "_"


def _split_statements(sql: str) -> list[str]:
    cleaned = re.sub(r"--[^\n]*", "", sql or "")
    return [statement.strip() for statement in cleaned.split(";") if statement.strip()]


def _target_table(statement: str) -> str:
    for pattern, _kind in _PREFIX_RULES:
        match = pattern.match(statement.strip())
        if match:
            name = match.group(1).strip().strip("`\"[]")
            if "." in name:
                raise PluginMigrationError(f"插件迁移不允许跨 schema 操作：{name}")
            return name
    raise PluginMigrationError(
        "插件迁移包含不允许的语句（仅允许 CREATE/ALTER/DROP TABLE、"
        "CREATE INDEX 及自有表 DML）"
    )


def validate_statement(plugin_id: str, statement: str) -> None:
    prefix = table_prefix(plugin_id)
    table = _target_table(statement)
    if not table.lower().startswith(prefix):
        raise PluginMigrationError(
            f"插件迁移只能操作 {prefix}* 表，发现：{table}"
        )


def run_plugin_migrations(plugin_id: str, migrations_dir: Path | None) -> list[str]:
    """按文件名顺序执行插件 migrations/*.sql，并记录到 plugin_migrations。"""
    if migrations_dir is None or not migrations_dir.is_dir():
        return []
    files = sorted(
        (path for path in migrations_dir.glob("*.sql") if path.is_file()),
        key=lambda path: path.name,
    )
    if not files:
        return []

    applied = {
        str(row["version"])
        for row in db.query_all(
            "SELECT version FROM plugin_migrations WHERE plugin_id = ?", (plugin_id,)
        )
    }
    executed: list[str] = []
    for path in files:
        version = path.stem
        if version in applied:
            continue
        statements = _split_statements(path.read_text(encoding="utf-8"))
        try:
            for statement in statements:
                validate_statement(plugin_id, statement)
            with db.transaction() as conn:
                for statement in statements:
                    conn.execute(statement)
                conn.execute(
                    "INSERT INTO plugin_migrations(plugin_id, version, applied_at) "
                    "VALUES(?, ?, ?)",
                    (plugin_id, version, now_iso()),
                )
        except Exception as exc:
            raise PluginMigrationError(
                f"插件迁移失败 {path.name}：{exc}"
            ) from exc
        executed.append(version)
        applied.add(version)
    return executed
