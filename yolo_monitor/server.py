"""HTTP 伺服器：靜態網頁與 JSON API（只用標準函式庫）。

GET  /api/status            目前狀態、設定、各段統計、系統資源
GET  /api/history?since=N   每張圖的耗時紀錄（畫趨勢圖）
GET  /api/options           可選的模型、檔案、窗函數、bladeRF 裝置、主系統 RF 參數
GET  /api/detections         多頻點偵測頁：每個中心頻率最新／最近一次有偵測的結果
GET  /api/image/<spectrogram|model_input>.jpg?seq=N&rotate=0|1&boxes=0|1&cmap=viridis&size=900&narrow=220
                            seq 省略＝最新；指定的 seq 已不在記憶體回 404。回應標頭 X-Frame-Seq
GET  /api/export            匯出目前統計（JSON 下載）
POST /api/start | /api/stop | /api/stats/reset | /api/snapshot
POST /api/settings          JSON patch，例如 {"spectrogram": {"fft_size": 512}}
"""

from __future__ import annotations

import json
import logging
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from . import __version__
from .config import SettingsError
from .model import ModelError
from .pipeline import Engine
from .render import COLORMAPS
from .sources import SourceError

logger = logging.getLogger("yolo_monitor.server")

STATIC_DIR = Path(__file__).parent / "static"
STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/detections": ("detections.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/detections.js": ("detections.js", "text/javascript; charset=utf-8"),
    "/help.js": ("help.js", "text/javascript; charset=utf-8"),
    "/charts.js": ("charts.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
}
IMAGES = {"/api/image/spectrogram.jpg": "spectrogram", "/api/image/model_input.jpg": "model_input"}
MAX_BODY = 64 * 1024
IMAGE_SIZE_RANGE = (240, 1800)


def _json_default(obj):
    try:
        import numpy as np
        if isinstance(obj, np.generic):
            return obj.item()
        if isinstance(obj, np.ndarray):
            return obj.tolist()
    except Exception:
        pass
    if isinstance(obj, float):
        return None
    return str(obj)


def _clean(obj):
    """NaN / inf → None，避免產生非法 JSON。"""
    if isinstance(obj, float):
        return obj if obj == obj and obj not in (float("inf"), float("-inf")) else None
    if isinstance(obj, dict):
        return {k: _clean(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_clean(v) for v in obj]
    return obj


class Handler(BaseHTTPRequestHandler):
    server_version = f"YoloRecognizeMonitor/{__version__}"
    engine: Engine = None  # 由 make_server 設定

    def log_message(self, fmt, *args):
        logger.debug("%s - %s", self.address_string(), fmt % args)

    # ── 回應 ────────────────────────────────────────────────────────────
    def _send(self, status: int, body: bytes, ctype: str, extra: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, data, status: int = 200, extra: dict | None = None) -> None:
        body = json.dumps(_clean(data), ensure_ascii=False, default=_json_default).encode()
        self._send(status, body, "application/json; charset=utf-8", extra)

    def _error(self, status: int, message: str) -> None:
        self._json({"error": message}, status)

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            raise SettingsError("請求內容太大")
        if length == 0:
            return {}
        if "application/json" not in (self.headers.get("Content-Type") or ""):
            raise SettingsError("Content-Type 必須是 application/json")
        try:
            data = json.loads(self.rfile.read(length))
        except ValueError:
            raise SettingsError("JSON 格式錯誤") from None
        if not isinstance(data, dict):
            raise SettingsError("必須是 JSON 物件")
        return data

    # ── 路由 ────────────────────────────────────────────────────────────
    def do_GET(self):  # noqa: N802
        url = urlparse(self.path)
        query = parse_qs(url.query)
        try:
            if url.path in STATIC_FILES:
                name, ctype = STATIC_FILES[url.path]
                return self._send(200, (STATIC_DIR / name).read_bytes(), ctype)
            if url.path == "/api/status":
                return self._json(self.engine.status())
            if url.path == "/api/history":
                since = _int(query, "since", 0)
                return self._json(self.engine.history(since))
            if url.path == "/api/options":
                return self._json(self.engine.options())
            if url.path == "/api/detections":
                return self._json(self.engine.detections_view())
            if url.path in IMAGES:
                cmap = (query.get("cmap") or ["viridis"])[0]
                if cmap not in COLORMAPS:
                    return self._error(400, "未知的色階")
                seq = _int(query, "seq", -1)
                lo, hi = IMAGE_SIZE_RANGE
                size = min(max(_int(query, "size", 900), lo), hi)
                narrow = min(max(_int(query, "narrow", 220), 32), size)
                out = self.engine.render_image(IMAGES[url.path], seq=seq if seq >= 0 else None,
                                               rotate=_int(query, "rotate", 0) == 1,
                                               boxes=_int(query, "boxes", 1) == 1, colormap=cmap,
                                               long_side=size, min_narrow=narrow)
                if out is None:
                    return self._error(404, "這張已不在記憶體中")
                data, got = out
                return self._send(200, data, "image/jpeg", {"X-Frame-Seq": str(got)})
            if url.path == "/api/export":
                name = time.strftime("yolo_monitor_%Y%m%d_%H%M%S.json")
                return self._json(self.engine.export(),
                                  extra={"Content-Disposition": f'attachment; filename="{name}"'})
            return self._error(404, "找不到")
        except BrokenPipeError:
            pass
        except Exception:
            logger.exception("GET %s 失敗", url.path)
            self._error(500, "伺服器內部錯誤，詳見 log")

    def do_POST(self):  # noqa: N802
        url = urlparse(self.path)
        try:
            body = self._body()
            if url.path == "/api/start":
                self.engine.start()
                return self._json({"ok": True})
            if url.path == "/api/stop":
                self.engine.stop()
                return self._json({"ok": True})
            if url.path == "/api/settings":
                return self._json(self.engine.apply_settings(body))
            if url.path == "/api/stats/reset":
                self.engine.reset_stats()
                return self._json({"ok": True})
            if url.path == "/api/snapshot":
                return self._json(self.engine.save_snapshot())
            return self._error(404, "找不到")
        except (SettingsError, ModelError, SourceError) as exc:
            return self._error(400, str(exc))
        except BrokenPipeError:
            pass
        except Exception:
            logger.exception("POST %s 失敗", url.path)
            self._error(500, "伺服器內部錯誤，詳見 log")


def _int(query: dict, key: str, default: int) -> int:
    try:
        return int((query.get(key) or [default])[0])
    except (TypeError, ValueError):
        return default


def make_server(host: str, port: int, engine: Engine) -> ThreadingHTTPServer:
    handler = type("BoundHandler", (Handler,), {"engine": engine})
    server = ThreadingHTTPServer((host, port), handler)
    server.daemon_threads = True
    return server
