"use strict";

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = ChartKit.fmt;

let options = null;
let status = null;
let frames = [];
let lastSeq = 0;
let lastImageSeq = -1;
const MAX_POINTS = 300;

const PROC_SERIES = [
  { key: "stft", label: "時頻圖轉換", color: "--series-1" },
  { key: "pre", label: "前處理", color: "--series-2" },
  { key: "infer", label: "推論", color: "--series-3" },
  { key: "post", label: "後處理", color: "--series-4" },
];
const E2E_SERIES = [{ key: "e2e", label: "端到端", color: "--series-1" }];
const CPU_SERIES = [
  { key: "cpu", label: "系統總計（平均每核）", color: "--series-1" },
  { key: "proc", label: "本程式（100%＝一核）", color: "--series-2" },
];
const chartProc = new ChartKit.TimeChart($("#chart-proc"), PROC_SERIES, { stack: true, unit: "ms" });
const chartE2E = new ChartKit.TimeChart($("#chart-e2e"), E2E_SERIES, { unit: "ms" });
const chartCpu = new ChartKit.TimeChart($("#chart-cpu"), CPU_SERIES, {
  unit: "%", xLabel: (p) => new Date(p.t * 1000).toLocaleTimeString(),
});
ChartKit.legend($("#legend-proc"), PROC_SERIES);
ChartKit.legend($("#legend-cpu"), CPU_SERIES, "line");
$("#show-all-stages").checked = true;
Help.decorateLabels();

// ── API ─────────────────────────────────────────────────────────────────
async function api(path, body) {
  const init = body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  };
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let flashTimer = null;
function flash(msg, isError = true) {
  const el = $("#banner");
  el.textContent = msg;
  el.classList.toggle("hidden", !msg);
  el.style.borderColor = isError ? "" : "var(--good)";
  clearTimeout(flashTimer);
  if (msg) flashTimer = setTimeout(() => renderBanner(), 6000);
}

function renderBanner() {
  const el = $("#banner");
  if (status && status.state === "error" && status.error) {
    el.textContent = status.error; el.style.borderColor = ""; el.classList.remove("hidden");
  } else el.classList.add("hidden");
}

// ── 設定控制項 ──────────────────────────────────────────────────────────
function getPath(obj, key) { return key.split(".").reduce((o, k) => (o ? o[k] : undefined), obj); }

function fillControls(settings) {
  document.querySelectorAll("[data-key]").forEach((el) => {
    if (document.activeElement === el) return;
    let v = getPath(settings, el.dataset.key);
    if (el.dataset.key === "rf.frequencies_mhz") v = (v || []).join(", ");
    if (el.type === "checkbox") el.checked = !!v;
    else if (el.tagName === "SELECT" && v !== undefined && ![...el.options].some((o) => o.value === String(v))) {
      const opt = new Option(String(v) || "（未選）", String(v)); el.add(opt); el.value = String(v);
    } else if (v !== undefined) el.value = String(v);
  });
  const src = settings.source.type;
  $("#row-file").classList.toggle("hidden", !["iq_file", "spectrogram_file"].includes(src));
  $("#row-serial").classList.toggle("hidden", src !== "bladerf");
  $("#row-realtime").classList.toggle("hidden", src === "bladerf");
  $("#row-beta").classList.toggle("hidden", settings.spectrogram.window !== "kaiser");
  document.querySelectorAll('[data-key="model.input_height"],[data-key="model.input_width"]')
    .forEach((el) => { el.disabled = settings.model.input_auto; });
  fillFileOptions(src, settings.source.file);
}

function fillFileOptions(src, current) {
  if (!options) return;
  const list = src === "spectrogram_file" ? options.spectrogram_files : options.iq_files;
  const sel = $("#source-file");
  const want = [""].concat(list.map((f) => f.name));
  if (sel.dataset.src !== src || sel.options.length !== want.length) {
    sel.innerHTML = "";
    sel.add(new Option(list.length ? "（請選擇）" : `（${src === "spectrogram_file" ? "data/spectrogram" : "data/iq"} 沒有檔案）`, ""));
    list.forEach((f) => sel.add(new Option(`${f.name}（${(f.size / 1048576).toFixed(1)} MB）`, f.name)));
    sel.dataset.src = src;
  }
  if (document.activeElement !== sel) sel.value = current || "";
}

