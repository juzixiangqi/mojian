from __future__ import annotations


def test_rrf_fuse_prefers_hits_in_both_lists():
    from app.services.retrieval import rrf_fuse

    fts_hits = [
        {"chunk_id": 1, "chapter_id": 1, "seq": 0, "text": "甲"},
        {"chunk_id": 2, "chapter_id": 2, "seq": 0, "text": "乙"},
    ]
    vector_hits = [
        {"chunk_id": 2, "chapter_id": 2, "seq": 0, "text": "乙"},
        {"chunk_id": 3, "chapter_id": 3, "seq": 0, "text": "丙"},
    ]
    fused = rrf_fuse(fts_hits, vector_hits, k=60)
    assert [hit["chunk_id"] for hit in fused] == [2, 1, 3]
    assert fused[0]["rrf_score"] > fused[1]["rrf_score"]


def test_diversify_dedupes_text_and_caps_chapter():
    from app.services.retrieval import diversify

    hits = [
        {"chunk_id": 1, "chapter_id": 1, "text": "重复段落"},
        {"chunk_id": 2, "chapter_id": 2, "text": "重复段落"},
        {"chunk_id": 3, "chapter_id": 1, "text": "第一章第二段"},
        {"chunk_id": 4, "chapter_id": 1, "text": "第一章第三段"},
    ]
    result = diversify(hits, limit=3, max_per_chapter=2)
    assert [hit["chunk_id"] for hit in result] == [1, 3]


def test_hybrid_search_includes_vector_only_chunk(
    client, create_book, create_chapter, monkeypatch
):
    from app.services import embeddings, retrieval

    book = create_book("混合检索")
    ch1 = create_chapter(book["id"], "第一章", 1, "苏晚棠在雨夜提起妹妹。")
    ch3 = create_chapter(book["id"], "第三章", 3, "顾长风在城墙巡视，收到一封无名信。")

    def fake_embed(texts):
        vectors = []
        for text in texts:
            if "她妹妹的事" in text or "无名信" in text:
                vectors.append([1.0, 0.0, 0.0, 0.0])
            elif "雨夜" in text:
                vectors.append([0.0, 1.0, 0.0, 0.0])
            else:
                vectors.append([0.0, 0.0, 1.0, 0.0])
        return vectors

    monkeypatch.setattr(embeddings, "embed_texts", fake_embed)

    hits = retrieval.hybrid_search(book["id"], "她妹妹的事")
    chapter_ids = {int(hit["chapter_id"]) for hit in hits}
    # FTS 命中第一章，向量命中第三章，融合后两者都应进入上下文
    assert ch1["id"] in chapter_ids
    assert ch3["id"] in chapter_ids


def test_hybrid_search_topk_order_snapshot(client, create_book, create_chapter):
    from app.services import retrieval

    book = create_book("顺序快照")
    for index, content in enumerate(
        [
            "苏晚棠在雨夜提起她妹妹的事。",
            "顾长风在城墙巡视，风很大。",
            "顾长风收到一封无名信，信里提到她妹妹的事。",
        ],
        start=1,
    ):
        create_chapter(book["id"], f"第{index}章", index, content)

    hits = retrieval.hybrid_search(book["id"], "她妹妹的事")
    assert [int(hit["chapter_id"]) for hit in hits] == [1, 3, 2]
    assert [round(float(hit["rrf_score"]), 6) for hit in hits] == [
        0.032787,
        0.032258,
        0.015873,
    ]
