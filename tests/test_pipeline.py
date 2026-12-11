"""引擎與 HTTP API 的整合測試（模擬來源、不推論，不需要硬體）。"""

import json
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np

from yolo_monitor import config as cfg
from yolo_monitor.pipeline import Engine
from yolo_monitor.server import make_server


def make_engine(tmp: Path, **patch) -> Engine:
    settings = cfg.defaults()
    settings["source"].update(type="synthetic", realtime=False)
    settings["spectrogram"]["engine"] = "numpy"
    for section, fields in patch.items():
        settings[section].update(fields)
    (tmp / "iq").mkdir(exist_ok=True)
    (tmp / "spectrogram").mkdir(exist_ok=True)
    return Engine(settings, data_dir=tmp, model_dirs=[], ismartwave_dir=None, settings_path=None)


def wait_processed(engine: Engine, n: int, timeout: float = 60.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        st = engine.status()
        if st["state"] == "error":
            raise AssertionError(st["error"])
        if st["throughput"]["processed"] >= n:
            return st
        time.sleep(0.1)
    raise AssertionError("逾時")


class EngineTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        (self.tmp / "iq").mkdir()
        (self.tmp / "spectrogram").mkdir()

    def tearDown(self):
        self._tmp.cleanup()

    def test_synthetic_pipeline_reports_all_stages(self):
        for pipelined in (True, False):
            engine = make_engine(self.tmp, source={"pipelined": pipelined})
            try:
                engine.start()
                st = wait_processed(engine, 4)
                stages = st["stats"]["stages"]
                for key in ("acquire.total", "stft.fft", "stft.total", "pre.uint8", "pre.resize",
                            "model.infer", "model.post", "process.total", "e2e"):
                    self.assertIn(key, stages, key)
                self.assertEqual(st["geometry"]["shape"], [3514, 312])
                self.assertEqual(st["latest"]["spectrogram_shape"], [3514, 312])
                img = engine.image("spectrogram", rotate=True, boxes=True, colormap="turbo")
                self.assertEqual(img[:2], b"\xff\xd8")
                # 即時改 STFT 參數，下一張生效
                engine.apply_settings({"spectrogram": {"fft_size": 512, "overlap": 0.5}})
                done = st["throughput"]["processed"]
                st = wait_processed(engine, done + 3)
                self.assertEqual(st["latest"]["spectrogram_shape"], [3679, 416])
                saved = engine.save_snapshot()
                self.assertTrue((self.tmp / "iq" / saved["file"]).is_file())
            finally:
                engine.shutdown()
            self.assertEqual(engine.status()["state"], "idle")

    def test_per_frequency_slots_and_seq_images(self):
        freqs = [2425.0, 2475.0, 5800.0]
        engine = make_engine(self.tmp, rf={"frequencies_mhz": freqs, "hop": True})
        try:
            engine.start()
            wait_processed(engine, 8)
            view = engine.detections_view()
            self.assertEqual(view["frequencies_mhz"], freqs)
            slots = {s["fc_mhz"]: s for s in view["slots"]}
            self.assertEqual(set(slots), set(freqs))
            for s in slots.values():
                self.assertGreaterEqual(s["count"], 1)
                self.assertEqual(s["latest"]["center_freq_mhz"], s["fc_mhz"])
                self.assertEqual(s["latest"]["input_hw"], [1280, 128])
                self.assertNotIn("u8", s["latest"])
            # 依 seq 取圖：回傳的就是那一張
            seq = slots[2425.0]["latest"]["seq"]
            out = engine.render_image("model_input", seq=seq, rotate=True, boxes=True,
                                      colormap="gray", long_side=480)
            if out is not None:   # 這張可能剛好被擠出記憶體
                self.assertEqual(out[1], seq)
                self.assertEqual(out[0][:2], b"\xff\xd8")
            self.assertIsNone(engine.render_image("spectrogram", seq=10 ** 9, rotate=False,
                                                  boxes=True, colormap="viridis"))
        finally:
            engine.shutdown()

    def test_spectrogram_source_skips_stft(self):
        np.save(self.tmp / "spectrogram" / "s.npy", np.random.default_rng(0).normal(-80, 5, (2, 500, 100)).astype(np.float32))
        engine = make_engine(self.tmp, source={"type": "spectrogram_file", "file": "s.npy"})
        try:
            engine.start()
            st = wait_processed(engine, 3)
            self.assertNotIn("stft.total", st["stats"]["stages"])
            self.assertIn("pre.total", st["stats"]["stages"])
            self.assertEqual(st["latest"]["kind"], "spectrogram")
        finally:
            engine.shutdown()

    def test_iq_file_replay_and_missing_file_error(self):
        iq = (np.random.default_rng(1).standard_normal(1_000_000) * 0.01).astype(np.float32)
        (iq.view(np.complex64)[:500_000]).tofile(self.tmp / "iq" / "short.cf32")
        engine = make_engine(self.tmp, source={"type": "iq_file", "file": "short.cf32"})
        try:
            engine.start()
            deadline = time.time() + 20
            while engine.status()["state"] not in ("error",) and time.time() < deadline:
                time.sleep(0.1)
            self.assertEqual(engine.status()["state"], "error")
            self.assertIn("少於一次擷取", engine.status()["error"])
        finally:
            engine.shutdown()


class ServerTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.engine = make_engine(Path(self._tmp.name))
        self.server = make_server("127.0.0.1", 0, self.engine)
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.engine.shutdown()
        self._tmp.cleanup()

    def _req(self, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base + path, data=data,
                                     headers={"Content-Type": "application/json"} if data else {})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    def test_endpoints(self):
        code, body = self._req("/")
        self.assertEqual(code, 200)
        self.assertIn(b"YOLO Recognize Monitor", body)
        code, body = self._req("/api/options")
        self.assertEqual(code, 200)
        self.assertIn("windows", json.loads(body))
        code, body = self._req("/api/settings", {"spectrogram": {"fft_size": 0}})
        self.assertEqual(code, 400)
        self.assertIn("FFT size", json.loads(body)["error"])
        code, _ = self._req("/api/settings", {"spectrogram": {"window": "hann"}})
        self.assertEqual(code, 200)
        code, _ = self._req("/api/image/spectrogram.jpg?cmap=../../x")
        self.assertEqual(code, 400)
        code, _ = self._req("/../etc/passwd")
        self.assertEqual(code, 404)
        code, _ = self._req("/api/start", {})
        self.assertEqual(code, 200)
        wait_processed(self.engine, 2)
        code, body = self._req("/api/status")
        st = json.loads(body)
        self.assertEqual(st["state"], "running")
        self.assertEqual(st["settings"]["spectrogram"]["window"], "hann")
        code, body = self._req("/api/detections")
        self.assertEqual(code, 200)
        view = json.loads(body)
        self.assertTrue(view["slots"])
        seq = view["slots"][0]["latest"]["seq"]
        req = urllib.request.Request(f"{self.base}/api/image/spectrogram.jpg?seq={seq}&size=99999")
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                self.assertEqual(r.headers["X-Frame-Seq"], str(seq))
        except urllib.error.HTTPError as e:   # 已被新的取代
            self.assertEqual(e.code, 404)
        code, _ = self._req("/api/image/spectrogram.jpg?seq=999999999")
        self.assertEqual(code, 404)
        code, _ = self._req("/api/stop", {})
        self.assertEqual(code, 200)
        for path in ("/detections", "/detections.js", "/help.js"):
            code, _ = self._req(path)
            self.assertEqual(code, 200, path)


if __name__ == "__main__":
    unittest.main()