function readControl(el) {
  const key = el.dataset.key;
  if (el.type === "checkbox") return el.checked;
  if (key === "rf.frequencies_mhz") {
    return el.value.split(/[,\s]+/).filter(Boolean).map(Number);
  }
  if (el.type === "number") return el.value === "" ? null : Number(el.value);
  return el.value;
}

async function sendPatch(patch) {
  try {
    const res = await api("/api/settings", patch);
    fillControls(res.settings);
    if (res.restarted) flash("設定已更新，來源／模型重新啟動中…", false);
    await refreshStatus();
  } catch (err) {
    flash(err.message);
    if (status) fillControls(status.settings);
  }
}

document.querySelectorAll("[data-key]").forEach((el) => {
  const evt = el.type === "text" ? "change" : "change";
  el.addEventListener(evt, () => {
    const [section, key] = el.dataset.key.split(".");
    sendPatch({ [section]: { [key]: readControl(el) } });
  });
});

$("#fft-preset").addEventListener("change", (e) => {
  if (e.target.value) sendPatch({ spectrogram: { fft_size: Number(e.target.value) } });
  e.target.value = "";
});
$("#btn-stft-default").addEventListener("click", () => {
  const d = options.defaults.spectrogram;
  sendPatch({ spectrogram: { fft_size: d.fft_size, overlap: d.overlap, window: d.window, kaiser_beta: d.kaiser_beta, engine: d.engine, torch_threads: d.torch_threads } });
});
document.querySelectorAll("[data-freqs]").forEach((b) => b.addEventListener("click", () => {
  const v = b.dataset.freqs;
  const freqs = v === "patrol" ? options.profile.patrol_frequencies_mhz : [Number(v)];
  sendPatch({ rf: { frequencies_mhz: freqs } });
}));

$("#btn-start").addEventListener("click", async () => {
  try { await api("/api/start", {}); await refreshStatus(); } catch (e) { flash(e.message); }
});
$("#btn-stop").addEventListener("click", async () => {
  $("#btn-stop").disabled = true;
  try { await api("/api/stop", {}); await refreshStatus(); } catch (e) { flash(e.message); }
});
$("#btn-reset").addEventListener("click", async () => {
  try { await api("/api/stats/reset", {}); frames = []; lastSeq = 0; redrawCharts(); } catch (e) { flash(e.message); }
});
$("#btn-snapshot").addEventListener("click", async () => {
  try {
    const r = await api("/api/snapshot", {});
    flash(`已儲存 ${r.dir}/${r.file}`, false);
    await loadOptions();
  } catch (e) { flash(e.message); }
});
["#img-rotate", "#img-boxes", "#img-cmap"].forEach((s) => $(s).addEventListener("change", () => { lastImageSeq = -1; refreshImages(); }));

// ── 選項 ────────────────────────────────────────────────────────────────
async function loadOptions() {
  options = await api("/api/options");
  const fill = (sel, entries) => {
    const cur = sel.value; sel.innerHTML = "";
    entries.forEach(([v, label]) => sel.add(new Option(label, v)));
    if (cur) sel.value = cur;
  };
  fill($("#source-type"), Object.entries(options.sources));
  fill($("#window"), Object.entries(options.windows));
  fill($("#model-path"), [["none", "不推論（只量測前段）"]].concat(
    options.models.map((m) => [m.path, `${m.name}  [${m.backend}]  ${m.dir}`])));
  fill($("#img-cmap"), options.colormaps.map((c) => [c, `色階：${c}`]));
  const serials = [["", "第一台"]].concat(options.bladerf_devices.map((d) => [d.serial, `${d.serial.slice(0, 12)}…（bus ${d.usb_bus}）`]));
  fill($("#source-serial"), serials);
  const opt = $('select[data-key="spectrogram.engine"] option[value="torch"]');
  if (!options.engines.torch) { opt.disabled = true; opt.textContent = "torch（未安裝）"; }
  const p = options.profile;
  $("#rf-fixed").innerHTML = kv([
    ["取樣率", `${(p.sample_rate_hz / 1e6).toFixed(2)} MS/s`],
    ["類比頻寬", `${(p.bandwidth_hz / 1e6).toFixed(0)} MHz`],
    ["擷取時長", `${(p.capture_duration_s * 1e3).toFixed(2)} ms → ${p.num_samples.toLocaleString()} 點（${(p.actual_duration_s * 1e3).toFixed(3)} ms）`],
    ["串流", `${p.sync.format}，${p.sync.num_buffers}×${p.sync.buffer_size}，${p.sync.num_transfers} transfers`],
    ["Settle", `quick ${p.settle_ms.retune_quick} ms／gain ${p.settle_ms.gain} ms／其他 ${p.settle_ms.retune_full} ms`],
  ]);
}

