from __future__ import annotations

from app.llm import extract_json
from app.text import (
    chunk_ranges,
    detect_repetitions,
    find_quote,
    map_chunk_offsets,
    tokenize,
)


def test_chunk_ranges_respect_limit_and_overlap():
    content = "这是一个句子。" * 200
    ranges = chunk_ranges(content, 500, 50)
    assert ranges
    assert all(start < end for start, end in ranges)
    assert all(end - start <= 500 for start, end in ranges)
    assert ranges[0][0] == 0
    assert ranges[-1][1] == len(content)
    assert ranges[1][0] == ranges[0][1] - 50
    # 块文本是原文的精确子串，偏移可回溯
    for start, end in ranges:
        assert content[start:end]


def test_map_chunk_offsets_roundtrip():
    content = "甲乙丙丁。" * 120
    texts = [content[start:end] for start, end in chunk_ranges(content, 500, 50)]
    offsets = map_chunk_offsets(content, texts)
    assert offsets[0] == (0, len(texts[0]))
    for (start, end), text in zip(offsets, texts):
        assert content[start:end] == text


def test_extract_json_tolerates_fences_and_noise():
    assert extract_json('```json\n{"a": 1}\n```') == {"a": 1}
    assert extract_json('分析如下：{"issues": []} 希望有帮助') == {"issues": []}
    assert extract_json("这不是 JSON") is None
    assert extract_json('```\n[1,2,3]\n```') is None  # 只接受对象


def test_find_quote_and_repetition():
    content = "他抬起头看向远方，心中一片茫然。他抬起头看向远方，心中一片茫然。他抬起头看向远方，心中一片茫然。"
    assert find_quote(content, "抬起头看向远方") is not None
    assert find_quote(content, "他抬起头看") is not None
    assert find_quote(content, "根本不存在的句子") is None

    reps = detect_repetitions(content)
    assert reps
    assert reps[0]["excerpt"] in content
    assert content[reps[0]["start"] : reps[0]["end"]] == reps[0]["excerpt"]


def test_tokenize_for_query_filters_stopwords():
    tokens = tokenize("女主的妹妹是什么时候提到的", for_query=True)
    assert "妹妹" in tokens
    assert "什么" not in tokens
    assert "是" not in tokens
