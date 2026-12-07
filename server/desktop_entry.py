"""PyInstaller 入口：以桌面 sidecar 方式启动 FastAPI 后端。

配置、数据库与插件目录均由桌面壳通过环境变量注入：
MOJIAN_CONFIG / MOJIAN_DB_PATH / MOJIAN_PLUGINS_DIR。
"""
from __future__ import annotations

import multiprocessing

import uvicorn

from app.config import get_settings
from app.main import app


def main() -> None:
    settings = get_settings()
    uvicorn.run(app, host=settings.host, port=settings.port, log_level="info")


if __name__ == "__main__":
    multiprocessing.freeze_support()
    main()