function kv(rows) {
  return rows.filter((r) => r[1] !== undefined && r[1] !== null && r[1] !== "")
    .map(([k, v]) => `<dt><span${Help.attr(k)}>${esc(k)}</span></dt><dd>${esc(v)}</dd>`).join("");
}

// ── 狀態 ────────────────────────────────────────────────────────────────
const STATE_LABEL = { idle: "待機", starting: "啟動中", running: "監控中", stopping: "停止中", error: "錯誤" };

async function refreshStatus() {
  try { status = await api("/api/status"); } catch (e) { return; }
  const s = status;
  const pill = $("#state-pill");
  pill.textContent = STATE_LABEL[s.state] || s.state;
  pill.className = `pill ${s.state}`;
  $("#uptime").textContent = s.started_at ? `已執行 ${fmtDuration(s.time - s.started_at)}` : "";
  const busy = ["running", "starting"].includes(s.state);
  $("#btn-start").disabled = busy || s.state === "stopping";
  $("#btn-stop").disabled = !busy;
  if ($("#banner").classList.contains("hidden") || s.state === "error") renderBanner();
  fillControls(s.settings);
  renderTiles(s);
  renderStages(s);
  renderGeometry(s);
  renderModel(s);
  renderSystem(s.system);
  renderLatest(s);
  renderSource(s.source);
  renderMessages(s.messages);
}

