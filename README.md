# YOLO Recognize Monitor

監控 iSmartWave YOLO 辨識流程每一段的耗時與資源：bladeRF 擷取 → IQ 轉時頻圖 → 前處理 → 模型推論 → 後處理。
演算法與參數比照 ismartwave（`packages/data_handler/recognize/`、`packages/receiver/sa/bladeRF.py`），
但所有 STFT 參數、模型檔、模型輸入尺寸都能在網頁上即時調整，方便評估改動對速度與偵測的影響。

## 啟動

```bash
cd /home/iwave/git_repo/YOLO_Recognize_Monitor && ./run.sh
```

瀏覽器開 `http://<Pi 的 IP>:8092/`，按「開始」。參數：`--port`、`--host 127.0.0.1`（只給本機用）、`--autostart`、`-v`。

`run.sh` 依序使用 `$YRM_PYTHON`、本專案 `.venv`、`../ismartwave/.venv`（已有 torch、OpenCV、hailo_platform、bladerf、psutil），最後才是 `python3`。
需要的套件列在 `requirements.txt`；`hailo_platform` 與 `bladerf` 來自系統套件（HailoRT、libbladeRF）。

> 網頁**沒有登入保護**，預設監聽所有網路介面。

### 和主系統的關係

bladeRF 與 Hailo 同一時間只能給一個程式使用。本系統**自己開裝置**，不是旁聽主系統。主系統執行中時，
開始監控會顯示「裝置被 bladerf_sa(PID …) 佔用」或「被 recog(PID …) 佔用」。實機測試前先停主系統：

```bash
sudo systemctl stop ismartwave.target
```

測完按「停止」（或關掉本程式），再啟動主系統：

```bash
sudo systemctl start ismartwave.target
```

主系統執行中也能測：來源選「模擬 IQ」或「IQ 檔案重播」，模型選「不推論」，可以量時頻圖與前處理（但 CPU 會和主系統互搶，數字偏高）。

### 不開網頁的量測（bench）

```bash
./run.sh --source synthetic --model none bench -n 200
```

```bash
./run.sh --source bladerf --model /share/best_0427.hef bench -n 500 --json
```

`--set SECTION.KEY=VALUE` 可覆寫任何設定，例如 `--set spectrogram.fft_size=512 --set source.realtime=false`。
`--model none` 表示不推論。

## 功能對照需求

| 需求 | 做法 |
|---|---|
| 1. 運行速度 | 處理 FPS、擷取 FPS、丟棄數、端到端延遲；每段（換頻、drain、sync_rx、int16→complex64、分幀、FFT、功率、重排裁切、log10、uint8、blur、resize、3 通道、推論、後處理）的最近／平均／p50／p95／最大；趨勢圖 |
| 　 CPU 資源 | 系統總計與每核使用率、時脈、溫度、降頻旗標（`vcgencmd get_throttled`）、本程式 CPU 與 RSS、**各執行緒 CPU%**（擷取／處理／其他）、Hailo 與 bladeRF RFIC 溫度 |
| 2. 指定模型 | 下拉選單列出允許目錄內的 `.hef`、`.hef.enc`（以 ismartwave 金鑰解密到 /dev/shm）、`.pt`（Ultralytics，CPU）；也可 `--model 路徑`，或選「不推論」 |
| 3. STFT 參數 | FFT size、overlap、窗函數（Kaiser β 可調、Hann、Hamming、Blackman、Blackman-Harris、Nuttall、Flat top、Rectangular）、torch／numpy 引擎、torch 執行緒數；模型輸入 H×W（HEF 固定時鎖定為 HEF 尺寸）。即時顯示 hop、實際 overlap、時頻圖大小、縮放比、頻率／時間解析度、保留頻寬、窗 ENBW／旁瓣 |
| 4. bladeRF 設定 | 固定比照主系統：61.44 MS/s、50 MHz、15.36 ms（942,080 點）、SC16_Q11、16×8192 buffers、8 transfers、手動增益 60 dB、YOLO 輪巡 7 頻點、quick tune（只預載頻點／比照主系統 119 格點）、drain＋settle（quick 3 ms／gain 3 ms／其他 10 ms）、削波比例 |
| 5. 模組化 | 來源、STFT、前處理、模型後端各自獨立；來源可直接提供時頻圖（見下節） |
| 多頻點偵測頁 | `/detections`：每個中心頻率一格（預設最多 10 組，1920×1080 一個畫面放得下），原始時頻圖與模型輸入並排加偵測表；可切「最新一張／最近有偵測」、時間軸方向、只看其中一張、欄數、更新間隔。網址參數可固定版面，例如 `/detections?mode=last_hit&max=8` |
| 參數說明 | 兩個頁面所有參數、欄位、階段名稱都有虛線底線，滑鼠移上去會顯示說明（內容在 `static/help.js`） |

## 架構

```
yolo_monitor/
  rf_profile.py        主系統 bladeRF YOLO 參數（取樣率、頻寬、時長、sync、settle、頻點、quick tune 格點）
  frames.py            Frame：來源 → 管線的資料（iq 或 spectrogram_db 擇一）
  sources/             資料來源（介面 base.py）
    bladerf_source.py    bladeRF 擷取（比照 bladeRF.py）
    synthetic.py         模擬 IQ（雜訊 + 寬頻突發 + 跳頻突發）
    file_source.py       IQ 檔案重播、時頻圖檔案（來源直接給時頻圖的參考實作）
  dsp/stft.py          可調參數 STFT（torch 與主系統相同；numpy 參考實作）
  dsp/windows.py       periodic 窗函數與頻域特性
  model/
    preprocess.py        dB→uint8（min-max）、blur→resize→3 通道
    yolo_decode.py       DFL 解碼 + Known 優先 NMS（與 HailoModel 相同）
    hailo_backend.py     HailoRT 推論；other_backends.py：不推論、Ultralytics
  metrics/stats.py     各段滑動統計；metrics/system.py：CPU／溫度／執行緒取樣
  pipeline.py          引擎：擷取執行緒 → 佇列（滿了丟最舊）→ 處理執行緒；即時套用設定
  render.py            時頻圖／模型輸入轉 JPEG（含偵測框），只在網頁要圖時才做
  server.py            標準函式庫 HTTP 伺服器與 JSON API
  static/              網頁（原生 JS，不需外網）：index（流程監控）、detections（多頻點偵測）、help.js（參數說明）
```

