from __future__ import annotations

import math
import os
import sys
import tempfile
import time
from pathlib import Path

import pytest

_TMP_DIR = Path(tempfile.mkdtemp(prefix="mojian-tests-"))
os.environ["MOJIAN_DB_PATH"] = str(_TMP_DIR / "test.db")
_CONFIG_PATH = _TMP_DIR / "config.yaml"
_CONFIG_PATH.write_text(
    "llm:\n"
    "  base_url: http://127.0.0.1:11434/v1\n"
    "  api_key: test-key\n"
    "  model: test-model\n"
    "retrieval:\n"
    "  vector_enabled: true\n"
    "  embedding_model: fake-model\n"
    "  fts_top_k: 8\n"
    "  vector_top_k: 8\n"
    "  rrf_k: 60\n"
    "  max_chunks_per_chapter: 4\n"
    "  vector_max_distance: 2.0\n",
    encoding="utf-8",
)
os.environ["MOJIAN_CONFIG"] = str(_CONFIG_PATH)

_PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))


@pytest.fixture(scope="session")
def client():
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture(autouse=True)
def fresh_database(client):
    from app import db
    from app.config import get_settings

    db.close()
    db_path = Path(get_settings().db_path)
    for suffix in ("", "-wal", "-shm"):
        candidate = Path(str(db_path) + suffix)
        if candidate.exists():
            candidate.unlink()
    db.init_db()
    yield


@pytest.fixture(autouse=True)
def fake_embeddings(monkeypatch):
    """测试不加载真实模型：用确定性的字符哈希向量替代 fastembed。"""
    from app.services import embeddings

    def fake_embed(texts: list[str]) -> list[list[float]]:
        vectors = []
        for text in texts:
            vector = [0.0] * 16
            for char in text or "":
                vector[ord(char) % 16] += 1.0
            norm = math.sqrt(sum(value * value for value in vector)) or 1.0
            vectors.append([value / norm for value in vector])
        return vectors

    monkeypatch.setattr(embeddings, "embed_texts", fake_embed)
    return fake_embed


@pytest.fixture
def create_book(client):
    def _create(title: str = "测试之书") -> dict:
        response = client.post("/api/books", json={"title": title})
        assert response.status_code == 200, response.text
        return response.json()

    return _create


@pytest.fixture
def create_chapter(client):
    def _create(book_id: int, title: str, sort_order: int, content: str = "") -> dict:
        response = client.post(
            f"/api/books/{book_id}/chapters",
            json={"title": title, "sort_order": sort_order},
        )
        assert response.status_code == 200, response.text
        chapter = response.json()
        if content:
            saved = client.put(
                f"/api/chapters/{chapter['id']}/content", json={"content": content}
            )
            assert saved.status_code == 200, saved.text
            chapter["content"] = content
            chapter["word_count"] = saved.json()["word_count"]
        return chapter

    return _create


@pytest.fixture
def analyze_chapter(client, wait_job):
    def _analyze(chapter_id: int) -> dict:
        response = client.post(f"/api/chapters/{chapter_id}/analyze")
        assert response.status_code == 202, response.text
        job = wait_job(response.json()["job_id"])
        return job

    return _analyze


@pytest.fixture
def wait_job(client):
    def _wait(job_id: int, timeout: float = 20.0) -> dict:
        deadline = time.time() + timeout
        last = None
        while time.time() < deadline:
            response = client.get(f"/api/jobs/{job_id}")
            assert response.status_code == 200, response.text
            last = response.json()
            if last["status"] in ("done", "error"):
                return last
            time.sleep(0.05)
        raise AssertionError(f"任务超时: {last}")

    return _wait


@pytest.fixture
def mock_llm(monkeypatch):
    """替换 app.llm.complete_json，测试管线而不真正请求模型。"""
    from app import llm as llm_module

    calls: list[dict] = []

    def install(handler):
        async def fake_complete_json(system: str, user: str):
            calls.append({"system": system, "user": user})
            return handler(system, user)

        monkeypatch.setattr(llm_module, "complete_json", fake_complete_json)
        return calls

    return install
