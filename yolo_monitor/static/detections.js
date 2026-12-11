// 多頻點偵測頁：每個中心頻率一格，原始時頻圖與模型輸入並排，加上偵測表。
"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = ChartKit.fmt;

const STATE_LABEL = { idle: "待機", starting: "啟動中", running: "監控中", stopping: "停止中", error: "錯誤" };
const STALE_S = 10;          // 超過幾秒沒更新就變灰
const EXTRA_KEEP_S = 30;     // 不在設定清單內的頻率（例如檔案來源）多久沒更新就不再顯示
// 與 render.py BOX_COLORS 相同（那邊是 BGR）
const BOX_RGB = [[255, 220, 80], [120, 255, 90], [60, 170, 255], [200, 90, 255],
  [255, 140, 120], [200, 200, 40], [60, 200, 200], [255, 255, 255]];

const OPTS = ["mode", "which", "rotate", "boxes", "cmap", "cols", "max", "interval", "pause"];
const DEFAULTS = { mode: "latest", which: "both", rotate: "1", boxes: true, cmap: "viridis", cols: "0", max: "10", interval: "1000", pause: false };
const cards = new Map();     // fc → {el, shownSeq, shownKey, loading}
let data = null;
let timer = null;

// ── 顯示選項（存在 localStorage）──────────────────────────────────────
function loadPrefs() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem("det-page") || "{}"); } catch (e) { /* 用預設 */ }
  // 網址參數可覆寫（例：/detections?mode=last_hit&rotate=0&max=8），方便分享固定版面
  const query = {};
  for (const [k, v] of new URLSearchParams(location.search)) {
    if (k in DEFAULTS) query[k] = typeof DEFAULTS[k] === "boolean" ? v === "1" || v === "true" : v;
  }
  return Object.assign({}, DEFAULTS, saved, query);
}
const prefs = loadPrefs();

function el(name) { return $(`#opt-${name}`); }
function readPrefs() {
  for (const k of OPTS) prefs[k] = el(k).type === "checkbox" ? el(k).checked : el(k).value;
  localStorage.setItem("det-page", JSON.stringify(prefs));
}
function writePrefs() {
  for (const k of OPTS) {
    if (el(k).type === "checkbox") el(k).checked = !!prefs[k];
    else if ([...el(k).options].some((o) => o.value === String(prefs[k]))) el(k).value = String(prefs[k]);
  }
}