function fmtDuration(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), r = sec % 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${r}s` : `${r}s`;
}

function st(s, key) { return s.stats.stages[key]; }

function tile(label, value, unit, note) {
  return `<div class="tile"><div class="label"><span${Help.attr(label)}>${esc(label)}</span></div><div class="value">${esc(value)}<span class="unit">${esc(unit)}</span></div><div class="note">${esc(note || "")}</div></div>`;
}

function renderTiles(s) {
  const t = s.throughput, sys = s.system || {};
  const v = (k, f = "mean_ms") => (st(s, k) ? fmt(st(s, k)[f]) : "—");
  const infer = st(s, "model.infer");
  const temps = [sys.hailo_temp_c != null ? `Hailo ${sys.hailo_temp_c}°C` : "", sys.bladerf_temp_c != null ? `bladeRF ${sys.bladerf_temp_c}°C` : ""].filter(Boolean).join("・");
  $("#tiles").innerHTML = [
    tile("處理速度", fmt(t.process_fps), "FPS", `擷取 ${fmt(t.capture_fps)} FPS・丟棄 ${t.dropped}`),
    tile("端到端延遲 p50", v("e2e", "p50_ms"), "ms", `p95 ${v("e2e", "p95_ms")} ms`),
    tile("時頻圖轉換", v("stft.total"), "ms", `平均・p95 ${v("stft.total", "p95_ms")}・${s.stft_engine}`),
    tile("前處理", v("pre.total"), "ms", `平均・p95 ${v("pre.total", "p95_ms")}`),
    tile("模型推論", v("model.infer"), "ms", infer && infer.mean_ms > 0.05 ? `平均・上限約 ${fmt(1000 / infer.mean_ms)} FPS` : "平均"),
    tile("後處理", v("model.post"), "ms", `平均・偵測框共 ${t.detections}`),
    tile("CPU 使用率", sys.cpu_total != null ? fmt(sys.cpu_total) : "—", "%", sys.proc_cpu != null ? `本程式 ${fmt(sys.proc_cpu)}%（${sys.cpu_count} 核）` : ""),
    tile("CPU 溫度", sys.cpu_temp_c != null ? sys.cpu_temp_c.toFixed(1) : "—", "°C", temps),
  ].join("");
}

const GROUP_LABEL = { acquire: "擷取（來源端）", queue: "佇列", stft: "時頻圖轉換", pre: "前處理", model: "模型", total: "合計" };
const TOTAL_KEYS = new Set(["acquire.total", "stft.total", "pre.total", "model.total", "process.total", "e2e", "queue.wait"]);

function renderStages(s) {
  const stages = s.stats.stages;
  const all = $("#show-all-stages").checked;
  const procMean = stages["process.total"] ? stages["process.total"].mean_ms : 0;
  const ref = Math.max(...Object.values(stages).map((x) => x.mean_ms), 1e-9);
  const share = new Set(["stft", "pre", "model"]);
  let html = "", group = null;
  for (const [key, x] of Object.entries(stages)) {
    const isTotal = TOTAL_KEYS.has(key);
    if (!all && !isTotal) continue;
    if (x.group !== group) { group = x.group; html += `<tr class="group"><td colspan="7">${esc(GROUP_LABEL[group] || group)}</td></tr>`; }
    const pct = share.has(x.group) && procMean ? `${((x.mean_ms / procMean) * 100).toFixed(0)}%` : "";
    const color = { acquire: "--series-1", queue: "--series-1", stft: "--series-1", pre: "--series-2", model: "--series-3", total: "--series-1" }[x.group] || "--series-1";
    html += `<tr class="${isTotal ? "total" : "sub"}"><td><span${Help.attr(key)}>${esc(x.label)}</span></td>
      <td class="num">${fmt(x.last_ms)}</td><td class="num">${fmt(x.mean_ms)}</td><td class="num">${fmt(x.p50_ms)}</td>
      <td class="num">${fmt(x.p95_ms)}</td><td class="num">${fmt(x.max_ms)}</td>
      <td><div class="barwrap"><div class="bar" style="width:${Math.max(0.5, (x.mean_ms / ref) * 100).toFixed(1)}%;background:var(${color})"></div><span>${pct}</span></div></td></tr>`;
  }
  $("#stages tbody").innerHTML = html || `<tr><td colspan="7" class="muted">開始監控後顯示</td></tr>`;
  $("#stats-window").textContent = `最近 ${s.stats.window} 張的滑動統計・單位 ms・已處理 ${s.throughput.processed} 張`;
}
$("#show-all-stages").addEventListener("change", () => status && renderStages(status));

function renderGeometry(s) {
  const g = s.geometry, w = s.window || {};
  const rows = [
    ["hop", `${g.hop} 點（實際 overlap ${(g.overlap_actual * 100).toFixed(1)}%）`],
    ["時頻圖大小", `${g.frames.toLocaleString()} × ${g.freq_bins}（時間 × 頻率）`],
    ["模型輸入", `${g.model_input_hw[0]} × ${g.model_input_hw[1]} × 3`],
    ["縮放比", g.resize_ratio ? `時間 ×${g.resize_ratio[0].toFixed(3)}、頻率 ×${g.resize_ratio[1].toFixed(3)}` : ""],
    ["頻率解析度", `${(g.freq_res_hz / 1e3).toFixed(1)} kHz/bin`],
    ["時間解析度", `${(g.time_res_s * 1e6).toFixed(2)} µs/幀（窗長 ${(g.window_len_s * 1e6).toFixed(2)} µs）`],
    ["保留頻寬", `${(g.kept_bandwidth_hz / 1e6).toFixed(2)} MHz（bin ${g.crop_start}–${g.crop_stop}）`],
    ["捨棄尾端", `${g.discarded_tail_samples} 點`],
  ];
  if (w.enbw_bins) {
    rows.push(["窗 ENBW", `${w.enbw_bins.toFixed(2)} bin（${(w.enbw_bins * g.freq_res_hz / 1e3).toFixed(0)} kHz）`]);
    rows.push(["最高旁瓣", `${w.highest_sidelobe_db.toFixed(1)} dB`]);
    rows.push(["Scalloping", `${w.scalloping_db.toFixed(2)} dB`]);
  }
  $("#geometry").innerHTML = kv(rows);
}

function renderModel(s) {
  const m = s.model || {};
  const rows = [["後端", m.backend], ["檔案", m.model_file]];
  if (m.input_shape) rows.push(["模型輸入", m.input_shape.join(" × ")]);
  if (m.heads) rows.push(["輸出 head", m.heads.map((h) => `stride ${h.stride}`).join("、")]);
  if (m.class_names) rows.push(["類別", m.class_names.join(", ")]);
  if (m.device_ids) rows.push(["裝置", m.device_ids.join(", ")]);
  if (m.note) rows.push(["備註", m.note]);
  $("#model-info").innerHTML = kv(rows);
}

function renderSystem(sys) {
  if (!sys || sys.cpu_per_core === undefined) return;
  $("#cores").innerHTML = sys.cpu_per_core.map((v, i) => `<div class="core">CPU${i} <span class="muted">${fmt(v)}%${sys.cpu_freq_mhz[i] ? `・${sys.cpu_freq_mhz[i]} MHz` : ""}</span><div class="track"><div class="fill" style="width:${Math.min(100, v)}%"></div></div></div>`).join("");
  $("#threads tbody").innerHTML = (sys.threads || []).map((t) => `<tr><td>${esc(t.name)}</td><td class="num">${fmt(t.cpu)}</td></tr>`).join("");
  const thr = sys.throttled;
  $("#sysinfo").innerHTML = kv([
    ["負載", (sys.load_avg || []).join(" / ")],
    ["本程式記憶體", `${sys.proc_rss_mb} MB（${sys.proc_threads} 執行緒）`],
    ["系統記憶體", `已用 ${sys.mem_used_pct}%，可用 ${sys.mem_available_mb} MB`],
    ["降頻狀態", thr ? (thr.flags.length ? `${thr.raw}：${thr.flags.join("、")}` : `${thr.raw}（正常）`) : "無法讀取"],
    ["Hailo 溫度", sys.hailo_temp_c != null ? `${sys.hailo_temp_c} °C` : ""],
    ["bladeRF RFIC 溫度", sys.bladerf_temp_c != null ? `${sys.bladerf_temp_c} °C` : ""],
  ]);
}

function renderLatest(s) {
  const L = s.latest;
  if (!L) { $("#latest-meta").textContent = "尚無資料"; $("#dets tbody").innerHTML = ""; return; }
  $("#latest-meta").innerHTML = metaParts(L, fmt);
  $("#cap-spec").textContent = `${L.spectrogram_shape[0]} × ${L.spectrogram_shape[1]}`;
  const hw = L.input_hw || s.input_hw;
  $("#cap-model").textContent = `${hw[0]} × ${hw[1]}`;
  $("#dets tbody").innerHTML = L.detections.length ? L.detections.map((d) => `<tr><td>${esc(d.class_name)}</td><td class="num">${d.score.toFixed(2)}</td><td class="num">${d.signal_fc_mhz.toFixed(1)}</td><td class="num">${d.bandwidth_mhz.toFixed(2)}</td><td class="num">${d.t_start_ms.toFixed(2)}–${d.t_end_ms.toFixed(2)}</td></tr>`).join("")
    : `<tr><td colspan="5" class="muted">這張沒有偵測框</td></tr>`;
}

// 一張結果的說明列（seq、頻率、增益…），每段都可 hover 看說明；多頻點頁也用
function metaParts(L, fmt) {
  const info = L.info || {};
  const part = (key, text) => `<span${Help.attr(key)}>${esc(text)}</span>`;
  const parts = [part("seq", `#${L.seq}`), part("中心頻率", `${fmt(L.center_freq_mhz)} MHz`)];
  if (L.gain_db != null) parts.push(part("增益", `增益 ${L.gain_db} dB`));
  if (info.retune) parts.push(part("換頻", `換頻 ${info.retune === "quick" ? "quick tune" : "完整調諧"}`));
  if (info.clip_ratio != null) parts.push(part("削波", `削波 ${(info.clip_ratio * 100).toFixed(3)}%`));
  parts.push(part("dB 範圍", `dB 範圍 ${fmt(L.spectrogram_db_range[0])} ~ ${fmt(L.spectrogram_db_range[1])}`));
  if (L.kind === "spectrogram") parts.push(part("來源提供", "時頻圖由來源提供"));
  return parts.join("・");
}

