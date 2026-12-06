from __future__ import annotations

import re


def test_query_returns_grounded_citations(
    client, create_book, create_chapter, mock_llm
):
    book = create_book("问答测试")
    content = (
        "雨下了一整夜。苏晚晴坐在窗前，对侍女提起自己的妹妹苏晚棠，"
        "说她们已经三年没有见面了。\n\n第二天清晨，顾长风来到府上拜访。"
    )
    chapter = create_chapter(book["id"], "第一章", 1, content)

    def handler(system: str, user: str) -> dict:
        chunk_id = int(re.search(r"chunk_id=(\d+)", user).group(1))
        return {
            "answer": "苏晚晴在雨夜对侍女提到妹妹苏晚棠，说两人已三年未见。[片段1]",
            "citations": [{"chunk_id": chunk_id}],
        }

    mock_llm(handler)
    response = client.post(
        f"/api/books/{book['id']}/query", json={"question": "女主是什么时候提到她妹妹的？"}
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert "三年" in data["answer"]
    assert len(data["citations"]) == 1
    citation = data["citations"][0]
    assert citation["chapter_id"] == chapter["id"]
    assert citation["end_offset"] > citation["start_offset"]
    assert content[citation["start_offset"] : citation["end_offset"]] == citation["excerpt"]
    assert "妹妹" in citation["excerpt"]


def test_citation_ids_follow_answer_references():
    from app.services.qa import collect_cited_chunk_ids

    hits = [
        {"chunk_id": 11, "chapter_id": 1},
        {"chunk_id": 22, "chapter_id": 2},
    ]
    ids = collect_cited_chunk_ids("结论见[片段1]与片段2，另见片段9。", hits, [11])
    assert ids == [11, 22]

    assert collect_cited_chunk_ids("没有引用片段。", hits, [999, "bad"]) == []


def test_query_without_hits_does_not_call_llm(
    client, create_book, create_chapter, mock_llm, monkeypatch
):
    from app.services import vectors

    book = create_book("无命中")
    create_chapter(book["id"], "第一章", 1, "顾长风独闯黑风寨，一剑击退群盗。")
    calls = mock_llm(lambda system, user: {"answer": "不应被调用", "citations": []})
    monkeypatch.setattr(vectors, "is_enabled", lambda: False)

    response = client.post(
        f"/api/books/{book['id']}/query", json={"question": "火星殖民计划的进展如何？"}
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["answer"] == "原文中未找到相关内容。"
    assert data["citations"] == []
    assert calls == []


def test_query_ignores_invalid_citation_ids(
    client, create_book, create_chapter, mock_llm
):
    book = create_book("引用校验")
    chapter = create_chapter(book["id"], "第一章", 1, "苏晚晴提到妹妹苏晚棠。")

    mock_llm(
        lambda system, user: {
            "answer": "提到妹妹。",
            "citations": [{"chunk_id": 999999}],
        }
    )
    response = client.post(f"/api/books/{book['id']}/query", json={"question": "妹妹"})
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["citations"] == []
    assert data["answer"]


def test_query_book_not_found(client):
    response = client.post("/api/books/9999/query", json={"question": "妹妹"})
    assert response.status_code == 404
    assert isinstance(response.json()["detail"], str)
