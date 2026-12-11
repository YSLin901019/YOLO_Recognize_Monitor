#!/usr/bin/env bash
# 啟動 YOLO Recognize Monitor；參數原樣傳給程式（例如 --port 8000、bench -n 200）。
# Python 直譯器優先順序：$YRM_PYTHON → 本專案 .venv → ../ismartwave/.venv（有 torch、hailo、bladerf）→ python3
cd "$(dirname "$(readlink -f "$0")")" || exit 1
PY="${YRM_PYTHON:-}"
for cand in ./.venv/bin/python ../ismartwave/.venv/bin/python; do
    [[ -z "$PY" && -x "$cand" ]] && PY="$cand"
done
PY="${PY:-python3}"
exec "$PY" -m yolo_monitor "$@"