function renderSource(src) {
  const rows = [["來源", src.label]];
  const skip = new Set(["name", "label", "provides", "counts", "meta"]);
  for (const [k, v] of Object.entries(src || {})) {
    if (skip.has(k)) continue;
    rows.push([k, Array.isArray(v) ? v.join(", ") : typeof v === "object" && v ? JSON.stringify(v) : v]);
  }
  if (src.counts) rows.push(["次數", Object.entries(src.counts).map(([k, v]) => `${k} ${v}`).join("、")]);
  if (src.meta && Object.keys(src.meta).length) rows.push(["描述檔", JSON.stringify(src.meta)]);
  $("#source-info").innerHTML = src.label ? kv(rows) : `<dt>—</dt><dd>開始監控後顯示</dd>`;
}

function renderMessages(msgs) {
  $("#messages").innerHTML = (msgs || []).slice().reverse().map((m) =>
    `<li class="${esc(m.level)}"><span class="t">${new Date(m.t * 1000).toLocaleTimeString()}</span>${esc(m.text)}</li>`).join("");
}

// ── 趨勢圖與影像 ────────────────────────────────────────────────────────
async function refreshHistory() {
  try {
    const h = await api(`/api/history?since=${lastSeq}`);
    if (h.frames.length) {
      if (h.frames[0].seq < lastSeq) frames = [];
      frames = frames.concat(h.frames).slice(-MAX_POINTS);
      lastSeq = frames.at(-1).seq;
    } else if (status && status.throughput.processed === 0 && frames.length) {
      frames = []; lastSeq = 0;
    }
    chartCpu.setData(h.system);
    redrawCharts();
  } catch (e) { /* 下次再試 */ }
}