// ── API ─────────────────────────────────────────────────────────────────
async function api(path, body) {
  const init = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const res = await fetch(path, init);
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
  return out;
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

function banner(msg) {
  $("#banner").textContent = msg || "";
  $("#banner").classList.toggle("hidden", !msg);
}

// ── 版面 ────────────────────────────────────────────────────────────────
function applyLayout() {
  const grid = $("#grid");
  grid.classList.toggle("vertical", prefs.rotate === "0");
  grid.classList.toggle("only-spec", prefs.which === "spectrogram");
  grid.classList.toggle("only-model", prefs.which === "model_input");
  const cols = Number(prefs.cols);
  grid.style.gridTemplateColumns = cols > 0 ? `repeat(${cols}, minmax(0, 1fr))` : "";
}

// 依實際顯示大小要圖，避免傳太大的 JPEG；取 120 的倍數讓伺服器快取命中
function imageSize(card) {
  const fig = $(prefs.which === "model_input" ? ".f-model" : ".f-spec", card.el) || card.el;
  const vertical = prefs.rotate === "0";
  const px = vertical ? Math.max(fig.clientHeight, 300) : fig.clientWidth;
  const dpr = window.devicePixelRatio || 1;
  return Math.min(1800, Math.max(240, Math.round((px * dpr) / 120) * 120));
}

function makeCard(fc) {
  const node = $("#card-tpl").content.firstElementChild.cloneNode(true);
  node.dataset.fc = fc;
  $(".expand", node).addEventListener("click", () => {
    node.classList.toggle("expanded");
    $(".expand", node).textContent = node.classList.contains("expanded") ? "還原" : "放大";
    const c = cards.get(fc);
    if (c) { c.shownKey = null; refreshCard(c, true); }
  });
  return { fc, el: node, shownSeq: null, shownKey: null, loading: false, entry: null, slot: null };
}

// ── 資料 → 畫面 ────────────────────────────────────────────────────────
function visibleSlots(d) {
  const bySlot = new Map(d.slots.map((s) => [s.fc_mhz, s]));
  const wanted = new Set(d.frequencies_mhz.map(Number));
  const list = [];
  for (const fc of wanted) list.push({ fc, slot: bySlot.get(fc) || null });
  for (const s of d.slots) {
    if (wanted.has(s.fc_mhz)) continue;
    const t = s.latest ? s.latest.captured_at : 0;
    if (d.time - t <= EXTRA_KEEP_S) list.push({ fc: s.fc_mhz, slot: s });
  }
  list.sort((a, b) => a.fc - b.fc);
  return list.slice(0, Number(prefs.max));
}

function render() {
  const d = data;
  if (!d) return;
  const pill = $("#state-pill");
  pill.textContent = STATE_LABEL[d.state] || d.state;
  pill.className = `pill ${d.state}`;
  const busy = ["running", "starting"].includes(d.state);
  $("#btn-start").disabled = busy || d.state === "stopping";
  $("#btn-stop").disabled = !busy;

  const list = visibleSlots(d);
  const total = new Set([...d.frequencies_mhz.map(Number), ...d.slots.map((s) => s.fc_mhz)]).size;
  $("#summary").textContent = `${d.hop ? "輪巡" : "固定"} ${d.frequencies_mhz.length} 個頻點・顯示 ${list.length}${total > list.length ? ` / ${total}` : ""} 組`;
  if (d.state === "idle" && !d.slots.length) banner("尚未開始監控：按右上角「開始」，或到流程監控頁調整來源與頻點。");
  else if (!d.hop && d.frequencies_mhz.length > 1) banner("目前「每次擷取換下一個頻點」關閉，只會更新第一個頻率。要看多組請到流程監控頁開啟輪巡。");
  else banner("");

  const grid = $("#grid");
  const keep = new Set(list.map((x) => x.fc));
  for (const [fc, c] of cards) if (!keep.has(fc)) { c.el.remove(); cards.delete(fc); }
  list.forEach(({ fc, slot }, i) => {
    let c = cards.get(fc);
    if (!c) { c = makeCard(fc); cards.set(fc, c); }
    if (grid.children[i] !== c.el) grid.insertBefore(c.el, grid.children[i] || null);
    c.slot = slot;
    refreshCard(c, false);
  });
}

function imageKey(c) {
  return [prefs.rotate, prefs.boxes, prefs.cmap, prefs.which, imageSize(c)].join("|");
}

function refreshCard(c, force) {
  const node = c.el;
  const slot = c.slot;
  const entry = slot ? (prefs.mode === "last_hit" ? slot.last_hit : slot.latest) : null;
  $(".fc", node).innerHTML = `${esc(c.fc.toFixed(1))}<small> MHz</small>`;
  $(".hits", node).textContent = slot && slot.count ? `命中 ${slot.hits}/${slot.count}` : "";
  const age = entry ? data.time - entry.captured_at : null;
  $(".age", node).textContent = age === null ? "" : `${age < 10 ? age.toFixed(1) : age.toFixed(0)} s 前`;
  node.classList.toggle("stale", age !== null && age > STALE_S && prefs.mode === "latest");

  if (!entry) {
    node.classList.add("no-data");
    $(".empty", node).textContent = !slot ? "等待這個頻率的資料…"
      : prefs.mode === "last_hit" ? `這個頻率還沒有偵測到訊號（已處理 ${slot.count} 張）` : "等待資料…";
    $(".badge", node).textContent = "";
    $(".badge", node).className = "badge";
    $(".fmeta", node).textContent = "";
    $(".fdets tbody", node).innerHTML = "";
    c.shownSeq = null;
    return;
  }
  node.classList.remove("no-data");
  const key = imageKey(c);
  if (c.loading || (!force && entry.seq === c.shownSeq && key === c.shownKey)) return;
  loadCard(c, entry, key);
}

async function loadCard(c, entry, key) {
  c.loading = true;
  const size = key.split("|").at(-1);
  // 窄邊（頻率軸）拉到長邊的 0.4：一格約 2.5:1，十組才放得進一個畫面
  const narrow = Math.round(size * (c.el.classList.contains("expanded") ? 0.25 : 0.4));
  const q = `seq=${entry.seq}&rotate=${prefs.rotate}&boxes=${prefs.boxes ? 1 : 0}&cmap=${encodeURIComponent(prefs.cmap)}&size=${size}&narrow=${narrow}`;
  const want = prefs.which === "both" ? ["spectrogram", "model_input"] : [prefs.which];
  try {
    const blobs = await Promise.all(want.map((w) => fetchBlob(`/api/image/${w}.jpg?${q}`)));
    // 圖都到了才一起換，連同表格，三者一定是同一張
    want.forEach((w, i) => showBlob($(w === "spectrogram" ? ".f-spec img" : ".f-model img", c.el), blobs[i]));
    fillCardText(c, entry);
    c.shownSeq = entry.seq;
    c.shownKey = key;
  } catch (e) {
    // 這張已被新的取代（404）：保留舊畫面，下一輪再要
  } finally {
    c.loading = false;
  }
}

function fillCardText(c, L) {
  const node = c.el;
  const n = L.detections.length;
  const badge = $(".badge", node);
  badge.textContent = n ? `${n} 個框` : "無偵測";
  badge.className = `badge ${n ? "hit" : ""}`;
  const info = L.info || {};
  const part = (k, t) => `<span${Help.attr(k)}>${esc(t)}</span>`;
  const parts = [part("seq", `#${L.seq}`), new Date(L.captured_at * 1000).toLocaleTimeString()];
  if (L.gain_db != null) parts.push(part("增益", `增益 ${L.gain_db} dB`));
  if (info.retune) parts.push(part("換頻", info.retune === "quick" ? "quick tune" : "完整調諧"));
  if (info.clip_ratio != null) parts.push(part("削波", `削波 ${(info.clip_ratio * 100).toFixed(3)}%`));
  parts.push(part("dB 範圍", `${fmt(L.spectrogram_db_range[0])} ~ ${fmt(L.spectrogram_db_range[1])} dB`));
  $(".fmeta", node).innerHTML = parts.join("・");
  $(".f-spec .cap", node).textContent = `${L.spectrogram_shape[0]} × ${L.spectrogram_shape[1]}`;
  $(".f-model .cap", node).textContent = L.input_hw ? `${L.input_hw[0]} × ${L.input_hw[1]}` : "";
  $(".fdets tbody", node).innerHTML = n ? L.detections.map((d) => {
    const [r, g, b] = BOX_RGB[(d.class_id ?? 0) % BOX_RGB.length];
    return `<tr><td><span class="swatch" style="background:rgb(${r},${g},${b})"></span>${esc(d.class_name)}</td><td class="num">${d.score.toFixed(2)}</td><td class="num">${d.signal_fc_mhz.toFixed(1)}</td><td class="num">${d.bandwidth_mhz.toFixed(2)}</td><td class="num">${d.t_start_ms.toFixed(2)}–${d.t_end_ms.toFixed(2)}</td></tr>`;
  }).join("") : `<tr><td colspan="5" class="muted">這張沒有偵測框</td></tr>`;
}

// ── 迴圈 ────────────────────────────────────────────────────────────────
async function tick() {
  if (!prefs.pause) {
    try { data = await api("/api/detections"); render(); } catch (e) { banner(`無法取得結果：${e.message}`); }
  }
  timer = setTimeout(tick, Number(prefs.interval));
}

function rerenderAll() {
  applyLayout();
  for (const c of cards.values()) c.shownKey = null;
  render();
}

(async () => {
  try {
    const options = await api("/api/options");
    options.colormaps.forEach((c) => el("cmap").add(new Option(c, c)));
  } catch (e) { el("cmap").add(new Option("viridis", "viridis")); }
  writePrefs();
  readPrefs();
  applyLayout();
  Help.decorateLabels();
  for (const k of OPTS) el(k).addEventListener("change", () => {
    readPrefs();
    if (k === "interval" || k === "pause") { clearTimeout(timer); tick(); return; }
    rerenderAll();
  });
  $("#btn-start").addEventListener("click", async () => { try { await api("/api/start", {}); } catch (e) { banner(e.message); } });
  $("#btn-stop").addEventListener("click", async () => { try { await api("/api/stop", {}); } catch (e) { banner(e.message); } });
  let resizeTimer = null;
  window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(rerenderAll, 300); });
  tick();
})();
