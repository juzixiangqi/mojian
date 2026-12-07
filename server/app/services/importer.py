from __future__ import annotations

import codecs
import re
from typing import Any

from charset_normalizer import from_bytes

from .. import db
from ..config import get_settings
from ..text import chunk_ranges, count_words, fts_text
from ..utils import now_iso

MAX_FILE_BYTES = 10 * 1024 * 1024
# 分批写入的批大小：导入任务每批提交一次，进度可观测、中断后可续跑。
IMPORT_BATCH_SIZE = 200

_CN_NUM = "〇零一二三四五六七八九十百千万亿两"
_HEADING_RE = re.compile(
    rf"^\s*(?:"
    rf"第[{_CN_NUM}0-9]+[章节回卷](?:\s*[:：.\-、]?\s*[^\n]{{0,40}})?"
    rf"|(?:序章|楔子|引子|尾声|后记|番外(?:篇)?)(?:\s*[:：.\-、]?\s*[^\n]{{0,40}})?"
    rf"|Chapter\s+[0-9IVXLCivxlc]+(?:\s*[:：.\-]?\s*[^\n]{{0,40}})?"
    rf")\s*$",
    re.IGNORECASE,
)
_ALLOWED_NORMALIZED = {
    "utf_8",
    "utf_8_sig",
    "ascii",
    "gb2312",
    "gbk",
    "gb18030",
    "cp936",
    "big5",
}


class ImportError400(ValueError):
    """可读的导入错误，路由层转为 400。"""


def _looks_textual(text: str) -> bool:
    if not text:
        return False
    controls = sum(
        1 for ch in text if ord(ch) < 32 and ch not in "\n\r\t"
    )
    return controls / max(1, len(text)) <= 0.02 and "\x00" not in text


def decode_text(
    data: bytes, encoding: str | None = None
) -> tuple[str, str, bool, list[str]]:
    if not data:
        raise ImportError400("文件为空")
    if len(data) > MAX_FILE_BYTES:
        raise ImportError400("文件超过 10MB 限制")
    warnings: list[str] = []

    if encoding:
        try:
            codecs.lookup(encoding)
        except LookupError:
            raise ImportError400(f"不支持的编码：{encoding}") from None
        try:
            text = data.decode(encoding)
        except UnicodeDecodeError:
            raise ImportError400(f"文件无法按 {encoding} 解码") from None
        if not _looks_textual(text):
            raise ImportError400("文件内容不是可读文本（可能为二进制文件）")
        return text, encoding, False, warnings

    if data.startswith(b"\xef\xbb\xbf"):
        try:
            return data.decode("utf-8-sig"), "utf-8-sig", False, warnings
        except UnicodeDecodeError:
            pass

    try:
        text = data.decode("utf-8")
        if _looks_textual(text):
            return text, "utf-8", False, warnings
    except UnicodeDecodeError:
        pass

    match = from_bytes(data).best()
    if (
        match is not None
        and match.encoding
        and match.encoding.lower().replace("-", "_") in _ALLOWED_NORMALIZED
        # charset-normalizer 的 coherence/chaos 都是 0-100 的百分比：
        # chaos=0 表示按该编码可完整解码，coherence 太低说明只是蒙对，交给 GB18030 兜底。
        and (match.percent_chaos or 0) == 0
        and (match.percent_coherence or 0) >= 10
    ):
        try:
            text = data.decode(match.encoding)
        except (LookupError, UnicodeDecodeError):
            text = ""
        if _looks_textual(text):
            return text, match.encoding, False, warnings

    try:
        text = data.decode("gb18030")
    except UnicodeDecodeError:
        text = ""
    if _looks_textual(text):
        warnings.append("编码识别置信度低，已按 GB18030 回退")
        return text, "gb18030", True, warnings

    raise ImportError400("无法识别文件编码，请另存为 UTF-8 或 GB18030 后重试")


def suggested_title(filename: str) -> str:
    name = (filename or "").replace("\\", "/").rsplit("/", 1)[-1]
    stem = name.rsplit(".", 1)[0] if "." in name else name
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", stem).strip()
    stem = re.sub(r"\s+", " ", stem)[:100].strip()
    return stem or "未命名作品"


