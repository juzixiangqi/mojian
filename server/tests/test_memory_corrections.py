from __future__ import annotations


def _seed_character(
    client, create_book, create_chapter, analyze_chapter, mock_llm, title: str
) -> tuple[dict, dict]:
    book = create_book(title)
    chapter = create_chapter(book["id"], "第一章", 1, "顾长风提剑走入雨中。")

    def handler(system: str, user: str) -> dict:
        if "一致性校对" in system:
            return {"issues": []}
        return {
            "characters": [{"name": "顾长风", "aliases": []}],
            "facts": [],
            "timeline": [],
            "relations": [],
            "foreshadow_candidates": [],
        }

    mock_llm(handler)
    assert analyze_chapter(chapter["id"])["status"] == "done"
    characters = client.get(f"/api/books/{book['id']}/characters").json()
    return book, characters[0]


def _create_fact(
    client, character_id: int, value: str, from_chapter: int, to_chapter: int | None = None
) -> dict:
    response = client.post(
        f"/api/characters/{character_id}/facts",
        json={
            "attribute": "伤势",
            "value": value,
            "valid_from_chapter": from_chapter,
            "valid_to_chapter": to_chapter,
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_patch_fact_value_is_visible_in_all_read_paths(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    _, character = _seed_character(
        client, create_book, create_chapter, analyze_chapter, mock_llm, "修正事实"
    )
    fact = _create_fact(client, character["id"], "轻伤", 1)

    response = client.patch(f"/api/facts/{fact['id']}", json={"value": "重伤"})
    assert response.status_code == 200, response.text
    assert response.json()["value"] == "重伤"

    facts = client.get(f"/api/characters/{character['id']}/facts").json()
    assert [item["value"] for item in facts] == ["重伤"]
    snapshot = client.get(
        f"/api/characters/{character['id']}/facts", params={"as_of_chapter": 1}
    ).json()
    assert [item["value"] for item in snapshot] == ["重伤"]
    card = client.get(f"/api/characters/{character['id']}").json()
    assert [item["value"] for item in card["facts"]] == ["重伤"]


def test_patch_fact_extends_and_shortens_validity(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book, character = _seed_character(
        client, create_book, create_chapter, analyze_chapter, mock_llm, "修正有效期"
    )
    create_chapter(book["id"], "第二章", 2)
    create_chapter(book["id"], "第三章", 3)
    fact = _create_fact(client, character["id"], "轻伤", 1, 1)

    extended = client.patch(
        f"/api/facts/{fact['id']}", json={"valid_to_chapter": None}
    )
    assert extended.status_code == 200
    assert extended.json()["valid_to_chapter"] is None
    snapshot = client.get(
        f"/api/characters/{character['id']}/facts", params={"as_of_chapter": 3}
    ).json()
    assert len(snapshot) == 1

    shortened = client.patch(
        f"/api/facts/{fact['id']}", json={"valid_to_chapter": 2}
    )
    assert shortened.status_code == 200
    assert shortened.json()["valid_to_chapter"] == 2
    assert (
        client.get(
            f"/api/characters/{character['id']}/facts", params={"as_of_chapter": 2}
        ).json()
    )
    assert (
        client.get(
            f"/api/characters/{character['id']}/facts", params={"as_of_chapter": 3}
        ).json()
        == []
    )


def test_fact_overlap_returns_409_and_range_validation(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book, character = _seed_character(
        client, create_book, create_chapter, analyze_chapter, mock_llm, "区间校验"
    )
    for index in range(2, 6):
        create_chapter(book["id"], f"第{index}章", index)
    first = _create_fact(client, character["id"], "轻伤", 1, 2)
    second = _create_fact(client, character["id"], "重伤", 4, 5)

    conflict = client.patch(
        f"/api/facts/{second['id']}", json={"valid_from_chapter": 2}
    )
    assert conflict.status_code == 409
    detail = conflict.json()["detail"]
    assert "重叠" in detail
    assert f"id={first['id']}" in detail

    invalid_chapter = client.patch(
        f"/api/facts/{second['id']}", json={"valid_from_chapter": 99}
    )
    assert invalid_chapter.status_code == 400
    invalid_range = client.patch(
        f"/api/facts/{second['id']}",
        json={"valid_from_chapter": 5, "valid_to_chapter": 4},
    )
    assert invalid_range.status_code == 400

    # 不与第一条重叠时允许移动
    moved = client.patch(f"/api/facts/{second['id']}", json={"valid_from_chapter": 3})
    assert moved.status_code == 200
    assert moved.json()["valid_from_chapter"] == 3

    # 延长第一条至永久会与第二条重叠
    extend_conflict = client.patch(
        f"/api/facts/{first['id']}", json={"valid_to_chapter": None}
    )
    assert extend_conflict.status_code == 409
    unchanged = client.get(f"/api/characters/{character['id']}/facts").json()
    first_after = next(item for item in unchanged if item["id"] == first["id"])
    assert first_after["valid_to_chapter"] == 2


def test_delete_fact(client, create_book, create_chapter, analyze_chapter, mock_llm):
    _, character = _seed_character(
        client, create_book, create_chapter, analyze_chapter, mock_llm, "删除事实"
    )
    fact = _create_fact(client, character["id"], "轻伤", 1)

    response = client.delete(f"/api/facts/{fact['id']}")
    assert response.status_code == 204
    assert client.get(f"/api/characters/{character['id']}/facts").json() == []
    assert client.delete(f"/api/facts/{fact['id']}").status_code == 404


def test_setting_update_and_delete(client, create_book):
    book = create_book("设定维护")
    response = client.post(
        f"/api/books/{book['id']}/settings",
        json={
            "name": "雾港",
            "type": "location",
            "keys": ["雾港", "港口"],
            "content": "终年被雾笼罩。",
        },
    )
    assert response.status_code == 200
    setting_id = response.json()["id"]

    updated = client.patch(
        f"/api/settings/{setting_id}",
        json={
            "name": "雾港城",
            "type": "faction",
            "keys": ["雾港城", "港城"],
            "content": "由商会控制。",
        },
    )
    assert updated.status_code == 200, updated.text
    data = updated.json()
    assert data["name"] == "雾港城"
    assert data["type"] == "faction"
    assert data["keys"] == ["雾港城", "港城"]
    assert data["content"] == "由商会控制。"

    listed = client.get(f"/api/books/{book['id']}/settings").json()
    assert listed[0]["name"] == "雾港城"

    invalid_type = client.patch(f"/api/settings/{setting_id}", json={"type": "bad"})
    assert invalid_type.status_code == 422

    assert client.delete(f"/api/settings/{setting_id}").status_code == 204
    assert client.get(f"/api/books/{book['id']}/settings").json() == []
    assert client.patch(f"/api/settings/{setting_id}", json={"name": "x"}).status_code == 404


def test_analysis_reads_corrected_fact(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book, character = _seed_character(
        client, create_book, create_chapter, analyze_chapter, mock_llm, "分析读取修正"
    )
    chapter_two = create_chapter(book["id"], "第二章", 2, "顾长风在雨里捂着肩膀。")
    fact = _create_fact(client, character["id"], "轻伤", 1)
    patched = client.patch(
        f"/api/facts/{fact['id']}", json={"value": "右臂重伤"}
    )
    assert patched.status_code == 200

    calls: list[dict] = []

    def handler(system: str, user: str) -> dict:
        calls.append({"system": system, "user": user})
        if "一致性校对" in system:
            return {"issues": []}
        return {
            "characters": [],
            "facts": [],
            "timeline": [],
            "relations": [],
            "foreshadow_candidates": [],
        }

    mock_llm(handler)
    assert analyze_chapter(chapter_two["id"])["status"] == "done"
    consistency_prompts = [call["user"] for call in calls if "一致性校对" in call["system"]]
    assert consistency_prompts
    assert any("右臂重伤" in prompt for prompt in consistency_prompts)
    assert all("轻伤" not in prompt.replace("右臂重伤", "") for prompt in consistency_prompts)


def test_value_only_patch_allows_historical_overlap(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book, character = _seed_character(
        client, create_book, create_chapter, analyze_chapter, mock_llm, "历史重叠"
    )
    for index in range(2, 5):
        create_chapter(book["id"], f"第{index}章", index)
    first = _create_fact(client, character["id"], "轻伤", 1, 3)
    second = _create_fact(client, character["id"], "重伤", 2, 4)

    # 仅改值：即使两条事实本来重叠，也不应触发 409
    value_only = client.patch(f"/api/facts/{second['id']}", json={"value": "骨折"})
    assert value_only.status_code == 200, value_only.text
    assert value_only.json()["value"] == "骨折"
    assert value_only.json()["valid_from_chapter"] == 2

    # 改有效期且造成重叠：仍严格返回 409
    conflict = client.patch(
        f"/api/facts/{first['id']}", json={"valid_to_chapter": None}
    )
    assert conflict.status_code == 409
    assert "重叠" in conflict.json()["detail"]


def test_query_uses_corrected_memory_and_reports_conflict(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book, character = _seed_character(
        client, create_book, create_chapter, analyze_chapter, mock_llm, "问答用记忆"
    )
    chapter = create_chapter(
        book["id"], "第二章", 2, "顾长风右肩有旧伤，阴雨天便隐隐发疼。"
    )
    fact = _create_fact(client, character["id"], "右肩旧伤", 1)
    from app import db

    db.execute(
        "UPDATE facts SET source_chapter_id = ?, source_excerpt = ? WHERE id = ?",
        (chapter["id"], "右肩有旧伤", fact["id"]),
    )
    patched = client.patch(
        f"/api/facts/{fact['id']}", json={"value": "左肩旧伤（作者修正）"}
    )
    assert patched.status_code == 200

    calls: list[dict] = []

    def handler(system: str, user: str) -> dict:
        calls.append({"system": system, "user": user})
        return {
            "answer": (
                "根据作者确认的记忆，顾长风的旧伤在左肩 [片段1]；"
                "但正文写的是右肩，记忆与正文存在冲突。"
            ),
            "citations": [],
        }

    mock_llm(handler)
    response = client.post(
        f"/api/books/{book['id']}/query",
        json={"question": "顾长风的旧伤在哪一侧肩膀？"},
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert "左肩" in payload["answer"]
    assert "冲突" in payload["answer"]

    user_prompt = calls[-1]["user"]
    assert "【作者确认的记忆】" in user_prompt
    assert "左肩旧伤（作者修正）" in user_prompt
    assert "第2章" in user_prompt
    assert "顾长风" in user_prompt

    assert payload["citations"]
    citation = payload["citations"][0]
    assert citation["chapter_id"] == chapter["id"]
    chapter_row = client.get(f"/api/chapters/{chapter['id']}").json()
    assert chapter_row["content"][citation["start_offset"] : citation["end_offset"]] == citation["excerpt"]
