from __future__ import annotations

import hashlib
import logging
import re

import jieba

jieba.setLogLevel(logging.WARNING)

_WS_RE = re.compile(r"\s+")

# 句子/段落边界，用于切分 chunk
_SENTENCE_ENDS = set("。！？!?；;…”’」』\n")

# 仅用于检索的常见停用词，避免 FTS 查询被泛词淹没
_STOPWORDS = {
    "的", "了", "是", "在", "和", "与", "及", "或", "也", "就", "都", "而", "但", "却", "又",
    "很", "更", "最", "不", "没", "没有", "我", "你", "他", "她", "它", "我们", "你们", "他们",
    "她们", "咱们", "自己", "这", "那", "这个", "那个", "这些", "那些", "什么", "怎么", "怎样",
    "如何", "为什么", "哪个", "哪里", "谁", "时候", "一下", "一些", "一个", "一种", "有", "会",
    "能", "要", "把", "被", "让", "给", "对", "从", "为", "以", "于", "之", "其", "着", "过",
    "地", "得", "吗", "呢", "啊", "呀", "吧", "哦", "嗯", "然后", "因为", "所以", "如果", "虽然",
    "但是", "已经", "还是", "就是", "可以", "可能", "应该", "需要", "关于", "以及", "并且", "而且",
    "现在", "之前", "之后", "时候", "是不是", "有没有", "发生", "什么",
}

_PUNCT_CHARS = set("，。！？、；：“”‘’（）《》〈〉【】〔〕…—·,.!?;:\"'()[]{}<>~`@#$%^&*+=|\\/ \t\r\n")


def count_words(text: str) -> int:
    """中文小说按非空白字符计数。"""
    return len(_WS_RE.sub("", text or ""))


def content_hash(content: str) -> str:
    """正文指纹，用于判断分析/摘要是否过期。"""
    return hashlib.sha256((content or "").encode("utf-8")).hexdigest()


def _is_cjk(ch: str) -> bool:
    return "\u3400" <= ch <= "\u9fff"


def _clean_token(token: str) -> str:
    token = (token or "").strip()
    if not token:
        return ""
    if all(ch in _PUNCT_CHARS for ch in token):
        return ""
    return token


def tokenize(text: str, *, for_query: bool = False) -> list[str]:
    """jieba 分词；for_query=True 时额外用搜索模式切子词并过滤停用词。"""
    if not text:
        return []
    raw_tokens = jieba.cut_for_search(text) if for_query else jieba.lcut(text)
    tokens: list[str] = []
    for token in raw_tokens:
        token = _clean_token(token)
        if not token:
            continue
        if for_query and token.lower() in _STOPWORDS:
            continue
        tokens.append(token)
    return tokens


def fts_text(text: str) -> str:
    """写入 FTS 索引的分词文本（token 以空格分隔，unicode61 会按词建索引）。"""
    return " ".join(tokenize(text))


def fts_match_query(question: str, max_terms: int = 24) -> str | None:
    """把自然语言问题转成 FTS5 MATCH 表达式：词 OR，CJK 词加前缀匹配以兜底分词差异。"""
    terms: list[str] = []
    seen: set[str] = set()
    for token in tokenize(question, for_query=True):
        key = token.lower()
        if key in seen:
            continue
        seen.add(key)
        terms.append(token)
        if len(terms) >= max_terms:
            break
    if not terms:
        return None
    parts = []
    for token in terms:
        escaped = token.replace('"', '""')
        if _is_cjk(token[0]) and len(token) >= 2:
            parts.append(f'"{escaped}"*')
        else:
            parts.append(f'"{escaped}"')
    return " OR ".join(parts)


def chunk_ranges(content: str, max_len: int = 500, overlap: int = 50) -> list[tuple[int, int]]:
    """按段落/句子边界切块，块长不超过 max_len，相邻块重叠约 overlap 字符。

    返回的是 [start, end) 字符区间，chunk 文本即为 content[start:end]，
    因此后续可以把 chunk 精确定位回章节原文。
    """
    content = content or ""
    n = len(content)
    if n == 0:
        return []
    max_len = max(50, max_len)
    overlap = max(0, min(overlap, max_len // 2))
    ranges: list[tuple[int, int]] = []
    start = 0
    while start < n:
        end = min(start + max_len, n)
        if end < n:
            window_start = start + max_len // 2
            cut = -1
            for pos in range(end, window_start - 1, -1):
                if content[pos - 1] in _SENTENCE_ENDS:
                    cut = pos
                    break
            if cut > start:
                end = cut
        if content[start:end].strip():
            ranges.append((start, end))
        if end >= n:
            break
        next_start = end - overlap
        if next_start <= start:
            next_start = end
        start = next_start
    return ranges


def map_chunk_offsets(content: str, chunk_texts: list[str]) -> list[tuple[int, int]]:
    """按 seq 顺序把 chunk 文本映射回章节字符区间。"""
    content = content or ""
    offsets: list[tuple[int, int]] = []
    cursor = 0
    for text in chunk_texts:
        idx = content.find(text, cursor) if text else -1
        if idx < 0:
            idx = content.find(text) if text else -1
        if idx < 0:
            offsets.append((0, 0))
            continue
        offsets.append((idx, idx + len(text)))
        cursor = idx + max(1, len(text) - 50)
    return offsets


def find_quote(text: str, quote: str) -> tuple[int, int] | None:
    """在章节全文中定位引文；失败时尝试用前缀兜底，完全无法落地则返回 None。"""
    content = text or ""
    q = (quote or "").strip()
    if not q or not content:
        return None
    idx = content.find(q)
    if idx >= 0:
        return idx, min(len(content), idx + len(q))
    for size in (40, 20, 10):
        if len(q) <= size:
            continue
        probe = q[:size].strip()
        if len(probe) < 6:
            continue
        idx = content.find(probe)
        if idx >= 0:
            return idx, min(len(content), idx + len(q))
    return None


def _overlaps(a_start: int, a_end: int, b_start: int, b_end: int) -> bool:
    return a_start < b_end and b_start < a_end


def detect_repetitions(
    text: str,
    n: int = 5,
    min_count: int = 3,
    limit: int = 8,
) -> list[dict]:
    """本地 n-gram 重复用词检测（不调用 LLM）。"""
    content = text or ""
    if len(content) < n * min_count:
        return []
    positions: dict[str, list[int]] = {}
    for i in range(len(content) - n + 1):
        gram = content[i : i + n]
        if any(ch.isspace() for ch in gram):
            continue
        if not all(_is_cjk(ch) or ch.isalnum() for ch in gram):
            continue
        positions.setdefault(gram, []).append(i)
    candidates = [(gram, occ) for gram, occ in positions.items() if len(occ) >= min_count]
    candidates.sort(key=lambda item: (-len(item[1]), item[1][0]))
    results: list[dict] = []
    taken: list[tuple[int, int]] = []
    for gram, occ in candidates:
        if any(_overlaps(occ[0], occ[0] + n, start, end) for start, end in taken):
            continue
        taken.append((occ[0], occ[0] + n))
        results.append(
            {
                "start": occ[0],
                "end": occ[0] + n,
                "excerpt": gram,
                "message": f"『{gram}』在本章重复出现 {len(occ)} 次，注意用词重复。",
            }
        )
        if len(results) >= limit:
            break
    return results
