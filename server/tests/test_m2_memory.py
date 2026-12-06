from __future__ import annotations


def test_progression_facts_close_previous_value(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("记忆层")
    ch1 = create_chapter(
        book["id"], "第一章", 1, "林砚在混战中右臂骨折，咬牙退到城门口。"
    )
    ch2 = create_chapter(
        book["id"], "第二章", 2, "三个月后，林砚的伤已经痊愈，重新提剑上路。"
    )

    def handler(system: str, user: str) -> dict:
        if "一致性校对" in system:
            return {"issues": []}
        if "右臂骨折" in user:
            return {
                "characters": [{"name": "林砚", "aliases": []}],
                "facts": [
                    {
                        "subject": "林砚",
                        "attribute": "伤势",
                        "value": "右臂骨折",
                        "evidence_quote": "林砚在混战中右臂骨折",
                    }
                ],
                "timeline": [{"story_time_label": "当夜", "description": "林砚受伤退守城门"}],
                "foreshadow_candidates": [],
            }
        return {
            "characters": [],
            "facts": [
                {
                    "subject": "林砚",
                    "attribute": "伤势",
                    "value": "痊愈",
                    "evidence_quote": "林砚的伤已经痊愈",
                }
            ],
            "timeline": [],
            "foreshadow_candidates": [],
        }

    calls = mock_llm(handler)

    job1 = analyze_chapter(ch1["id"])
    assert job1["status"] == "done", job1
    job2 = analyze_chapter(ch2["id"])
    assert job2["status"] == "done", job2

    # 分析第2章时，一致性上下文必须仍能看到第1章“右臂骨折”的旧事实
    consistency_prompts = [call["user"] for call in calls if "一致性校对" in call["system"]]
    chapter2_prompt = next(prompt for prompt in consistency_prompts if "三个月后" in prompt)
    assert "右臂骨折" in chapter2_prompt

    characters = client.get(f"/api/books/{book['id']}/characters").json()
    assert [item["name"] for item in characters] == ["林砚"]
    character_id = characters[0]["id"]

    facts = client.get(f"/api/characters/{character_id}/facts").json()
    assert len(facts) == 2
    old = next(item for item in facts if item["value"] == "右臂骨折")
    new = next(item for item in facts if item["value"] == "痊愈")
    assert old["valid_from_chapter"] == 1
    assert old["valid_to_chapter"] == 1
    assert old["source_chapter_id"] == ch1["id"]
    assert "右臂骨折" in old["source_excerpt"]
    assert new["valid_from_chapter"] == 2
    assert new["valid_to_chapter"] is None

    snapshot_1 = client.get(f"/api/characters/{character_id}/facts?as_of_chapter=1").json()
    assert [item["value"] for item in snapshot_1] == ["右臂骨折"]
    snapshot_2 = client.get(f"/api/characters/{character_id}/facts?as_of_chapter=2").json()
    assert [item["value"] for item in snapshot_2] == ["痊愈"]

    card = client.get(f"/api/characters/{character_id}").json()
    assert len(card["facts"]) == 2
    assert [item["chapter_id"] for item in card["appearances"]] == [ch1["id"], ch2["id"]]

    timeline = client.get(f"/api/books/{book['id']}/timeline").json()
    assert len(timeline) == 1
    assert timeline[0]["chapter_id"] == ch1["id"]
    assert timeline[0]["events"][0]["story_time_label"] == "当夜"

    # 同一章重复分析不应产生重复事实
    job3 = analyze_chapter(ch2["id"])
    assert job3["status"] == "done", job3
    facts_again = client.get(f"/api/characters/{character_id}/facts").json()
    assert len(facts_again) == 2


def test_character_patch_and_manual_fact(client, create_book, create_chapter, analyze_chapter, mock_llm):
    book = create_book("人物维护")
    chapter = create_chapter(book["id"], "第一章", 1, "顾长风提剑走入雨中。")

    def handler(system: str, user: str) -> dict:
        if "一致性校对" in system:
            return {"issues": []}
        return {
            "characters": [{"name": "顾长风", "aliases": ["长风"]}],
            "facts": [],
            "timeline": [],
            "foreshadow_candidates": [],
        }

    mock_llm(handler)
    assert analyze_chapter(chapter["id"])["status"] == "done"

    characters = client.get(f"/api/books/{book['id']}/characters").json()
    character_id = characters[0]["id"]

    response = client.patch(
        f"/api/characters/{character_id}",
        json={"aliases": ["长风", "顾少侠"], "description": "孤傲的剑客"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["aliases"] == ["长风", "顾少侠"]
    assert response.json()["description"] == "孤傲的剑客"

    response = client.post(
        f"/api/characters/{character_id}/facts",
        json={"attribute": "年龄", "value": "十七", "valid_from_chapter": 1},
    )
    assert response.status_code == 200, response.text
    fact = response.json()
    assert fact["subject_type"] == "character"
    assert fact["subject_id"] == character_id
    assert fact["valid_to_chapter"] is None

    facts = client.get(f"/api/characters/{character_id}/facts?as_of_chapter=1").json()
    assert [item["attribute"] for item in facts] == ["年龄"]


def test_settings_crud(client, create_book):
    book = create_book("设定测试")
    response = client.post(
        f"/api/books/{book['id']}/settings",
        json={
            "name": "青云宗",
            "type": "faction",
            "keys": ["青云", "宗门"],
            "content": "正道七大派之首。",
        },
    )
    assert response.status_code == 200, response.text
    setting = response.json()
    assert setting["keys"] == ["青云", "宗门"]
    assert setting["type"] == "faction"

    listed = client.get(f"/api/books/{book['id']}/settings").json()
    assert [item["name"] for item in listed] == ["青云宗"]

    response = client.post(
        f"/api/books/{book['id']}/settings",
        json={"name": "非法类型", "type": "weapon", "keys": [], "content": ""},
    )
    assert response.status_code == 422
    assert isinstance(response.json()["detail"], str)


def test_foreshadowing_crud(client, create_book):
    book = create_book("伏笔测试")
    created = client.post(
        f"/api/books/{book['id']}/foreshadowings",
        json={
            "title": "断剑上的刻痕",
            "description": "剑柄刻着一个陌生的姓。",
            "planted_excerpt": "剑柄上刻着一个“裴”字。",
            "expected_payoff": "揭示主角身世",
        },
    )
    assert created.status_code == 200, created.text
    foreshadow = created.json()
    assert foreshadow["status"] == "planted"

    response = client.patch(
        f"/api/foreshadowings/{foreshadow['id']}",
        json={"status": "advancing", "progress_notes": "第5章再次出现同款刻痕"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "advancing"

    advancing = client.get(f"/api/books/{book['id']}/foreshadowings?status=advancing").json()
    assert [item["id"] for item in advancing] == [foreshadow["id"]]
    planted = client.get(f"/api/books/{book['id']}/foreshadowings?status=planted").json()
    assert planted == []

    invalid = client.get(f"/api/books/{book['id']}/foreshadowings?status=unknown")
    assert invalid.status_code == 400


def test_timeline_event_links_open_timeline_issue(client, create_book, create_chapter):
    from app import db
    from app.utils import now_iso

    book = create_book("时间线关联")
    ch1 = create_chapter(book["id"], "第一章", 1, "夜半时分，林砚潜入书房。")
    ch2 = create_chapter(book["id"], "第二章", 2, "钟声响起。")
    timestamp = now_iso()

    def add_event(chapter_id, label, description, sort_key):
        return db.execute(
            """INSERT INTO timeline_events(book_id, chapter_id, story_time_label, description, sort_key)
               VALUES(?,?,?,?,?)""",
            (book["id"], chapter_id, label, description, sort_key),
        )

    def add_issue(chapter_id, quote, issue_type="timeline", status="open"):
        return db.execute(
            """INSERT INTO issues(chapter_id, type, severity, start_offset, end_offset,
                                  excerpt, message, evidence, status, created_at)
               VALUES(?,?, 'warning', 0, 0, ?, '测试问题', '[]', ?, ?)""",
            (chapter_id, issue_type, quote, status, timestamp),
        )

    add_event(ch1["id"], "子时", "林砚潜入书房", 0)
    add_event(ch1["id"], "丑时", "林砚离开", 1)
    add_event(ch1["id"], "寅时", "林砚回头张望", 2)
    add_event(ch1["id"], "卯时", "守卫大喊", 3)
    add_event(ch1["id"], "辰时", "钟声响起", 4)
    add_event(ch1["id"], "辰时", "钟声响起", 5)
    ch2_event_id = add_event(ch2["id"], "辰时", "钟声响起", 0)

    matched_issue_id = add_issue(ch1["id"], "夜半时分，林砚潜入书房。")
    add_issue(ch1["id"], "林砚离开", status="resolved")
    add_issue(ch1["id"], "林砚回头张望", issue_type="logic")
    add_issue(ch1["id"], "钟声响起")
    ch2_issue_id = add_issue(ch2["id"], "钟声响起。")

    timeline = client.get(f"/api/books/{book['id']}/timeline").json()
    group1 = next(item for item in timeline if item["chapter_id"] == ch1["id"])
    events = group1["events"]
    assert [event["description"] for event in events] == [
        "林砚潜入书房",
        "林砚离开",
        "林砚回头张望",
        "守卫大喊",
        "钟声响起",
        "钟声响起",
    ]
    assert events[0]["issue_id"] == matched_issue_id
    assert events[1]["issue_id"] is None  # resolved 的 issue 不关联
    assert events[2]["issue_id"] is None  # 非 timeline 类型不关联
    assert events[3]["issue_id"] is None  # 没有对应 issue
    assert events[4]["issue_id"] is None  # 同一 issue 命中两个事件，歧义不关联
    assert events[5]["issue_id"] is None

    group2 = next(item for item in timeline if item["chapter_id"] == ch2["id"])
    assert group2["events"][0]["id"] == ch2_event_id
    assert group2["events"][0]["issue_id"] == ch2_issue_id


def test_timeline_issue_matching_uses_similarity(client, create_book, create_chapter):
    from app import db
    from app.utils import now_iso

    book = create_book("相似度匹配")
    chapter = create_chapter(
        book["id"], "第一章", 1, "沈砚在值班桌上摊开了潮汐表。老周在码头修船。"
    )
    timestamp = now_iso()

    def add_event(description, sort_key):
        return db.execute(
            """INSERT INTO timeline_events(book_id, chapter_id, story_time_label, description, sort_key)
               VALUES(?,?,?,?,?)""",
            (book["id"], chapter["id"], "", description, sort_key),
        )

    def add_issue(quote):
        return db.execute(
            """INSERT INTO issues(chapter_id, type, severity, start_offset, end_offset,
                                  excerpt, message, evidence, status, created_at)
               VALUES(?, 'timeline', 'warning', 0, 0, ?, '时间线测试', '[]', 'open', ?)""",
            (chapter["id"], quote, timestamp),
        )

    event_a = add_event("沈砚在值班桌上摊开潮汐表", 0)
    event_b = add_event("老周在码头修船", 1)
    issue_a = add_issue("沈砚在值班桌上摊开了最后一卷潮汐表。")
    add_issue("海面起了大雾，能见度不足十米")

    timeline = client.get(f"/api/books/{book['id']}/timeline").json()
    events = {event["id"]: event for event in timeline[0]["events"]}
    assert events[event_a]["issue_id"] == issue_a
    assert events[event_b]["issue_id"] is None


def test_timeline_issue_links_by_evidence_quote(client, create_book, create_chapter):
    from app import db
    from app.utils import now_iso

    book = create_book("证据关联")
    chapter = create_chapter(
        book["id"],
        "第一章",
        1,
        "沈砚在值班桌上摊开潮汐表。信上的日期是雾月十七日，可今天明明是雾月十六日。",
    )
    timestamp = now_iso()
    event_id = db.execute(
        """INSERT INTO timeline_events(book_id, chapter_id, story_time_label,
                                       description, evidence_quote, sort_key)
           VALUES(?,?,?,?,?,?)""",
        (
            book["id"],
            chapter["id"],
            "雾月十六日",
            "主人公发现信件日期与当天不符",
            "信上的日期是雾月十七日，可今天明明是雾月十六日。",
            0,
        ),
    )
    issue_id = db.execute(
        """INSERT INTO issues(chapter_id, type, severity, start_offset, end_offset,
                              excerpt, message, evidence, status, created_at)
           VALUES(?, 'timeline', 'error', 0, 0, ?, '日期矛盾', '[]', 'open', ?)""",
        (chapter["id"], "信上的日期是雾月十七日，可今天明明是雾月十六日。", timestamp),
    )

    timeline = client.get(f"/api/books/{book['id']}/timeline").json()
    event = timeline[0]["events"][0]
    assert event["id"] == event_id
    assert event["evidence_quote"] == "信上的日期是雾月十七日，可今天明明是雾月十六日。"
    assert event["issue_id"] == issue_id


def test_timeline_issue_links_by_excerpt_when_no_evidence(client, create_book, create_chapter):
    from app import db
    from app.utils import now_iso

    book = create_book("摘录兜底")
    chapter = create_chapter(book["id"], "第一章", 1, "沈砚在值班桌上摊开了潮汐表。")
    timestamp = now_iso()
    event_id = db.execute(
        """INSERT INTO timeline_events(book_id, chapter_id, story_time_label,
                                       description, evidence_quote, sort_key)
           VALUES(?,?,?,?,?,?)""",
        (book["id"], chapter["id"], "", "沈砚在值班桌上摊开潮汐表", "", 0),
    )
    issue_id = db.execute(
        """INSERT INTO issues(chapter_id, type, severity, start_offset, end_offset,
                              excerpt, message, evidence, status, created_at)
           VALUES(?, 'timeline', 'warning', 0, 0, ?, '时间线', '[]', 'open', ?)""",
        (chapter["id"], "沈砚在值班桌上摊开了潮汐表。", timestamp),
    )

    timeline = client.get(f"/api/books/{book['id']}/timeline").json()
    assert timeline[0]["events"][0]["id"] == event_id
    assert timeline[0]["events"][0]["issue_id"] == issue_id


def test_timeline_issue_without_match_stays_null(client, create_book, create_chapter):
    from app import db
    from app.utils import now_iso

    book = create_book("无匹配")
    chapter = create_chapter(book["id"], "第一章", 1, "老周在码头修船。")
    db.execute(
        """INSERT INTO timeline_events(book_id, chapter_id, story_time_label,
                                       description, evidence_quote, sort_key)
           VALUES(?,?,?,?,?,?)""",
        (book["id"], chapter["id"], "", "老周在码头修船", "老周在码头修船", 0),
    )

    timeline = client.get(f"/api/books/{book['id']}/timeline").json()
    assert timeline[0]["events"][0]["issue_id"] is None


def test_timeline_issue_ambiguous_evidence_returns_null(client, create_book, create_chapter):
    from app import db
    from app.utils import now_iso

    book = create_book("歧义证据")
    chapter = create_chapter(book["id"], "第一章", 1, "信上的日期是雾月十七日。")
    for sort_key, description in enumerate(["第一次发现日期异常", "第二次发现日期异常"]):
        db.execute(
            """INSERT INTO timeline_events(book_id, chapter_id, story_time_label,
                                           description, evidence_quote, sort_key)
               VALUES(?,?,?,?,?,?)""",
            (book["id"], chapter["id"], "", description, "信上的日期是雾月十七日。", sort_key),
        )
    db.execute(
        """INSERT INTO issues(chapter_id, type, severity, start_offset, end_offset,
                              excerpt, message, evidence, status, created_at)
           VALUES(?, 'timeline', 'error', 0, 0, ?, '日期矛盾', '[]', 'open', ?)""",
        (chapter["id"], "信上的日期是雾月十七日。", now_iso()),
    )

    timeline = client.get(f"/api/books/{book['id']}/timeline").json()
    assert [event["issue_id"] for event in timeline[0]["events"]] == [None, None]


def test_timeline_extraction_grounds_evidence_quote(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("时间线证据")
    chapter = create_chapter(
        book["id"], "第一章", 1, "雾月十六日，沈砚在灯塔值班。他翻开潮汐表。"
    )

    def handler(system: str, user: str) -> dict:
        if "一致性校对" in system:
            return {"issues": []}
        return {
            "characters": [{"name": "沈砚", "aliases": []}],
            "facts": [],
            "timeline": [
                {
                    "story_time_label": "雾月十六日",
                    "description": "沈砚在灯塔值班",
                    "evidence_quote": "雾月十六日，沈砚在灯塔值班。",
                },
                {
                    "story_time_label": "未知",
                    "description": "另一段无法摘录的事件",
                    "evidence_quote": "书中并不存在的句子",
                },
            ],
            "relations": [],
            "foreshadow_candidates": [],
        }

    mock_llm(handler)
    assert analyze_chapter(chapter["id"])["status"] == "done"
    timeline = client.get(f"/api/books/{book['id']}/timeline").json()
    events = timeline[0]["events"]
    assert len(events) == 2
    assert events[0]["evidence_quote"] == "雾月十六日，沈砚在灯塔值班。"
    assert events[1]["evidence_quote"] == ""


def test_relations_latest_with_history(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    from app import db

    book = create_book("人物关系")
    ch1 = create_chapter(book["id"], "第一章", 1, "沈砚收陆知微为徒，二人以师徒相称。")
    ch2 = create_chapter(book["id"], "第二章", 2, "沈砚与陆知微反目成仇，师徒情分断绝。")

    def handler(system: str, user: str) -> dict:
        if "一致性校对" in system:
            return {"issues": []}
        if "收陆知微为徒" in user:
            return {
                "characters": [{"name": "沈砚", "aliases": []}, {"name": "陆知微", "aliases": []}],
                "facts": [],
                "timeline": [],
                "relations": [
                    {"from": "沈砚", "to": "陆知微", "label": "师徒", "evidence_quote": "沈砚收陆知微为徒"},
                    {"from": "沈砚", "to": "陆知微", "label": "师徒", "evidence_quote": "二人以师徒相称"},
                ],
                "foreshadow_candidates": [],
            }
        return {
            "characters": [],
            "facts": [],
            "timeline": [],
            "relations": [
                {"from": "沈砚", "to": "陆知微", "label": "师徒", "evidence_quote": "沈砚与陆知微反目成仇"},
                {"from": "陆知微", "to": "沈砚", "label": "仇敌", "evidence_quote": "反目成仇"},
                {"from": "陌生人", "to": "沈砚", "label": "路人", "evidence_quote": "沈砚与陆知微反目成仇"},
                {"from": "沈砚", "to": "陆知微", "label": "伪造", "evidence_quote": "原文中并不存在的句子"},
            ],
            "foreshadow_candidates": [],
        }

    mock_llm(handler)
    assert analyze_chapter(ch1["id"])["status"] == "done"
    assert analyze_chapter(ch2["id"])["status"] == "done"

    relations = client.get(f"/api/books/{book['id']}/relations").json()
    by_key = {(item["from_name"], item["to_name"], item["label"]): item for item in relations}
    assert set(by_key) == {("沈砚", "陆知微", "师徒"), ("陆知微", "沈砚", "仇敌")}

    expected_fields = {
        "id",
        "book_id",
        "from_character_id",
        "to_character_id",
        "from_name",
        "to_name",
        "label",
        "description",
        "valid_from_chapter",
        "source_chapter_id",
        "source_excerpt",
    }
    for item in relations:
        assert set(item) == expected_fields

    latest = by_key[("沈砚", "陆知微", "师徒")]
    assert latest["valid_from_chapter"] == 2
    assert latest["source_chapter_id"] == ch2["id"]
    assert "反目成仇" in latest["source_excerpt"]
    assert latest["description"] == ""

    history = db.query_all(
        "SELECT * FROM relations WHERE label = '师徒' ORDER BY valid_from_chapter"
    )
    assert len(history) == 2

    characters = client.get(f"/api/books/{book['id']}/characters").json()
    shen = next(item for item in characters if item["name"] == "沈砚")
    lu = next(item for item in characters if item["name"] == "陆知微")

    card = client.get(f"/api/characters/{shen['id']}").json()
    assert {item["label"] for item in card["relations"]} == {"师徒", "仇敌"}
    card_lu = client.get(f"/api/characters/{lu['id']}").json()
    assert {item["label"] for item in card_lu["relations"]} == {"师徒", "仇敌"}


def test_homophone_variant_merges_into_existing_character(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("同音合并")
    ch1 = create_chapter(book["id"], "第一章", 1, "沈砚在灯塔值班，陆知微在门口等候。")
    ch2 = create_chapter(book["id"], "第二章", 2, "沈研翻开潮汐表，陆知微问他停电的事。")

    def handler(system: str, user: str) -> dict:
        if "一致性校对" in system:
            return {"issues": []}
        if "沈研翻开潮汐表" in user:
            return {
                "characters": [{"name": "沈研", "aliases": []}],
                "facts": [
                    {
                        "subject": "沈研",
                        "attribute": "动作",
                        "value": "翻开潮汐表",
                        "evidence_quote": "沈研翻开潮汐表",
                    }
                ],
                "timeline": [],
                "relations": [
                    {
                        "from": "沈研",
                        "to": "陆知微",
                        "label": "调查对象",
                        "evidence_quote": "陆知微问他停电的事",
                    }
                ],
                "foreshadow_candidates": [],
            }
        return {
            "characters": [{"name": "沈砚", "aliases": []}, {"name": "陆知微", "aliases": []}],
            "facts": [],
            "timeline": [],
            "relations": [],
            "foreshadow_candidates": [],
        }

    mock_llm(handler)
    assert analyze_chapter(ch1["id"])["status"] == "done"
    job = analyze_chapter(ch2["id"])
    assert job["status"] == "done", job
    assert job["result"]["characters_merged"] == [{"name": "沈研", "into": "沈砚"}]
    assert job["result"]["characters_created"] == 0
    assert job["result"]["suspect_duplicates"] == []

    characters = client.get(f"/api/books/{book['id']}/characters").json()
    assert [item["name"] for item in characters] == ["沈砚", "陆知微"]
    shen = characters[0]
    assert "沈研" in shen["aliases"]

    card = client.get(f"/api/characters/{shen['id']}").json()
    assert any(fact["value"] == "翻开潮汐表" for fact in card["facts"])
    assert any(
        relation["label"] == "调查对象" and relation["from_name"] == "沈砚"
        for relation in card["relations"]
    )


def test_near_name_with_counter_evidence_stays_separate(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("同章两人")
    ch1 = create_chapter(book["id"], "第一章", 1, "沈砚在灯塔值班。")
    ch2 = create_chapter(book["id"], "第二章", 2, "沈砚看着沈研，两人都没有说话。")

    def handler(system: str, user: str) -> dict:
        if "一致性校对" in system:
            return {"issues": []}
        if "两人都没有说话" in user:
            return {
                "characters": [{"name": "沈研", "aliases": []}],
                "facts": [],
                "timeline": [],
                "relations": [],
                "foreshadow_candidates": [],
            }
        return {
            "characters": [{"name": "沈砚", "aliases": []}],
            "facts": [],
            "timeline": [],
            "relations": [],
            "foreshadow_candidates": [],
        }

    mock_llm(handler)
    assert analyze_chapter(ch1["id"])["status"] == "done"
    job = analyze_chapter(ch2["id"])
    assert job["status"] == "done"
    assert job["result"]["characters_created"] == 1
    assert job["result"]["characters_merged"] == []
    assert job["result"]["suspect_duplicates"][0]["name"] == "沈研"
    assert job["result"]["suspect_duplicates"][0]["candidates"] == ["沈砚"]

    characters = client.get(f"/api/books/{book['id']}/characters").json()
    assert {item["name"] for item in characters} == {"沈砚", "沈研"}


def test_same_name_reuses_existing_card(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("同名复用")
    ch1 = create_chapter(book["id"], "第一章", 1, "沈砚在灯塔值班。")
    ch2 = create_chapter(book["id"], "第二章", 2, "沈砚翻开了旧信。")

    def handler(system: str, user: str) -> dict:
        if "一致性校对" in system:
            return {"issues": []}
        return {
            "characters": [{"name": "沈砚", "aliases": []}],
            "facts": [],
            "timeline": [],
            "relations": [],
            "foreshadow_candidates": [],
        }

    mock_llm(handler)
    assert analyze_chapter(ch1["id"])["status"] == "done"
    job = analyze_chapter(ch2["id"])
    assert job["status"] == "done"
    assert job["result"]["characters_created"] == 0
    assert job["result"]["characters_merged"] == []
    characters = client.get(f"/api/books/{book['id']}/characters").json()
    assert [item["name"] for item in characters] == ["沈砚"]


def test_alias_already_exists_reuses_card(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("别名复用")
    ch1 = create_chapter(book["id"], "第一章", 1, "沈砚在灯塔值班。")
    ch2 = create_chapter(book["id"], "第二章", 2, "沈研翻开了旧信。")

    def handler(system: str, user: str) -> dict:
        if "一致性校对" in system:
            return {"issues": []}
        if "沈研翻开了旧信" in user:
            return {
                "characters": [{"name": "沈研", "aliases": []}],
                "facts": [],
                "timeline": [],
                "relations": [],
                "foreshadow_candidates": [],
            }
        return {
            "characters": [{"name": "沈砚", "aliases": ["沈研"]}],
            "facts": [],
            "timeline": [],
            "relations": [],
            "foreshadow_candidates": [],
        }

    mock_llm(handler)
    assert analyze_chapter(ch1["id"])["status"] == "done"
    job = analyze_chapter(ch2["id"])
    assert job["status"] == "done"
    assert job["result"]["characters_created"] == 0
    assert job["result"]["characters_merged"] == []
    assert job["result"]["suspect_duplicates"] == []
    characters = client.get(f"/api/books/{book['id']}/characters").json()
    assert [item["name"] for item in characters] == ["沈砚"]
    assert "沈研" in characters[0]["aliases"]
