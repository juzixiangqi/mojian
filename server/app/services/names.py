from __future__ import annotations

from pypinyin import Style, lazy_pinyin

from .. import db
from ..serializers import loads_list


def toneless_pinyin(text: str) -> str:
    return "".join(lazy_pinyin(text, style=Style.NORMAL))


def is_one_char_homophone_variant(left: str, right: str) -> bool:
    """同音 + 一字之差：等长、仅一个位置不同且该字读音相同。"""
    left = (left or "").strip()
    right = (right or "").strip()
    if not left or not right or left == right:
        return False
    if len(left) != len(right) or len(left) < 2:
        return False
    diffs = [index for index, (a, b) in enumerate(zip(left, right)) if a != b]
    if len(diffs) != 1:
        return False
    index = diffs[0]
    return toneless_pinyin(left[index]) == toneless_pinyin(right[index])


def find_variant_candidates(book_id: int, name: str) -> list[dict]:
    name = (name or "").strip()
    if not name:
        return []
    candidates: list[dict] = []
    for row in db.query_all("SELECT * FROM characters WHERE book_id = ? ORDER BY id", (book_id,)):
        canonical = str(row["name"])
        if canonical == name:
            continue
        aliases = [str(alias) for alias in loads_list(row["aliases"])]
        if name in aliases:
            continue
        if is_one_char_homophone_variant(canonical, name):
            candidates.append(row)
    return candidates


def has_counter_evidence(content: str, canonical: str, variant: str) -> bool:
    """同一章里两个名字同时出现，视为可能是两个人，保守不合并。"""
    text = content or ""
    return bool(canonical) and bool(variant) and canonical in text and variant in text
