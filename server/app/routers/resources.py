from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from .. import db
from ..services import resources

router = APIRouter(tags=["resources"])


@router.get("/books/{book_id}/resources")
def book_resources(
    book_id: int, as_of_chapter: int | None = Query(default=None, ge=0)
) -> list[dict]:
    if not db.query_one("SELECT id FROM books WHERE id = ?", (book_id,)):
        raise HTTPException(status_code=404, detail="书籍不存在")
    return resources.aggregate_resources(book_id, as_of_chapter)


@router.get("/characters/{character_id}/resources")
def character_resources(
    character_id: int, as_of_chapter: int | None = Query(default=None, ge=0)
) -> list[dict]:
    character = db.query_one("SELECT id, book_id FROM characters WHERE id = ?", (character_id,))
    if not character:
        raise HTTPException(status_code=404, detail="人物不存在")
    return resources.aggregate_resources(
        int(character["book_id"]),
        as_of_chapter,
        holder_type="character",
        holder_id=character_id,
    )