function redrawCharts() {
  const pts = frames.map((f) => ({ ...f, x: f.seq }));
  chartProc.setData(pts);
  chartE2E.setData(pts);
}

function refreshImages() {
  if (!status || !status.latest || $("#img-pause").checked) return;
  if (status.latest.seq === lastImageSeq) return;
  lastImageSeq = status.latest.seq;
  const q = `rotate=${$("#img-rotate").checked ? 1 : 0}&boxes=${$("#img-boxes").checked ? 1 : 0}&cmap=${encodeURIComponent($("#img-cmap").value || "viridis")}&seq=${lastImageSeq}`;
  // 指定 seq：圖與表格一定是同一張；伺服器找不到這張時回 404，保留舊圖、下一輪再試
  const seq = lastImageSeq;
  Promise.all([fetchBlob(`/api/image/spectrogram.jpg?${q}`), fetchBlob(`/api/image/model_input.jpg?${q}`)])
    .then(([a, b]) => { showBlob($("#img-spec"), a); showBlob($("#img-model"), b); })
    .catch(() => { if (lastImageSeq === seq) lastImageSeq = -1; });
  $("#images").classList.toggle("rotated", $("#img-rotate").checked);
}

async function fetchBlob(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}

function showBlob(img, blob) {
  const old = img.dataset.objUrl;
  img.src = img.dataset.objUrl = URL.createObjectURL(blob);
  if (old) URL.revokeObjectURL(old);
}

async function tick() {
  await refreshStatus();
  refreshImages();          // 緊接在狀態之後要圖，那一張還在伺服器記憶體裡
  await refreshHistory();
}

(async () => {
  try { await loadOptions(); } catch (e) { flash(`無法取得選項：${e.message}`); }
  await tick();
  setInterval(tick, 1000);
  setInterval(() => { if (!status || status.state !== "running") loadOptions().catch(() => {}); }, 15000);
})();
