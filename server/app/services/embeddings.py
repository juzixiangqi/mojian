from __future__ import annotations

import os
import threading

from ..config import get_settings


class EmbeddingError(RuntimeError):
    """嵌入模型加载或推理失败。"""


_model = None
_model_error: str | None = None
_lock = threading.Lock()


def embed_texts(texts: list[str]) -> list[list[float]]:
    """把文本批量转成向量；维度由模型实际输出决定。"""
    if not texts:
        return []
    model = _get_model()
    try:
        return [[float(value) for value in vector] for vector in model.embed(texts)]
    except Exception as exc:
        raise EmbeddingError(f"文本向量化失败：{exc}") from exc


def _get_model():
    global _model, _model_error
    if _model is not None:
        return _model
    with _lock:
        if _model is not None:
            return _model
        if _model_error is not None:
            raise EmbeddingError(_model_error)
        model_name = get_settings().retrieval.embedding_model
        try:
            _model = _build_model(model_name)
        except Exception as first_error:
            # 首次下载失败：改用 HF 镜像重试一次，仍失败则如实报错，不做静默降级。
            # huggingface_hub 在导入时就固化了 endpoint，且 fastembed 内部不暴露 endpoint 参数，
            # 因此先把模型快照下载到 fastembed 默认缓存，再由 fastembed 从本地缓存加载。
            try:
                _use_hf_mirror()
                _predownload_via_mirror(model_name)
                _model = _build_model(model_name)
            except Exception as second_error:
                _model_error = (
                    f"无法加载嵌入模型 {model_name}：{first_error}；"
                    f"使用 HF 镜像重试仍失败：{second_error}"
                )
                raise EmbeddingError(_model_error) from second_error
        return _model


HF_MIRROR_ENDPOINT = "https://hf-mirror.com"


def _use_hf_mirror() -> None:
    os.environ["HF_ENDPOINT"] = HF_MIRROR_ENDPOINT
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
    try:
        import huggingface_hub.constants as hf_constants

        hf_constants.ENDPOINT = HF_MIRROR_ENDPOINT
        hf_constants.HUGGINGFACE_CO_URL_TEMPLATE = (
            HF_MIRROR_ENDPOINT + "/{repo_id}/resolve/{revision}/{filename}"
        )
        hosts = set(getattr(hf_constants, "HF_URL_HOSTS", frozenset()))
        hosts.add("hf-mirror.com")
        hf_constants.HF_URL_HOSTS = frozenset(hosts)
    except Exception:  # pragma: no cover - 仅影响镜像重试
        pass


def _predownload_via_mirror(model_name: str) -> None:
    """用 huggingface_hub 从镜像下载完整快照到 fastembed 缓存目录。"""
    from fastembed import TextEmbedding
    from fastembed.common.utils import define_cache_dir
    from huggingface_hub import snapshot_download

    entry = next(
        (item for item in TextEmbedding.list_supported_models() if item["model"] == model_name),
        None,
    )
    if entry is None:
        raise EmbeddingError(f"fastembed 不支持模型 {model_name}")
    hf_source = (entry.get("sources") or {}).get("hf")
    if not hf_source:
        raise EmbeddingError(f"模型 {model_name} 没有可用的 HuggingFace 源")

    snapshot_download(
        repo_id=hf_source,
        cache_dir=str(define_cache_dir(None)),
        endpoint=HF_MIRROR_ENDPOINT,
    )


def _build_model(model_name: str):
    from fastembed import TextEmbedding

    return TextEmbedding(model_name=model_name)
