"""進入點。

  python -m yolo_monitor                 # 啟動網頁（預設 0.0.0.0:8092）
  python -m yolo_monitor bench -n 200    # 不開網頁，跑 N 張後印出統計
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import signal
import socket
import sys
import threading
import time
from pathlib import Path

from . import __version__
from . import config as cfg

PROJECT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_DIR / "data"
SETTINGS_PATH = DATA_DIR / "settings.json"


def _default_ismartwave_dir() -> Path | None:
    env = os.getenv("YRM_ISMARTWAVE_DIR")
    path = Path(env) if env else PROJECT_DIR.parent / "ismartwave"
    return path if path.is_dir() else None


def _model_dirs(ismartwave_dir: Path | None, extra: list[str]) -> list[Path]:
    dirs = [PROJECT_DIR / "models", Path("/share"), Path("/usr/share/hailo-models")]
    if ismartwave_dir is not None:
        dirs += [ismartwave_dir / "assets" / "models", ismartwave_dir / "deploy" / "encrypted" / "assets"]
    dirs += [Path(p).expanduser().resolve() for p in extra]
    return list(dict.fromkeys(dirs))


def _lan_address() -> str | None:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
    except OSError:
        return None


def _build_engine(args, persist: bool):
    from .pipeline import Engine

    ismartwave_dir = Path(args.ismartwave_dir).resolve() if args.ismartwave_dir else _default_ismartwave_dir()
    extra_dirs = list(args.model_dir or [])
    use_model = args.model and args.model != cfg.NO_MODEL
    if use_model:
        extra_dirs.append(str(Path(args.model).expanduser().resolve().parent))
    model_dirs = _model_dirs(ismartwave_dir, extra_dirs)
    settings = cfg.load_settings(SETTINGS_PATH) if persist else cfg.defaults()
    if settings["model"]["path"] == cfg.NO_MODEL and Path("/share/best_0427.hef").is_file():
        settings["model"]["path"] = "/share/best_0427.hef"
    patch: dict = {}
    if args.model:
        patch.setdefault("model", {})["path"] = (
            str(Path(args.model).expanduser().resolve()) if use_model else cfg.NO_MODEL)
    if args.source:
        patch.setdefault("source", {})["type"] = args.source
    if getattr(args, "file", None):
        patch.setdefault("source", {})["file"] = args.file
    engine = Engine(settings, data_dir=DATA_DIR, model_dirs=model_dirs, ismartwave_dir=ismartwave_dir,
                    settings_path=SETTINGS_PATH if persist else None)
    if patch:
        engine.apply_settings(patch)
    return engine


def serve(args) -> None:
    from .server import make_server

    for sub in ("iq", "spectrogram"):
        (DATA_DIR / sub).mkdir(parents=True, exist_ok=True)
    engine = _build_engine(args, persist=True)
    server = make_server(args.host, args.port, engine)
    print(f"YOLO Recognize Monitor {__version__}")
    print(f"  本機：http://localhost:{args.port}/")
    lan = _lan_address()
    if lan and args.host in ("0.0.0.0", ""):
        print(f"  區網：http://{lan}:{args.port}/")
    print("  （網頁沒有登入保護；Ctrl+C 結束）")

    def _shutdown(*_):
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _shutdown)
    if args.autostart:
        engine.start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        engine.shutdown()
        server.server_close()


def bench(args) -> None:
    engine = _build_engine(args, persist=False)
    if args.pipelined is not None:
        engine.apply_settings({"source": {"pipelined": args.pipelined}})
    for kv in args.set or []:
        section_key, _, value = kv.partition("=")
        section, _, key = section_key.partition(".")
        try:
            parsed = json.loads(value)
        except ValueError:
            parsed = value
        engine.apply_settings({section: {key: parsed}})
    engine.start()
    deadline = time.time() + args.timeout
    try:
        while time.time() < deadline:
            st = engine.status()
            if st["state"] == "error":
                print(f"錯誤：{st['error']}", file=sys.stderr)
                sys.exit(1)
            if st["throughput"]["processed"] >= args.frames:
                break
            time.sleep(0.2)
        st = engine.status()
    finally:
        engine.shutdown()
    report = {
        "settings": st["settings"],
        "geometry": st["geometry"],
        "model": st["model"],
        "throughput": st["throughput"],
        "stages_ms": {k: {f: round(v[f], 3) for f in ("mean_ms", "p50_ms", "p95_ms", "max_ms")}
                      for k, v in st["stats"]["stages"].items()},
        "system": {k: st["system"].get(k) for k in ("cpu_total", "cpu_per_core", "proc_cpu", "threads",
                                                    "cpu_temp_c", "proc_rss_mb")},
    }
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2, default=str))
        return
    tp = report["throughput"]
    print(f"處理 {tp['processed']} 張，處理 FPS {tp['process_fps']:.1f}，擷取 FPS {tp['capture_fps']:.1f}，"
          f"丟棄 {tp['dropped']}，偵測框 {tp['detections']}")
    g = report["geometry"]
    print(f"時頻圖 {g['frames']}×{g['freq_bins']}（N={g['fft_size']} hop={g['hop']}）→ 模型輸入 "
          f"{g['model_input_hw'][0]}×{g['model_input_hw'][1]}")
    print(f"{'階段':<40}{'mean':>9}{'p50':>9}{'p95':>9}{'max':>9}  (ms)")
    for key, v in report["stages_ms"].items():
        label = st["stats"]["stages"][key]["label"]
        print(f"{label:<34}{v['mean_ms']:>9.3f}{v['p50_ms']:>9.3f}{v['p95_ms']:>9.3f}{v['max_ms']:>9.3f}")
    s = report["system"]
    print(f"CPU 總 {s['cpu_total']}%／本行程 {s['proc_cpu']}%，溫度 {s['cpu_temp_c']}°C，RSS {s['proc_rss_mb']} MB")


def main() -> None:
    parser = argparse.ArgumentParser(prog="yolo_monitor", description="YOLO 辨識流程監控")
    parser.add_argument("-v", "--verbose", action="store_true")
    parser.add_argument("--model", help="模型檔（.hef / .hef.enc / .pt，或 none），其目錄會加入允許清單")
    parser.add_argument("--model-dir", action="append", help="額外的模型目錄（可重複）")
    parser.add_argument("--source", choices=cfg.SOURCE_TYPES)
    parser.add_argument("--ismartwave-dir", help="ismartwave repo 位置（解密金鑰、模型目錄）")
    sub = parser.add_subparsers(dest="cmd")
    p_serve = sub.add_parser("serve", help="啟動網頁（預設）")
    for p in (parser, p_serve):
        p.add_argument("--host", default="0.0.0.0")
        p.add_argument("--port", type=int, default=8092)
        p.add_argument("--autostart", action="store_true", help="啟動後立即開始監控")
    p_bench = sub.add_parser("bench", help="不開網頁，跑 N 張後印出統計")
    p_bench.add_argument("-n", "--frames", type=int, default=200)
    p_bench.add_argument("--timeout", type=float, default=120.0)
    p_bench.add_argument("--file", help="iq_file／spectrogram_file 來源的檔名")
    p_bench.add_argument("--pipelined", type=lambda s: s.lower() == "true", default=None)
    p_bench.add_argument("--set", action="append", metavar="SECTION.KEY=VALUE",
                         help='覆寫設定，例如 --set spectrogram.fft_size=512 --set source.realtime=false')
    p_bench.add_argument("--json", action="store_true")
    args = parser.parse_args()
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    if args.cmd == "bench":
        bench(args)
    else:
        serve(args)


if __name__ == "__main__":
    main()