def _normalize_text(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def split_chapters(
    text: str, *, fallback_title: str, mode: str = "auto"
) -> tuple[list[dict[str, Any]], list[str]]:
    """按常见中文标题拆分章节；标题行不计入正文。"""
    warnings: list[str] = []
    text = _normalize_text(text)
    if not text.strip():
        raise ImportError400("文件没有可导入的正文")
    if mode == "single":
        return [
            {"title": fallback_title, "content": text.strip()}
        ], ["按单章模式导入，未进行章节拆分"]
    if mode not in ("auto", "single"):
        raise ImportError400("split 只能是 auto 或 single")

    lines = text.splitlines()
    headings: list[tuple[int, str]] = []
    for index, line in enumerate(lines):
        stripped = line.strip()
        if not stripped or len(stripped) > 60:
            continue
        if _HEADING_RE.match(stripped):
            headings.append((index, stripped))

    if not headings:
        return [
            {"title": fallback_title, "content": text.strip()}
        ], ["未识别到章节标题，将作为单章导入"]

    chapters: list[dict[str, Any]] = []
    first_heading = headings[0][0]
    preamble = "\n".join(lines[:first_heading]).strip()
    if preamble:
        chapters.append({"title": "前言", "content": preamble})
        warnings.append("首个章节标题前的内容已作为「前言」导入")
    for position, (line_index, title) in enumerate(headings):
        end_line = (
            headings[position + 1][0] if position + 1 < len(headings) else len(lines)
        )
        content = "\n".join(lines[line_index + 1 : end_line]).strip()
        if not content:
            warnings.append(f"章节「{title}」内容为空，已跳过")
            continue
        chapters.append({"title": title, "content": content})

    if not chapters:
        raise ImportError400("没有可导入的非空章节")
    return chapters, warnings


def preview_txt(data: bytes, filename: str, encoding: str | None = None) -> dict[str, Any]:
    text, used_encoding, fallback, warnings = decode_text(data, encoding)
    title = suggested_title(filename)
    chapters, split_warnings = split_chapters(text, fallback_title=title)
    warnings.extend(split_warnings)
    payload = []
    for index, chapter in enumerate(chapters, start=1):
        payload.append(
            {
                "index": index,
                "title": chapter["title"],
                "char_count": len(chapter["content"]),
                "preview": " ".join(chapter["content"].split())[:80],
            }
        )
    return {
        "encoding": used_encoding,
        "encoding_fallback": fallback,
        "total_chars": len(text),
        "suggested_title": title,
        "chapters": payload,
        "warnings": warnings,
    }


def _unique_title(conn, base: str) -> str:
    existing = {
        row["title"]
        for row in conn.execute("SELECT title FROM books").fetchall()
    }
    if base not in existing:
        return base
    index = 2
    while f"{base}（{index}）" in existing:
        index += 1
    return f"{base}（{index}）"


def insert_chapter_range(
    conn,
    book_id: int,
    chapters: list[dict[str, Any]],
    start: int,
    end: int,
    timestamp: str,
) -> int:
    """把 chapters[start:end] 写入数据库，返回实际写入的结束下标。

    每一批调用方自行包事务；中断后按已写入章节数继续，不会重复插入。
    """
    settings = get_settings()
    stop = min(end, len(chapters))
    for offset in range(max(0, start), stop):
        chapter = chapters[offset]
        content = chapter["content"]
        chapter_id = conn.execute(
            """INSERT INTO chapters(book_id, title, sort_order, content, word_count,
                                    created_at, updated_at)
               VALUES(?,?,?,?,?,?,?)""",
            (
                book_id,
                chapter["title"][:200],
                offset + 1,
                content,
                count_words(content),
                timestamp,
                timestamp,
            ),
        ).lastrowid
        ranges = chunk_ranges(
            content, settings.max_chunk_chars, settings.chunk_overlap
        )
        for seq, (chunk_start, chunk_end) in enumerate(ranges):
            text_piece = content[chunk_start:chunk_end]
            chunk_id = conn.execute(
                "INSERT INTO chunks(chapter_id, seq, text) VALUES(?,?,?)",
                (chapter_id, seq, text_piece),
            ).lastrowid
            conn.execute(
                "INSERT INTO chunks_fts(rowid, text) VALUES(?,?)",
                (chunk_id, fts_text(text_piece)),
            )
    return stop


def import_txt(
    data: bytes,
    filename: str,
    *,
    title: str | None = None,
    split: str = "auto",
    encoding: str | None = None,
) -> dict[str, Any]:
    text, used_encoding, fallback, warnings = decode_text(data, encoding)
    book_title = (title or "").strip() or suggested_title(filename)
    book_title = book_title[:100]
    chapters, split_warnings = split_chapters(
        text, fallback_title=book_title, mode=split
    )
    warnings.extend(split_warnings)
    warnings.append(
        "向量索引已跳过（index_status=fts_only），将在首次保存正文或重新分析时补齐"
    )

    timestamp = now_iso()
    with db.transaction() as conn:
        final_title = _unique_title(conn, book_title)
        book_id = conn.execute(
            "INSERT INTO books(title, created_at, updated_at) VALUES(?,?,?)",
            (final_title, timestamp, timestamp),
        ).lastrowid
        insert_chapter_range(conn, book_id, chapters, 0, len(chapters), timestamp)

    return {
        "book_id": int(book_id),
        "chapters_created": len(chapters),
        "total_chars": len(text),
        "index_status": "fts_only",
        "warnings": warnings,
    }
