// 參數／欄位說明：滑鼠移到有 data-help 的文字上時顯示彈窗。兩個頁面共用。
"use strict";

const Help = (() => {
  // key → [標題, 說明]。key 可以是設定欄位（spectrogram.fft_size）、階段代碼（stft.fft）或畫面上的文字。
  const T = {
    // ── 側欄區塊 ──
    "panel.source": ["資料來源", "要分析的資料從哪裡來：bladeRF 實機、模擬訊號，或 data/ 底下錄好的 IQ／時頻圖檔案。"],
    "panel.rf": ["bladeRF（比照主系統）", "擷取參數比照 iSmartWave 主系統的 YOLO 任務。取樣率、類比頻寬、擷取時長固定不變，只開放中心頻率、增益與 quick tune。"],
    "panel.stft": ["時頻圖（STFT）", "短時傅立葉轉換：把 IQ 切成很多小段各做 FFT，排成「時間 × 頻率」的功率圖。這些參數決定時頻圖的尺寸與時間／頻率解析度。"],
    "panel.model": ["模型", "YOLO 模型檔、模型輸入尺寸與前／後處理門檻。"],
    "panel.runtime": ["執行", "執行緒的 CPU 綁定與處理速率上限，用來測試不同的資源配置。"],

    // ── 資料來源 ──
    "source.type": ["來源", "bladeRF：實機即時擷取。\n模擬 IQ：程式合成雜訊＋寬頻週期突發（像影像鏈路）＋窄頻跳頻（像遙控），沒有硬體也能跑完整流程。\nIQ 檔案：重播 data/iq/ 的錄音。\n時頻圖檔案：直接讀 data/spectrogram/*.npy（dB），跳過 STFT。\n改了會自動重啟。"],
    "source.file": ["檔案", "要重播的檔案。IQ 檔放 data/iq/，時頻圖檔放 data/spectrogram/。網頁上方「儲存這筆」存下的檔案也會出現在這裡。"],
    "source.serial": ["bladeRF 序號", "接了多台 bladeRF 時指定要用哪一台；「第一台」＝ libbladeRF 找到的第一台。"],
    "source.pipelined": ["擷取與處理分執行緒", "開：擷取執行緒持續收資料放進佇列，處理執行緒同時做 STFT／推論（比照主系統 receiver 與 recog worker 分開），吞吐量較高，但兩者會互搶 CPU。\n關：擷取完一張才處理一張，各段耗時互不干擾，適合單獨量測每段的成本。"],
    "source.queue_depth": ["佇列深度", "擷取與處理之間最多暫存幾張。滿了就丟掉最舊的（比照主系統 put_latest），計入「丟棄」。越深越不容易丟，但「佇列等待」與端到端延遲會變長。"],
    "source.realtime": ["依擷取時長節流", "模擬／檔案來源每張至少間隔一個擷取時長（約 15.36 ms），模擬實機收資料的速度。關掉則全速送資料，用來量測處理的極限速度。"],

    // ── bladeRF ──
    "rf.frequencies_mhz": ["中心頻率 (MHz)", "bladeRF 調到的中心頻率 fc。每次擷取涵蓋 fc ± 25 MHz（類比頻寬 50 MHz）。可填多個，用逗號分隔，搭配「每次擷取換下一個頻點」輪巡。"],
    "rf.hop": ["每次擷取換下一個頻點", "開：每擷取一張就換到清單的下一個頻率（主系統 YOLO 輪巡）。關：一直停在第一個頻率。"],
    "rf.gain_db": ["增益 (dB)", "接收增益，-15～60 dB。太低時弱訊號埋在雜訊裡；太高會讓 ADC 飽和（削波），產生假的頻譜成分。主系統預設 60。"],
    "rf.quick_tune": ["Quick tune 預載", "Quick tune：事先把每個頻率的 PLL 設定存成 profile，換頻時直接套用，比完整調諧快（settle 3 ms 對 10 ms）。\nlist：只預載清單上的頻率（啟動快）。\ngrid：比照主系統，預載 75～5975 MHz 每 50 MHz 共 119 點，再加上清單頻率。\noff：每次都完整調諧。"],
    "取樣率": ["取樣率", "每秒取樣數 fs。複數 IQ 取樣下，可觀察的頻寬等於 fs（61.44 MHz）。"],
    "類比頻寬": ["類比頻寬", "bladeRF 類比低通濾波器的頻寬（50 MHz）。兩側被濾波器衰減的頻段會在時頻圖裡裁掉，只保留這個範圍。"],
    "擷取時長": ["擷取時長", "每張時頻圖涵蓋的時間。主系統設 15.36 ms，實際樣本數會向下對齊 sync buffer（8192 點）的整數倍。"],
    "串流": ["串流", "sync_rx 串流設定：樣本格式 SC16_Q11（I、Q 各 16 bit，±2048 ＝ 滿刻度）、buffer 數 × 每個 buffer 的樣本數、同時進行的 USB transfer 數。"],
    "Settle": ["Settle", "改參數後要丟掉的不穩定時間：quick tune 換頻 3 ms、只改增益 3 ms、其他（完整調諧、改取樣率）10 ms。"],

    // ── STFT ──
    "spectrogram.fft_size": ["FFT size（N）", "每一幀 FFT 的點數。N 越大，頻率解析度越細（fs/N），但每幀涵蓋的時間越長、時間解析度越粗。主系統 384（160 kHz/bin）。"],
    "spectrogram.overlap": ["Overlap", "相鄰兩幀重疊的比例。hop ＝ int(N × (1 − overlap))。重疊越多，幀數越多、時間軸越細，但計算量也越大。主系統 0.3。"],
    "spectrogram.window": ["窗函數", "每幀做 FFT 前先乘上的權重曲線，用來壓低頻譜洩漏。不同窗在「主瓣寬度」（頻率解析）與「旁瓣高度」（強訊號會不會蓋掉旁邊的弱訊號）之間取捨。"],
    "spectrogram.kaiser_beta": ["Kaiser β", "Kaiser 窗的形狀參數。β 越大旁瓣越低、主瓣越寬；β＝0 等於不加窗。主系統用 5。"],
    "spectrogram.engine": ["引擎", "torch：與主系統相同，用 torch 計算（PocketFFT）。\nnumpy：純 numpy 實作，結果相同，可以比較兩者速度。"],
    "spectrogram.torch_threads": ["torch 執行緒", "torch 內部運算可用的執行緒數。主系統 recog worker 設 1，避免和其他執行緒搶 CPU；0 ＝ torch 預設（通常等於核心數）。"],
    "fft-preset": ["常用 FFT size", "快速套用常見的 FFT 點數。"],
    "hop": ["hop", "相鄰兩幀起點相隔的樣本數 ＝ int(N × (1 − overlap))。因為取整數，實際 overlap 可能和設定值略有差異。"],
    "時頻圖大小": ["時頻圖大小", "STFT 輸出的尺寸：時間幀數 × 頻率 bin（裁切後）。幀數 ＝ (樣本數 − N) ÷ hop ＋ 1。"],
    "模型輸入": ["模型輸入", "實際送進 YOLO 的影像尺寸：高 H（時間）× 寬 W（頻率）× 3 通道（灰階複製三份）。"],
    "縮放比": ["縮放比", "模型輸入 ÷ 原始時頻圖。小於 1 表示被縮小：多個像素會被平均成一個，很短或很窄的訊號可能變淡、變糊。主系統預設時間軸約縮小 2.7 倍。"],
    "頻率解析度": ["頻率解析度", "每個頻率 bin 的寬度 ＝ fs ÷ N。"],
    "時間解析度": ["時間解析度", "相鄰兩幀的時間間隔 ＝ hop ÷ fs。括號內的窗長 ＝ N ÷ fs，是每一幀實際涵蓋的時間。"],
    "保留頻寬": ["保留頻寬", "裁切後保留的頻寬 ＝ bin 數 × fs/N，括號內是保留的 bin 索引（fftshift 之後）。"],
    "捨棄尾端": ["捨棄尾端", "擷取樣本湊不滿最後一整幀時被丟掉的樣本數。"],
    "窗 ENBW": ["窗 ENBW", "等效雜訊頻寬：加窗後，每個 bin 收進的雜訊等於多寬的理想矩形濾波器。越大雜訊底越高、頻率解析越差。"],
    "最高旁瓣": ["最高旁瓣", "窗函數頻率響應中最高的旁瓣，相對主瓣的 dB 值。越低，強訊號越不容易洩漏去遮住鄰近的弱訊號。"],
    "Scalloping": ["Scalloping", "訊號頻率剛好落在兩個 bin 正中間時，最多會損失多少振幅（dB）。"],

    // ── 模型 ──
    "model.path": ["模型檔", "要載入的模型。.hef 跑在 Hailo NPU；其他格式跑在 CPU。選「不推論」時只量測擷取、STFT 與前處理。改了會自動重啟。"],
    "model.input_auto": ["輸入尺寸依模型檔", "依模型檔決定輸入尺寸（Hailo HEF 的輸入尺寸在編譯時就固定了）。關掉後可手動指定 H × W，只對可變尺寸的模型有效。"],
    "model.input_height": ["輸入高 H", "模型輸入的高度，對應時間軸。時頻圖的時間幀數會被 resize 成 H。"],
    "model.input_width": ["輸入寬 W", "模型輸入的寬度，對應頻率軸。時頻圖的頻率 bin 數會被 resize 成 W。"],
    "model.blur": ["GaussianBlur 3×3", "送進模型前先做 3×3 高斯模糊（σ＝1.0），比照主系統 HailoModel.transform_cv2，可以抹平雜訊顆粒。關掉可比較對偵測的影響。"],
    "model.conf": ["信心門檻", "分數低於這個值的框直接丟掉。調低會抓到更多弱訊號，但誤報也會增加。"],
    "model.iou": ["NMS IoU", "非極大值抑制：兩個框的重疊度（交集 ÷ 聯集）超過這個值時，只留分數高的那個。調低會更積極地合併重疊框。"],
    "model.unknown_suppress_iou": ["Unknown 壓制 IoU", "已知類別優先：Unknown 框和任一已知類別框的 IoU 超過這個值時，刪掉 Unknown。調低會刪掉更多和已知框沾邊的 Unknown。"],
    "後端": ["後端", "推論在哪裡跑：hailo（Hailo NPU）、ultralytics（PyTorch，CPU）、none（不推論）等。"],
    "檔案": ["檔案", "目前載入的模型檔路徑。"],
    "輸出 head": ["輸出 head", "YOLO 的多尺度輸出層與它的 stride（下採樣倍數）。stride 小的抓小目標，stride 大的抓大目標。"],
    "類別": ["類別", "模型可以分辨的類別名稱。Unknown 表示「像無人機訊號但不屬於已知類別」。"],
    "裝置": ["裝置", "使用中的 Hailo 裝置 ID。"],
    "備註": ["備註", "後端的補充說明。"],

    // ── 執行 ──
    "runtime.acq_cpus": ["擷取執行緒 CPU", "把擷取執行緒綁到指定的 CPU 核心（sched_setaffinity），例如 0。空白＝不限制。用來避免 USB 擷取與運算互相干擾。"],
    "runtime.proc_cpus": ["處理執行緒 CPU", "把處理執行緒（STFT、前處理、推論）綁到指定核心，例如 1-3。空白＝不限制。"],
    "runtime.max_fps": ["處理速率上限", "處理執行緒每秒最多處理幾張；0＝不限制。可用來模擬主系統的處理節奏，或降低系統負載。"],

    // ── 摘要卡 ──
    "處理速度": ["處理速度", "最近 5 秒每秒處理完成的張數。下方「擷取」是每秒擷取張數；「丟棄」是佇列滿了被丟掉的累計張數。"],
    "端到端延遲 p50": ["端到端延遲 p50", "從開始擷取到偵測完成的中位數。p95 表示 95% 的張數都比這個值快。"],
    "時頻圖轉換": ["時頻圖轉換", "IQ → dB 時頻圖（STFT）的平均耗時；下方是 p95 與使用的引擎。"],
    "前處理": ["前處理", "dB → uint8、模糊、resize、複製 3 通道的平均耗時。"],
    "模型推論": ["模型推論", "模型本身的平均推論時間。「上限約 X FPS」＝ 1000 ÷ 平均，只看推論時的理論最高速度。"],
    "後處理": ["後處理", "把模型輸出解碼成框並做 NMS 的平均耗時；「偵測框共」是重設以來累計的偵測框數。"],
    "CPU 使用率": ["CPU 使用率", "所有核心的平均使用率。「本程式」以一核為 100%，例如 4 核全滿＝400%。"],
    "CPU 溫度": ["CPU 溫度", "SoC 溫度。Raspberry Pi 約 80 °C 開始降頻、85 °C 強制降頻，降頻後各段耗時會變長。也會列出 Hailo／bladeRF 溫度。"],

    // ── 各階段耗時 ──
    "rf.setup": ["串流設定", "設定取樣率、類比頻寬並啟用 RX 串流。只在第一次或這些參數改變時發生。"],
    "rf.retune": ["換頻", "把 bladeRF 調到下一個中心頻率的時間。quick tune 直接套預存的 profile；完整調諧要重新算 PLL，較慢。"],
    "rf.gain": ["改增益", "設定接收增益的時間（增益改變時才有）。"],
    "rf.drain": ["Drain", "換頻／改增益後，先讀掉並丟棄緩衝區裡的舊樣本與 settle 期間的樣本，確保收到的是新頻率穩定後的資料。"],
    "rf.capture": ["sync_rx 擷取", "實際讀取一次擷取所需樣本的時間。理論下限就是擷取時長（約 15.36 ms）。"],
    "rf.convert": ["int16 → complex64", "把 SC16_Q11 的 int16 I/Q 轉成 ±1.0 的 complex64，並抽樣計算削波比例。"],
    "src.wait": ["來源節流等待", "模擬／檔案來源為了模擬實機速度而刻意等待的時間（「依擷取時長節流」開啟時）。"],
    "src.copy": ["來源資料複製", "模擬／檔案來源把資料複製成新 buffer 的時間（比照實機每筆都是新的記憶體）。"],
    "acquire.total": ["擷取合計", "一次擷取從開始到資料可用的總時間（上面各項加總）。"],
    "queue.wait": ["佇列等待", "資料放進佇列後，等處理執行緒取走的時間。一直偏高代表處理跟不上擷取。"],
    "stft.frames": ["分幀 (unfold)", "把 IQ 切成長度 N、每隔 hop 一段的重疊幀。"],
    "stft.fft": ["加窗 + FFT", "每幀乘上窗函數再做 FFT，通常是 STFT 裡最花時間的一步。"],
    "stft.power": ["功率 |X|²", "計算每個 bin 的功率，並以 N × Σw² 正規化。"],
    "stft.crop": ["fftshift 重排 + 頻寬裁切", "把 FFT 輸出重排成「負頻 → 正頻」，並裁掉類比頻寬以外的 bin。"],
    "stft.db": ["10·log10", "功率轉 dB，下限 1e-20 以免 log(0)。"],
    "stft.total": ["時頻圖轉換合計", "STFT 各步驟加總：IQ → dB 時頻圖。"],
    "pre.uint8": ["dB → uint8（min-max）", "用這張自己的最小／最大值把 dB 線性拉到 0～255（cv2.normalize MINMAX）。每張獨立正規化，所以不同張的亮度基準不同。"],
    "pre.blur": ["GaussianBlur 3×3", "3×3 高斯模糊（σ＝1.0）。"],
    "pre.resize": ["Resize 到模型輸入", "用雙線性插值（INTER_LINEAR）縮放到模型輸入 H × W。"],
    "pre.channels": ["灰階 → 3 通道", "把灰階複製成 3 個通道（模型需要 3 通道的輸入）。"],
    "pre.total": ["前處理合計", "dB → uint8、模糊、resize、3 通道加總。"],
    "model.infer": ["模型推論", "模型本身的推論時間（Hailo：送進 NPU 到取回輸出，含資料傳輸）。"],
    "model.ul_pre": ["ultralytics 內部前處理", "ultralytics 自己回報的前處理時間（只有 ultralytics 後端有）。"],
    "model.ul_infer": ["ultralytics 內部推論", "ultralytics 自己回報的推論時間。"],
    "model.ul_post": ["ultralytics 內部 NMS", "ultralytics 自己回報的 NMS 時間。"],
    "model.post": ["後處理", "把模型原始輸出解碼成框（DFL → 座標）、套信心門檻，再做已知類別優先的 NMS。"],
    "model.total": ["推論 + 後處理合計", "模型推論與後處理加總。"],
    "process.total": ["處理合計", "處理一張的總時間：時頻圖轉換 ＋ 前處理 ＋ 推論 ＋ 後處理（不含擷取與佇列）。處理速度上限約 1000 ÷ 這個值 FPS。"],
    "e2e": ["端到端延遲", "從開始擷取這張到偵測完成的時間 ＝ 擷取 ＋ 佇列等待 ＋ 處理，代表訊號出現到被辨識出來的延遲。"],
    "col.last": ["最近", "最近一張的耗時（ms）。"],
    "col.mean": ["平均", "滑動視窗（最近 N 張）的平均耗時。"],
    "col.p50": ["p50", "中位數：一半的張數比這個快。比平均不容易被偶發的尖峰拉高。"],
    "col.p95": ["p95", "95 百分位：95% 的張數比這個快，代表「偶爾會慢到多少」。"],
    "col.max": ["最大", "滑動視窗內最慢的一張。"],
    "col.bar": ["平均（相對處理合計）", "長條長度：平均耗時，以表中最大的平均值為滿格。百分比：這一項佔「處理合計」平均的比例。"],
    "show-all-stages": ["顯示細項", "勾選時列出每段的細項；不勾只顯示各大段的合計。"],

    // ── 圖表 ──
    "chart.proc": ["每張處理耗時", "每張的時頻圖轉換、前處理、推論、後處理疊起來，總高度約等於處理合計。橫軸是 seq（第幾張）。"],
    "chart.e2e": ["端到端延遲", "每張從擷取開始到偵測完成的時間。橫軸是 seq。"],
    "chart.cpu": ["CPU 使用率", "系統總計＝所有核心平均；本程式＝本程式所有執行緒合計（一核＝100%）。"],
    "card.sys": ["CPU 與系統", "每核使用率與頻率、各執行緒 CPU、記憶體與降頻狀態。"],
    "執行緒": ["執行緒", "本程式各執行緒的 CPU 使用率（一核＝100%）。擷取與處理執行緒分開列出，可以看出誰是瓶頸。"],
    "負載": ["負載", "Linux load average（1／5／15 分鐘）：正在執行或等待 CPU 的平均行程數。超過核心數代表 CPU 不夠用。"],
    "本程式記憶體": ["本程式記憶體", "本程式的常駐記憶體（RSS）與執行緒數。"],
    "系統記憶體": ["系統記憶體", "整台機器的記憶體使用率與可用量。"],
    "降頻狀態": ["降頻狀態", "vcgencmd get_throttled 的值。0x0 為正常；出現電壓不足、已降頻、溫度限制等旗標時，量到的耗時可能偏高。"],
    "Hailo 溫度": ["Hailo 溫度", "Hailo NPU 晶片溫度。"],
    "bladeRF RFIC 溫度": ["bladeRF RFIC 溫度", "bladeRF 射頻晶片（AD9361）溫度。"],

    // ── 最新一張 ──
    "seq": ["seq", "第幾張（自啟動以來的擷取序號）。"],
    "中心頻率": ["中心頻率", "這張擷取時 bladeRF 的中心頻率 fc；時頻圖涵蓋 fc ± 25 MHz。"],
    "增益": ["增益", "這張擷取時的接收增益。"],
    "換頻": ["換頻方式", "這張之前換頻用的方式：quick tune（套預存 profile）或完整調諧。"],
    "削波": ["削波", "擷取樣本裡 |I| 或 |Q| 超過 1900（接近 ±2048 滿刻度）的比例（每 8 點抽 1 點）。大於 0 代表增益太高或訊號太強，ADC 飽和會產生假的頻譜成分。"],
    "dB 範圍": ["dB 範圍", "這張時頻圖功率的最小～最大值（dB）。轉 uint8 時這個範圍會被拉伸成 0～255，所以每張的亮度基準都不同。"],
    "來源提供": ["時頻圖由來源提供", "這張時頻圖是來源直接給的（例如 .npy 檔），沒有經過本程式的 STFT。"],
    "img-rotate": ["時間軸水平", "勾選：時間由左到右、頻率由下到上（高頻在上）。不勾：時間由上到下、頻率由左到右（與模型輸入的方向相同）。"],
    "img-boxes": ["偵測框", "在影像上畫出偵測框與類別、信心分數。"],
    "img-cmap": ["色階", "灰階數值（0～255）對應到顏色的方式。只影響顯示，不影響模型（模型看到的永遠是灰階）。"],
    "img-pause": ["暫停更新", "停止更新影像，方便仔細觀察目前這張。"],
    "cap.spec": ["時頻圖（uint8，min-max）", "原始解析度的時頻圖（時間幀 × 頻率 bin），已轉成 uint8，但還沒模糊、縮放。\n這張「沒有」拿去辨識：框是把模型輸入上的框按比例換算回來畫的，用來檢查框在原始解析度下是否確實蓋住訊號。"],
    "cap.model": ["模型輸入（模型看到的）", "實際送進 YOLO 的影像：uint8 → 高斯模糊 → resize 到 H × W。YOLO 只在這張上做辨識。"],
    "det.class": ["類別", "模型判斷的訊號類別。"],
    "det.score": ["信心", "模型對這個框的信心分數（0～1）；低於信心門檻的已被濾掉。"],
    "det.fc": ["中心 MHz", "訊號中心頻率 ＝ fc − 頻寬/2 ＋ 框中心的水平位置 × 50 MHz（與主系統 recog_worker 相同）。"],
    "det.bw": ["頻寬 MHz", "框的寬度換算成頻寬 ＝ 框寬比例 × 50 MHz。"],
    "det.time": ["時間 ms", "框的上緣～下緣換算成這張擷取內的時間位置（0～約 15.36 ms）。"],
    "card.source": ["資料來源資訊", "目前資料來源回報的裝置／檔案資訊。"],
    "card.messages": ["訊息", "啟動、重啟、錯誤等事件紀錄，最新的在最上面。"],

    // ── 資料來源資訊欄位 ──
    "來源": ["來源", "目前使用的資料來源。"],
    "serial": ["serial", "bladeRF 序號。"],
    "usb": ["usb", "bladeRF 所在的 USB bus 與位址。"],
    "board": ["board", "bladeRF 板型（bladerf1／bladerf2）。"],
    "fpga_version": ["fpga_version", "載入的 FPGA 映像版本。"],
    "fw_version": ["fw_version", "bladeRF USB 控制器韌體版本。"],
    "lib_version": ["lib_version", "主機端 libbladeRF 版本。"],
    "fpga_size": ["fpga_size", "FPGA 容量（例如 A4、A9）。"],
    "usb_speed": ["usb_speed", "USB 連線速度。61.44 MS/s 需要 SuperSpeed（USB 3）；接在 USB 2 會掉資料。"],
    "quick_tune_profiles": ["quick_tune_profiles", "已預載的 quick tune profile 數量。"],
    "quick_tune_preload_s": ["quick_tune_preload_s", "預載 quick tune 花了幾秒。"],
    "quick_tune_mode": ["quick_tune_mode", "目前的 quick tune 預載模式（list／grid／off）。"],
    "rfic_temp_c": ["rfic_temp_c", "bladeRF 射頻晶片溫度（°C）。"],
    "frequencies_mhz": ["frequencies_mhz", "來源目前輪巡的中心頻率清單（MHz）。"],
    "gain_db": ["gain_db", "來源目前的接收增益（dB）。"],
    "次數": ["次數", "retune_quick：quick tune 換頻次數；retune_full：完整調諧次數；drain：丟棄舊樣本次數；captures：擷取次數。"],
    "bank_size": ["bank_size", "模擬來源預先合成、輪流使用的 IQ 張數。"],
    "num_samples": ["num_samples", "每張擷取的樣本數。"],
    "realtime": ["realtime", "是否依擷取時長節流。"],
    "file": ["file", "正在重播的檔案。"],
    "total_samples": ["total_samples", "IQ 檔的總樣本數。"],
    "count": ["count", "時頻圖檔裡的張數。"],
    "shape": ["shape", "時頻圖檔每張的尺寸（時間 × 頻率）。"],
    "描述檔": ["描述檔", "檔案旁的 .json 描述（取樣率、中心頻率等）。"],

    // ── 多頻點偵測頁 ──
    "det.page": ["多頻點偵測", "每個中心頻率各佔一格，顯示該頻率最新（或最近一次有偵測）的時頻圖、模型輸入與偵測結果。資料來自主頁同一條處理流程，這頁只負責顯示。"],
    "det.mode": ["顯示", "最新一張：每格顯示該頻率最新處理完的一張。\n最近有偵測：每格停在該頻率最近一次有偵測框的那張，方便檢查偵測結果，不會被後面沒訊號的張數洗掉。"],
    "det.layout": ["方向", "時間軸水平：時間由左到右、頻率由下到上，每格較矮，一畫面容易放下十組。\n時間軸垂直：與模型輸入方向相同（時間由上到下）。"],
    "det.which": ["影像", "兩張對照：原始解析度時頻圖與模型輸入並排。也可以只看其中一種，讓每格大一點。"],
    "det.cols": ["欄數", "每列幾格；自動依視窗寬度決定。"],
    "det.max": ["組數", "最多顯示幾個中心頻率。超過時只顯示頻率最低的幾個。"],
    "det.interval": ["更新間隔", "多久向伺服器要一次新結果。間隔越短越即時，但伺服器要畫的圖也越多，會多佔一點 CPU。"],
    "det.hits": ["命中", "有偵測框的張數 ÷ 這個頻率處理過的總張數（自啟動或重設統計以來）。"],
    "det.age": ["多久前", "這張是幾秒前擷取的。灰色表示超過 10 秒沒有更新（例如頻率已不在輪巡清單中）。"],
  };

  // 畫面文字 → key 的別名
  const ALIAS = { "#": "seq", "Hailo": "Hailo 溫度" };

  const pop = document.createElement("div");
  pop.className = "help-pop hidden";
  pop.innerHTML = '<div class="help-title"></div><div class="help-body"></div>';
  let current = null, currentKey = null, timer = null, mouseX = -1, mouseY = -1;

  function resolve(key) { return T[key] ? key : (ALIAS[key] && T[ALIAS[key]] ? ALIAS[key] : null); }
  function has(key) { return resolve(key) !== null; }
  // 回傳要插進 HTML 標籤的屬性字串（沒有說明時為空字串）
  function attr(key) {
    const k = resolve(key);
    return k ? ` data-help="${k.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"` : "";
  }

  function show(el) {
    // 頁面每秒重畫，滑鼠底下的元素可能已被換掉：改用滑鼠位置重新找
    if (!el.isConnected) {
      const under = mouseX >= 0 && document.elementFromPoint(mouseX, mouseY);
      el = under && under.closest("[data-help]");
      if (!el || el.dataset.help !== currentKey) return;
      current = el;
    }
    const k = resolve(el.dataset.help);
    if (!k) return;
    const [title, body] = T[k];
    pop.querySelector(".help-title").textContent = title;
    pop.querySelector(".help-body").textContent = body;
    pop.classList.remove("hidden");
    const r = el.getBoundingClientRect();
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    let x = Math.min(r.left, window.innerWidth - pw - 8);
    let y = r.bottom + 6;
    if (y + ph > window.innerHeight - 8) y = Math.max(8, r.top - ph - 6);
    pop.style.left = `${Math.max(8, x)}px`;
    pop.style.top = `${y}px`;
  }

  function hide() { clearTimeout(timer); current = currentKey = null; pop.classList.add("hidden"); }

  document.addEventListener("mousemove", (e) => { mouseX = e.clientX; mouseY = e.clientY; }, { passive: true });
  document.addEventListener("mouseover", (e) => {
    const el = e.target.closest && e.target.closest("[data-help]");
    if (el === current) return;
    if (el && currentKey !== null && el.dataset.help === currentKey) { current = el; return; }  // 同一項被重畫
    hide();
    if (!el) return;
    current = el;
    currentKey = el.dataset.help;
    timer = setTimeout(() => show(current), 180);
  });
  document.addEventListener("scroll", hide, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });

  // 側欄：<label>文字<input data-key="x.y"></label> → 只把文字部分包成可 hover 的 span
  function decorateLabels(root = document) {
    root.querySelectorAll("label").forEach((label) => {
      const ctl = label.querySelector("[data-key], [data-help-key]");
      if (!ctl) return;
      const key = ctl.dataset.helpKey || ctl.dataset.key;
      if (!has(key) || label.querySelector(":scope > [data-help]")) return;
      const node = [...label.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
      if (!node) return;
      const span = document.createElement("span");
      span.dataset.help = key;
      span.textContent = node.textContent.trim();
      const lead = node.textContent.match(/^\s*/)[0];
      label.replaceChild(span, node);
      if (lead && span.previousSibling) span.before(" ");
    });
  }

  document.addEventListener("DOMContentLoaded", () => document.body.appendChild(pop));
  if (document.body) document.body.appendChild(pop);

  return { has, attr, decorateLabels, T };
})();