設定存在 `data/settings.json`。來源、模型、quick tune 模式、CPU affinity 改了會自動重啟；其餘（STFT、門檻、頻點、增益…）下一張就生效。

### 量測口徑

- **擷取合計**：從 `read()` 開始到拿到 IQ（含換頻、drain、`sync_rx`、轉 complex64）。
- **佇列等待**：IQ 在擷取與處理之間等了多久。處理比擷取慢時，佇列滿了會丟最舊的一筆（「丟棄」計數），與主系統 `put_latest` 相同。
- **處理合計**：時頻圖轉換 + 前處理 + 推論 + 後處理。
- **端到端延遲**：擷取開始 → 偵測框出來。
- 想看各段「不互相干擾」的純耗時，關掉「擷取與處理分執行緒」，改為擷取完才處理。
- torch 執行緒預設 1，與主系統 recog worker（`torch.set_num_threads(1)`）相同。
- 模型推論包含 `create_bindings` 與等待 Hailo 完成，與主系統 `hailo.infer` 口徑相同；載入後先暖機 2 次，不計入統計。

### 與主系統的差異（刻意或已知）

- 主系統每個 recog worker 是獨立行程，共 3 個共用一顆 Hailo；本系統只有一條處理執行緒，量的是單張的延遲與單線吞吐。
- 主系統把 IQ 寫進預先配置的 SHM；本系統每筆新配置一塊 complex64 陣列（避免處理中被覆寫），`int16 → complex64` 可能略慢一點。
- HEF 輸出 head 以 shape 配對（bbox 64 通道、stride = 輸入高／輸出高），不依賴輸出名稱排序，所以換別的 HEF 也能用；對 `best_0427.hef` 結果相同。
- Ultralytics（`.pt`）後端用 ultralytics 自己的依類別 NMS，與主系統的 Known 優先 NMS 不同，只適合比較速度。

## 之後由 bladeRF 端直接提供時頻圖

管線看 `Frame.kind`：來源給 `iq` 就做 STFT，給 `spectrogram_db` 就直接進前處理，統計表自然少掉「時頻圖轉換」那幾段。新增一個來源只要：

1. 在 `yolo_monitor/sources/` 新增類別，繼承 `FrameSource`，設 `provides = KIND_SPECTROGRAM`；
2. `open()` 開裝置；`read()` 回傳 `Frame(spectrogram_db=(時間, 頻率) float32 dB, spectrogram_params={"fft_size":…, "overlap":…, "window":…}, timings={"rf.xxx": 秒, …})`；
   來源端想顯示的細項耗時用 `rf.` 或 `src.` 開頭放進 `timings`，表格會自動列出；
3. 在 `sources/__init__.py` 的 `_factories` 與 `SOURCE_LABELS` 各加一行，`config.SOURCE_TYPES` 加上名稱。

`spectrogram_file` 來源（讀 `data/spectrogram/*.npy`）就是這條路的參考實作，可以先用它驗證前處理與模型。
頻率方向需與主系統一致：欄 0 是最低頻（`fc − bw/2`），列是時間。

## 檔案

- `data/iq/`：IQ 重播檔（`.cf32`/`.cfile`/`.fc32` complex64、`.sc16` bladeRF int16、`.cs8` int8、`.npy` complex），可附同名 `.json`：
  `{"sample_rate_hz": 61440000, "bandwidth_hz": 50000000, "center_freq_mhz": 2425}`
- `data/spectrogram/`：dB 時頻圖 `.npy`（2D 或 3D 堆疊），同名 `.json` 可帶 FFT 參數。
- 網頁「儲存這筆」會把最新一筆 IQ 存成 `data/iq/cap_*.cf32` + `.json`：先停主系統用 bladeRF 錄幾筆，之後主系統執行中也能重播比較參數。
- `models/`：放自己的模型檔；另外也會列出 `/share`、`/usr/share/hailo-models`、`../ismartwave/assets/models`、`../ismartwave/deploy/encrypted/assets`。

加密模型 `.hef.enc` 的金鑰來源依序為環境變數 `ISMARTWAVE_MODEL_KEY`、`ISMARTWAVE_MODEL_KEY_FILE`、`../ismartwave/config/model.key.env`（可用 `--ismartwave-dir` 指定位置）。

## 測試

```bash
cd /home/iwave/git_repo/YOLO_Recognize_Monitor && ../ismartwave/.venv/bin/python -m pytest -q tests
```

不需要硬體。`test_matches_ismartwave_converter` 會直接載入 ismartwave 的 `SpectrogramConverter`，確認預設參數的輸出一致（誤差 < 0.001 dB）。

### 偵測框與兩張影像

YOLO **只在模型輸入**（預設 1280×128，uint8 → 模糊 → resize）上辨識一次。框以 0–1 正規化座標記錄，
同一組框再畫回原始解析度時頻圖（3514×312），用來檢查縮小後的框是否確實蓋住原圖中的訊號；原圖本身不送進模型。
影像 API 以 `seq` 指定要畫哪一張，所以圖上的框與旁邊的偵測表一定來自同一張。

