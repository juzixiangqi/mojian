from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

SettingType = Literal["faction", "location", "item", "system", "other"]
ForeshadowStatus = Literal["planted", "advancing", "paid_off", "abandoned"]


class BookCreate(BaseModel):
    title: str = Field(min_length=1)


class ChapterCreate(BaseModel):
    title: str = Field(min_length=1)
    sort_order: int | None = None


class ChapterContentUpdate(BaseModel):
    content: str = ""
    base_updated_at: str | None = None


class CharacterPatch(BaseModel):
    name: str | None = None
    aliases: list[str] | None = None
    description: str | None = None


class FactCreate(BaseModel):
    attribute: str = Field(min_length=1)
    value: str = Field(min_length=1)
    valid_from_chapter: int
    valid_to_chapter: int | None = None


class FactPatch(BaseModel):
    value: str | None = None
    valid_from_chapter: int | None = None
    valid_to_chapter: int | None = None


class SettingCreate(BaseModel):
    name: str = Field(min_length=1)
    type: SettingType = "other"
    keys: list[str] = Field(default_factory=list)
    content: str = ""


class SettingPatch(BaseModel):
    name: str | None = None
    type: SettingType | None = None
    keys: list[str] | None = None
    content: str | None = None


class SettingOrganizeRequest(BaseModel):
    text: str = Field(min_length=1, max_length=20000)


class ForeshadowCreate(BaseModel):
    title: str = Field(min_length=1)
    description: str = ""
    planted_chapter_id: int | None = None
    planted_excerpt: str = ""
    expected_payoff: str = ""
    progress_notes: str = ""
    status: ForeshadowStatus = "planted"


class ForeshadowPatch(BaseModel):
    title: str | None = None
    description: str | None = None
    planted_chapter_id: int | None = None
    planted_excerpt: str | None = None
    expected_payoff: str | None = None
    progress_notes: str | None = None
    status: ForeshadowStatus | None = None


class IssuePatch(BaseModel):
    status: str = Field(min_length=1)


class QueryRequest(BaseModel):
    question: str = Field(min_length=1)


class BatchAnalyzeRequest(BaseModel):
    chapter_ids: list[int] | None = None
    include_analyzed: bool = False
