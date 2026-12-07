from __future__ import annotations


def test_organize_settings_returns_clean_drafts(client, create_book, mock_llm):
    book = create_book("设定整理")
    calls: list[str] = []

    def handler(_system: str, user: str) -> dict:
        calls.append(user)
        return {
            "items": [
                {
                    "name": " 雾港 ",
                    "type": "location",
                    "keys": ["雾港", "雾港", "港口"],
                    "content": " 终年有雾。 ",
                },
                {
                    "name": "潮汐会",
                    "type": "faction",
                    "keys": [],
                    "content": "控制港口的暗线。",
                },
                {"name": "  ", "type": "other", "keys": [], "content": "空名称应丢弃"},
                {
                    "name": "异兽",
                    "type": "monster",
                    "keys": ["异兽"],
                    "content": "非法分类回落到 other。",
                },
                {"name": "雾港", "type": "location", "keys": [], "content": "重复应丢弃"},
            ]
        }

    mock_llm(handler)
    response = client.post(
        f"/api/books/{book['id']}/settings/organize",
        json={"text": "【地点】雾港\n终年有雾。\n\n【势力】潮汐会"},
    )
    assert response.status_code == 200, response.text
    items = response.json()["items"]

    assert [item["name"] for item in items] == ["雾港", "潮汐会", "异兽"]
    assert items[0] == {
        "name": "雾港",
        "type": "location",
        "keys": ["雾港", "港口"],
        "content": "终年有雾。",
    }
    assert items[2]["type"] == "other"
    assert calls and "自由书写草稿" in calls[0]


def test_organize_settings_rejects_blank_text(client, create_book):
    book = create_book("设定整理空输入")
    response = client.post(
        f"/api/books/{book['id']}/settings/organize", json={"text": "   "}
    )
    assert response.status_code == 400
    assert "不能为空" in response.json()["detail"]
