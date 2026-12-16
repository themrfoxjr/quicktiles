/* Quicktiles — crop, straighten and repeat-check tileable textures.
   Everything runs locally in the browser; no image ever leaves the device. */

const RAD = Math.PI / 180;
const TILE_MAX = 1280;              // working resolution of the tile used for the live preview
const MAX_EDGE = 16000;
const MAX_PIXELS = 100_000_000;
const SNAP_TOLERANCE = 1.5;         // degrees: rotation snaps to 0 / 90 / 180 within this range
const ZOOM_MIN = 0.5;               // preview zoom limits (1 = the n × n repeat fits the pane)
const ZOOM_MAX = 4;
const ZOOM_BUTTON_STEP = 0.25;
const PAN_KEY_STEP = 40;            // CSS px moved per arrow key press on the preview

const HANDLE_EDGES = {
  nw: { left: true, top: true },
  n: { top: true },
  ne: { right: true, top: true },
  e: { right: true },
  se: { right: true, bottom: true },
  s: { bottom: true },
  sw: { left: true, bottom: true },
  w: { left: true },
};

const HANDLE_NAMES = {
  nw: "top-left", n: "top", ne: "top-right", e: "right",
  se: "bottom-right", s: "bottom", sw: "bottom-left", w: "left",
};

const FORMATS = {
  png: { label: "PNG", ext: "png", mime: "image/png", lossy: false },
  jpeg: { label: "JPG", ext: "jpg", mime: "image/jpeg", lossy: true },
  webp: { label: "WebP", ext: "webp", mime: "image/webp", lossy: true },
  avif: { label: "AVIF", ext: "avif", mime: "image/avif", lossy: true },
};

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "jfif", "webp", "gif", "bmp", "avif", "svg", "ico"]);

/* ---------- state ---------- */

const state = {
  img: null,
  width: 0,
  height: 0,
  crop: { x: 0, y: 0, w: 0, h: 0 }, // view-space pixels; also the output size
  angle: 0,                          // image rotation in degrees, (-180, 180]
  px: 0,                             // image centre in view-space pixels
  py: 0,
  view: { x: 0, y: 0, w: 1, h: 1 },
  k: 1,
  cssW: 1,
  cssH: 1,
  dpr: 1,
  drag: null,                        // active pointer gesture
  repeat: 2,
  zoom: 1,                           // 1 = the n × n repeat fits the preview pane
  panX: 0,                           // preview pan offset in CSS px; the tile plane is endless
  panY: 0,
  panDrag: null,                     // active drag inside the preview
  format: "png",
  quality: 0.92,
  matte: "#ffffff",
  raf: 0,
  tile: document.createElement("canvas"),
  baseName: "image",
  objectUrl: null,
  pendingUrl: null,
  lastSaved: null,
  busy: false,
};

/* ---------- elements ---------- */

const $ = (id) => document.getElementById(id);

const startView = $("startView");
const editorView = $("editorView");
const tray = $("tray");
const fileInput = $("fileInput");
const replaceInput = $("replaceInput");
const sampleBtn = $("sampleBtn");
const startNotice = $("startNotice");
const editorNotice = $("editorNotice");

const board = $("board");
const stageViewport = $("stageViewport");
const stageCanvas = $("stageCanvas");
const cropBox = $("cropBox");
const rotateHandle = $("rotateHandle");
const handleButtons = Array.from(document.querySelectorAll(".handle"));

const fileName = $("fileName");
const fileDims = $("fileDims");
const resetBtn = $("resetBtn");
const inX = $("inX");
const inY = $("inY");
const inW = $("inW");
const inH = $("inH");
const inAngle = $("inAngle");
const zeroAngleBtn = $("zeroAngleBtn");
const fitBtn = $("fitBtn");

const previewWrap = $("previewWrap");
const previewCanvas = $("previewCanvas");
const repeatSeg = $("repeatSeg");
const zoomRange = $("zoomRange");
const zoomOut = $("zoomOut");
const zoomMinus = $("zoomMinus");
const zoomPlus = $("zoomPlus");
const zoomReset = $("zoomReset");
const previewSize = $("previewSize");
const previewWarn = $("previewWarn");
const warnText = $("warnText");
const warnFit = $("warnFit");

const formatSeg = $("formatSeg");
const avifOption = $("avifOption");
const qualityRow = $("qualityRow");
const qualityRange = $("qualityRange");
const qualityOut = $("qualityOut");
const matteRow = $("matteRow");
const matteColor = $("matteColor");
const downloadBtn = $("downloadBtn");
const exportHintTop = $("exportHintTop");
const exportHintBottom = $("exportHintBottom");
const liveStatus = $("liveStatus");

/* ---------- small helpers ---------- */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

function normDeg(a) {
  let r = a - 360 * Math.round(a / 360);
  r = Math.round(r * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function fmtAngle(a) {
  const r = Math.round(a * 100) / 100;
  return String(Object.is(r, -0) ? 0 : r);
}

const stripExt = (name) => name.replace(/\.[^./\\]+$/, "");
const extOf = (name) => (name.match(/\.([^./\\]+)$/) || [])[1]?.toLowerCase() || "";

function formatBytes(bytes) {
  if (!bytes) return "0 KB";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

function isImageFile(file) {
  return file.type.startsWith("image/") || IMAGE_EXT.has(extOf(file.name));
}

function isSvg(file) {
  return file.type === "image/svg+xml" || extOf(file.name) === "svg";
}

function baseNameFor(name) {
  return (stripExt(name || "") || "image").replace(/[\\/:*?"<>|]+/g, "-").replace(/[\u0000-\u001f]/g, "").trim() || "image";
}

function outputName() {
  return `${state.baseName}-tile.${FORMATS[state.format].ext}`;
}

function notify(message) {
  const el = editorView.hidden ? startNotice : editorNotice;
  el.textContent = message;
  el.hidden = false;
}

function hideNotices() {
  startNotice.hidden = true;
  editorNotice.hidden = true;
}

/* ---------- geometry ---------- */

/** Axis-aligned bounds of the rotated source image in view-space pixels. */
function imageAABB() {
  const c = Math.abs(Math.cos(state.angle * RAD));
  const s = Math.abs(Math.sin(state.angle * RAD));
  const hw = (state.width * c + state.height * s) / 2;
  const hh = (state.width * s + state.height * c) / 2;
  return { x0: state.px - hw, y0: state.py - hh, x1: state.px + hw, y1: state.py + hh };
}

/** Integer bounds a crop may occupy: the image's bounding box. */
function imageBounds() {
  const a = imageAABB();
  return { minX: Math.floor(a.x0), minY: Math.floor(a.y0), maxX: Math.ceil(a.x1), maxY: Math.ceil(a.y1) };
}

/** Bounds for edits that must not force an existing overhang to jump. */
function editBounds() {
  const b = imageBounds();
  const c = state.crop;
  return {
    minX: Math.min(b.minX, c.x),
    minY: Math.min(b.minY, c.y),
    maxX: Math.max(b.maxX, c.x + c.w),
    maxY: Math.max(b.maxY, c.y + c.h),
  };
}

/** Rect in view space that the stage shows: image bounds, crop, and a little air for the knob. */
function targetView() {
  const a = imageAABB();
  const c = state.crop;
  const x0 = Math.min(a.x0, c.x);
  const y0 = Math.min(a.y0, c.y);
  const x1 = Math.max(a.x1, c.x + c.w);
  const y1 = Math.max(a.y1, c.y + c.h);
  const pad = Math.max(0.055 * Math.max(x1 - x0, y1 - y0), 16);
  return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 };
}

/** True when all four crop corners fall within the rotated source image. */
function cornersInside(rect = state.crop) {
  const cos = Math.cos(state.angle * RAD);
  const sin = Math.sin(state.angle * RAD);
  const pts = [
    [rect.x, rect.y],
    [rect.x + rect.w, rect.y],
    [rect.x + rect.w, rect.y + rect.h],
    [rect.x, rect.y + rect.h],
  ];
  for (const [x, y] of pts) {
    const dx = x - state.px;
    const dy = y - state.py;
    const u = dx * cos + dy * sin + state.width / 2;
    const v = -dx * sin + dy * cos + state.height / 2;
    if (u < -0.02 || v < -0.02 || u > state.width + 0.02 || v > state.height + 0.02) return false;
  }
  return true;
}

function clientToView(clientX, clientY) {
  const r = stageViewport.getBoundingClientRect();
  return {
    x: state.view.x + ((clientX - r.left) * state.view.w) / r.width,
    y: state.view.y + ((clientY - r.top) * state.view.h) / r.height,
  };
}

function cropCentreClient() {
  const r = stageViewport.getBoundingClientRect();
  const c = state.crop;
  return {
    x: r.left + ((c.x + c.w / 2 - state.view.x) * r.width) / state.view.w,
    y: r.top + ((c.y + c.h / 2 - state.view.y) * r.height) / state.view.h,
  };
}

/* ---------- crop & rotation mutations ---------- */

function setCrop(rect) {
  state.crop = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
  state.lastSaved = null;
  requestRender();
}

function moveBy(dx, dy) {
  const b = editBounds();
  const c = state.crop;
  setCrop({
    x: clamp(c.x + dx, b.minX, b.maxX - c.w),
    y: clamp(c.y + dy, b.minY, b.maxY - c.h),
    w: c.w,
    h: c.h,
  });
}

/** Resize relative to the current crop (keyboard nudges and number inputs). */
function resizeBy(edges, dx, dy) {
  const b = editBounds();
  const c = state.crop;
  resizeFrom(c, edges, dx, dy, b);
}

/** Resize starting from a fixed rect (pointer drags, so deltas never accumulate error). */
function resizeFrom(start, edges, dx, dy, b) {
  let left = start.x;
  let top = start.y;
  let right = start.x + start.w;
  let bottom = start.y + start.h;
  if (edges.left) left = clamp(start.x + dx, b.minX, right - 1);
  if (edges.right) right = clamp(start.x + start.w + dx, left + 1, b.maxX);
  if (edges.top) top = clamp(start.y + dy, b.minY, bottom - 1);
  if (edges.bottom) bottom = clamp(start.y + start.h + dy, top + 1, b.maxY);
  setCrop({ x: left, y: top, w: right - left, h: bottom - top });
}

/** Rotate the image by delta degrees around the crop centre, so the crop stays put. */
function rotateBy(delta) {
  if (!delta) return;
  const r = delta * RAD;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const cx = state.crop.x + state.crop.w / 2;
  const cy = state.crop.y + state.crop.h / 2;
  const dx = state.px - cx;
  const dy = state.py - cy;
  state.px = cx + dx * cos - dy * sin;
  state.py = cy + dx * sin + dy * cos;
  state.angle = normDeg(state.angle + delta);
  state.lastSaved = null;
  requestRender();
}

/** Shrink (and if needed slide) the crop so every corner sits inside the image. */
function fitInside() {
  if (!state.img || cornersInside()) return;
  const c = state.crop;
  const th = state.angle * RAD;
  const cos = Math.cos(th);
  const sin = Math.sin(th);
  const ac = Math.abs(cos);
  const as = Math.abs(sin);

  // Largest scale at which an axis-aligned w×h rect fits in the rotated image.
  const s = Math.min(
    1,
    state.width / (c.w * ac + c.h * as),
    state.height / (c.w * as + c.h * ac),
  );

  const cx = c.x + c.w / 2;
  const cy = c.y + c.h / 2;
  const dx = cx - state.px;
  const dy = cy - state.py;
  const ux = dx * cos + dy * sin;    // crop centre in image coordinates (origin at image centre)
  const uy = -dx * sin + dy * cos;

  const baseW = Math.max(1, Math.floor(c.w * s + 1e-6));
  const baseH = Math.max(1, Math.floor(c.h * s + 1e-6));

  for (let shrink = 0; shrink < 6; shrink += 1) {
    const nw = Math.max(1, baseW - shrink);
    const nh = Math.max(1, baseH - shrink);
    // Half-extents of the crop rect measured in image coordinates.
    const ex = (nw * ac + nh * as) / 2;
    const ey = (nw * as + nh * ac) / 2;
    const limX = Math.max(0, state.width / 2 - ex - 1e-4);
    const limY = Math.max(0, state.height / 2 - ey - 1e-4);
    const cux = clamp(ux, -limX, limX);
    const cuy = clamp(uy, -limY, limY);
    const ncx = state.px + cux * cos - cuy * sin;
    const ncy = state.py + cux * sin + cuy * cos;
    const rect = { x: Math.round(ncx - nw / 2), y: Math.round(ncy - nh / 2), w: nw, h: nh };
    if (cornersInside(rect)) {
      setCrop(rect);
      return;
    }
  }
}

function resetAll() {
  if (!state.img) return;
  state.crop = { x: 0, y: 0, w: state.width, h: state.height };
  state.angle = 0;
  state.px = state.width / 2;
  state.py = state.height / 2;
  state.lastSaved = null;
  hideNotices();
  requestRender();
}

function announce(prefix = "") {
  if (!state.img) return;
  const c = state.crop;
  liveStatus.textContent = `${prefix}Crop ${c.w} by ${c.h} pixels, at ${c.x}, ${c.y}. Angle ${fmtAngle(state.angle)} degrees.`;
}

/* ---------- rendering ---------- */

function requestRender() {
  if (state.raf) return;
  state.raf = requestAnimationFrame(() => {
    state.raf = 0;
    renderAll();
  });
}

function renderAll() {
  if (!state.img) return;
  sizeStage();
  drawStage();
  positionOverlay();
  updateTile();
  drawPreview();
  syncControls();
  syncExportUI();
}

function sizeStage() {
  const base = targetView();
  const cs = getComputedStyle(board);
  const availW = Math.max(120, board.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
  const maxH = Math.max(280, Math.min(600, window.innerHeight * 0.6));
  // Keep a band above the image so the rotation knob never leaves the board.
  const knobSpace = 74;
  const fit = Math.min(availW / base.w, (maxH - knobSpace) / base.h);
  const extraTop = knobSpace / fit;
  const view = { x: base.x, y: base.y - extraTop, w: base.w, h: base.h + extraTop };
  state.view = view;
  const cssW = Math.max(1, Math.round(view.w * fit));
  const cssH = Math.max(1, Math.round(view.h * fit));
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const bw = Math.round(cssW * dpr);
  const bh = Math.round(cssH * dpr);
  if (stageCanvas.width !== bw || stageCanvas.height !== bh) {
    stageCanvas.width = bw;
    stageCanvas.height = bh;
  }
  stageViewport.style.width = `${cssW}px`;
  stageViewport.style.height = `${cssH}px`;
  state.cssW = cssW;
  state.cssH = cssH;
  state.dpr = dpr;
  state.k = Math.min(cssW / view.w, cssH / view.h);
}

function applyImageTransform(ctx, k, v) {
  ctx.translate((state.px - v.x) * k, (state.py - v.y) * k);
  ctx.rotate(state.angle * RAD);
  ctx.scale(k, k);
  ctx.translate(-state.width / 2, -state.height / 2);
}

function drawChecker(ctx, x, y, w, h, size, a, b) {
  if (w <= 0 || h <= 0) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  const cols = Math.ceil(w / size);
  const rows = Math.ceil(h / size);
  for (let r = 0; r < rows; r += 1) {
    for (let q = 0; q < cols; q += 1) {
      ctx.fillStyle = (r + q) % 2 ? a : b;
      ctx.fillRect(x + q * size, y + r * size, size, size);
    }
  }
  ctx.restore();
}

function drawStage() {
  const v = state.view;
  const c = state.crop;
  const k = state.k;
  const ctx = stageCanvas.getContext("2d");
  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = k < 1 ? "high" : "medium";

  ctx.fillStyle = "#0e0d0b";
  ctx.fillRect(0, 0, state.cssW, state.cssH);

  // Faint checks everywhere: empty space reads as transparent.
  drawChecker(ctx, 0, 0, state.cssW, state.cssH, 9, "#191815", "#151412");

  // The whole image, dimmed.
  ctx.save();
  ctx.globalAlpha = 0.34;
  applyImageTransform(ctx, k, v);
  ctx.drawImage(state.img, 0, 0, state.width, state.height);
  ctx.restore();

  // The cropped region at full strength.
  const rx = (c.x - v.x) * k;
  const ry = (c.y - v.y) * k;
  const rw = c.w * k;
  const rh = c.h * k;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rx, ry, rw, rh);
  ctx.clip();
  drawChecker(ctx, rx, ry, rw, rh, 9, "#191815", "#151412");
  ctx.save();
  applyImageTransform(ctx, k, v);
  ctx.drawImage(state.img, 0, 0, state.width, state.height);
  ctx.restore();
  ctx.restore();

  // Hairline around the rotated source image.
  ctx.save();
  applyImageTransform(ctx, k, v);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.26)";
  ctx.lineWidth = 1 / k;
  ctx.strokeRect(0, 0, state.width, state.height);
  ctx.restore();
}

function positionOverlay() {
  const v = state.view;
  const c = state.crop;
  cropBox.style.left = `${((c.x - v.x) / v.w) * 100}%`;
  cropBox.style.top = `${((c.y - v.y) / v.h) * 100}%`;
  cropBox.style.width = `${(c.w / v.w) * 100}%`;
  cropBox.style.height = `${(c.h / v.h) * 100}%`;
}

/** Draw the cropped + rotated tile into the working canvas used by the live preview. */
function updateTile() {
  const c = state.crop;
  const ts = Math.min(1, TILE_MAX / Math.max(c.w, c.h));
  const tw = Math.max(1, Math.round(c.w * ts));
  const th = Math.max(1, Math.round(c.h * ts));
  const tile = state.tile;
  if (tile.width !== tw) tile.width = tw;
  if (tile.height !== th) tile.height = th;
  const ctx = tile.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, tw, th);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.setTransform(ts, 0, 0, ts, 0, 0);
  ctx.translate(state.px - c.x, state.py - c.y);
  ctx.rotate(state.angle * RAD);
  ctx.translate(-state.width / 2, -state.height / 2);
  ctx.drawImage(state.img, 0, 0, state.width, state.height);
}

function drawPreview() {
  const pw = previewWrap.clientWidth;
  const ph = previewWrap.clientHeight;
  if (!pw || !ph) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const bw = Math.round(pw * dpr);
  const bh = Math.round(ph * dpr);
  if (previewCanvas.width !== bw) previewCanvas.width = bw;
  if (previewCanvas.height !== bh) previewCanvas.height = bh;

  const ctx = previewCanvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#0e0d0b";
  ctx.fillRect(0, 0, pw, ph);

  // The tile repeats without end, so the pane is always full: matte ground for
  // JPG (which has no alpha), a checkerboard for every other format.
  if (state.format === "jpeg") {
    ctx.fillStyle = state.matte;
    ctx.fillRect(0, 0, pw, ph);
  } else {
    drawChecker(ctx, 0, 0, pw, ph, 10, "#1b1a17", "#151412");
  }

  const c = state.crop;
  const n = state.repeat;
  const zoom = state.zoom;
  const ar = c.w / c.h;
  // At 100% the n × n repeat fits the pane; zoom scales the tiles around it.
  const tw = Math.min(pw / n, (ph / n) * ar) * zoom;   // on-screen tile width, CSS px
  const th = tw / ar;                                   // on-screen tile height, CSS px
  const tileW = state.tile.width;
  const tileH = state.tile.height;

  // Top-left of the centred n × n block, moved by the pan offset and wrapped to one tile.
  const originX = pw / 2 - (n * tw) / 2 + state.panX;
  const originY = ph / 2 - (n * th) / 2 + state.panY;
  const ox = ((originX % tw) + tw) % tw;
  const oy = ((originY % th) + th) % th;
  const cols = Math.ceil((pw - ox) / tw) + 1;
  const rows = Math.ceil((ph - oy) / th) + 1;

  // One pattern fill covers the whole pane, starting one tile up and to the left.
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.translate(ox - tw, oy - th);
  ctx.scale(tw / tileW, th / tileH);
  ctx.fillStyle = ctx.createPattern(state.tile, "repeat");
  ctx.fillRect(0, 0, cols * tileW, rows * tileH);
}

/* ---------- preview view: zoom + pan ---------- */

function syncZoomUI() {
  const pct = Math.round(state.zoom * 100);
  if (Number(zoomRange.value) !== pct) zoomRange.value = String(pct);
  zoomOut.textContent = `${pct}%`;
  zoomMinus.disabled = state.zoom <= ZOOM_MIN + 1e-9;
  zoomPlus.disabled = state.zoom >= ZOOM_MAX - 1e-9;
  zoomReset.disabled = Math.abs(state.zoom - 1) < 1e-9 && state.panX === 0 && state.panY === 0;
}

function setZoom(z) {
  state.zoom = clamp(Math.round(z * 100) / 100, ZOOM_MIN, ZOOM_MAX);
  syncZoomUI();
  requestRender();
}

function resetPreviewView() {
  state.zoom = 1;
  state.panX = 0;
  state.panY = 0;
  syncZoomUI();
  requestRender();
  liveStatus.textContent = "Preview view reset: 100%, centred.";
}

/* ---------- UI sync ---------- */

function syncControls(force = false) {
  const c = state.crop;
  if (force || document.activeElement !== inX) inX.value = c.x;
  if (force || document.activeElement !== inY) inY.value = c.y;
  if (force || document.activeElement !== inW) inW.value = c.w;
  if (force || document.activeElement !== inH) inH.value = c.h;
  if (force || document.activeElement !== inAngle) inAngle.value = fmtAngle(state.angle);
  previewSize.textContent = `${c.w} × ${c.h} px tile`;
}

function syncExportUI() {
  const inside = cornersInside();
  previewWarn.hidden = inside;
  if (!inside) {
    warnText.textContent = state.format === "jpeg"
      ? "Crop reaches past the image. The empty corners fill with the matte colour."
      : "Crop reaches past the image. The empty corners stay transparent.";
  }
  if (state.lastSaved) {
    exportHintTop.textContent = `Saved ${formatBytes(state.lastSaved.size)} · ${state.crop.w} × ${state.crop.h} px`;
    exportHintBottom.textContent = state.lastSaved.name;
  } else {
    exportHintTop.textContent = `${state.crop.w} × ${state.crop.h} px · ${FORMATS[state.format].label}`;
    exportHintBottom.textContent = `Saves as ${outputName()}`;
  }
}

function selectFormat(value) {
  if (!FORMATS[value]) return;
  state.format = value;
  const f = FORMATS[value];
  qualityRow.hidden = !f.lossy;
  matteRow.hidden = value !== "jpeg";
  downloadBtn.textContent = `Download ${f.label}`;
  state.lastSaved = null;
  requestRender();
}

/* ---------- loading images ---------- */

function loadViaImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("decode"));
    };
    img.src = url;
  });
}

async function loadFile(file) {
  if (!file) return;
  if (!isImageFile(file)) {
    notify("That file isn’t an image Quicktiles can open. Try PNG, JPG, WebP, GIF, BMP or AVIF.");
    return;
  }

  state.pendingUrl = null;
  let source = null;
  try {
    if (typeof createImageBitmap === "function" && !isSvg(file)) {
      try {
        source = await createImageBitmap(file, { imageOrientation: "from-image" });
      } catch {
        source = null;
      }
    }
    if (!source) {
      const { img, url } = await loadViaImage(file);
      source = img;
      state.pendingUrl = url;
    }
    const w = source.width || source.naturalWidth || 0;
    const h = source.height || source.naturalHeight || 0;
    if (!w || !h) {
      try { source.close?.(); } catch { /* not a bitmap */ }
      throw new Error("empty");
    }
    if (w > MAX_EDGE || h > MAX_EDGE || w * h > MAX_PIXELS) {
      try { source.close?.(); } catch { /* not a bitmap */ }
      if (state.pendingUrl) { URL.revokeObjectURL(state.pendingUrl); state.pendingUrl = null; }
      notify(`That image is ${w} × ${h} px. Quicktiles handles up to 100 megapixels and 16,000 px on an edge.`);
      return;
    }
    startEditing(source, w, h, file.name || "pasted-image.png", file.size || 0);
  } catch {
    if (state.pendingUrl) { URL.revokeObjectURL(state.pendingUrl); state.pendingUrl = null; }
    notify(`Couldn’t open “${file.name || "that image"}”. It may be damaged or in a format this browser can’t decode.`);
  }
}

function startEditing(img, w, h, name, size) {
  if (state.objectUrl) {
    URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = null;
  }
  if (state.img && state.img !== img) {
    try { state.img.close?.(); } catch { /* plain <img> */ }
  }

  state.img = img;
  if (state.pendingUrl) {
    state.objectUrl = state.pendingUrl;
    state.pendingUrl = null;
  }
  state.width = w;
  state.height = h;
  state.crop = { x: 0, y: 0, w, h };
  state.angle = 0;
  state.px = w / 2;
  state.py = h / 2;
  state.baseName = baseNameFor(name);
  state.lastSaved = null;
  state.drag = null;
  state.busy = false;
  state.zoom = 1;
  state.panX = 0;
  state.panY = 0;
  state.panDrag = null;
  previewWrap.classList.remove("is-panning");
  syncZoomUI();
  document.body.classList.remove("is-dragging");

  hideNotices();
  fileName.textContent = name;
  fileDims.textContent = `${w} × ${h} px source${size ? ` · ${formatBytes(size)}` : ""}`;
  downloadBtn.disabled = false;

  startView.hidden = true;
  editorView.hidden = false;
  document.body.classList.add("is-editing");
  window.scrollTo({ top: 0 });
  requestRender();
}

/* ---------- sample texture ---------- */

function drawSampleTexture(ctx, W, H) {
  const S = 280;
  const half = S / 2;
  const colors = { paper: "#f3ede1", clay: "#c8502f", ink: "#1f1c18", sage: "#6f8f6a", ochre: "#d9a441" };

  ctx.fillStyle = colors.paper;
  ctx.fillRect(0, 0, W, H);

  for (let gy = 0; gy * S < H; gy += 1) {
    for (let gx = 0; gx * S < W; gx += 1) {
      const x = gx * S;
      const y = gy * S;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, S, S);
      ctx.clip();
      ctx.fillStyle = colors.paper;
      ctx.fillRect(x, y, S, S);

      // Four corner fans
      ctx.fillStyle = colors.clay;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, y, half, 0, Math.PI / 2); ctx.closePath(); ctx.fill();
      ctx.fillStyle = colors.ink;
      ctx.beginPath(); ctx.moveTo(x + S, y); ctx.arc(x + S, y, half, Math.PI / 2, Math.PI); ctx.closePath(); ctx.fill();
      ctx.fillStyle = colors.ink;
      ctx.beginPath(); ctx.moveTo(x, y + S); ctx.arc(x, y + S, half, -Math.PI / 2, 0); ctx.closePath(); ctx.fill();
      ctx.fillStyle = colors.sage;
      ctx.beginPath(); ctx.moveTo(x + S, y + S); ctx.arc(x + S, y + S, half, Math.PI, Math.PI * 1.5); ctx.closePath(); ctx.fill();

      // Ochre disc with an ink diamond in the middle
      const mx = x + half;
      const my = y + half;
      ctx.fillStyle = colors.ochre;
      ctx.beginPath(); ctx.arc(mx, my, 52, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "rgba(243,237,225,0.8)";
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(mx, my, 64, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = colors.ink;
      ctx.beginPath();
      ctx.moveTo(mx, my - 26); ctx.lineTo(mx + 26, my); ctx.lineTo(mx, my + 26); ctx.lineTo(mx - 26, my);
      ctx.closePath(); ctx.fill();
      ctx.restore();
    }
  }

  // Paper grain so the repeat check has something to hide seams in.
  let seed = 20261214;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 5200; i += 1) {
    const x = rand() * W;
    const y = rand() * H;
    const dark = rand() > 0.45;
    ctx.fillStyle = dark ? `rgba(20, 16, 10, ${0.02 + rand() * 0.04})` : `rgba(255, 250, 238, ${0.03 + rand() * 0.05})`;
    const size = 1 + rand() * 2;
    ctx.fillRect(x, y, size, size);
  }
}

async function useSample() {
  hideNotices();
  const W = 1200;
  const H = 900;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  drawSampleTexture(canvas.getContext("2d"), W, H);
  let bmp = null;
  try {
    bmp = await createImageBitmap(canvas);
  } catch {
    bmp = null;
  }
  if (bmp) {
    startEditing(bmp, W, H, "cement-tiles-sample.png", 0);
    return;
  }
  canvas.toBlob((blob) => {
    if (blob) loadFile(new File([blob], "cement-tiles-sample.png", { type: "image/png" }));
  }, "image/png");
}

/* ---------- pointer gestures: draw, move, resize, rotate ---------- */

function beginWindowDrag(drag) {
  state.drag = drag;
  document.body.classList.add("is-dragging");
}

function endDrag(e) {
  const d = state.drag;
  if (!d) return;
  if (e && e.pointerId !== undefined && d.pointerId !== e.pointerId) return;

  if (d.kind === "draw") {
    const r = d.current;
    if (!r || r.w < 2 || r.h < 2) {
      state.crop = { ...d.prevCrop };
    } else {
      announce("Crop drawn. ");
    }
  }
  if (d.kind === "resize" && d.el) d.el.classList.remove("is-active");
  try { d.el?.releasePointerCapture?.(d.pointerId); } catch { /* already released */ }
  state.drag = null;
  document.body.classList.remove("is-dragging");
  requestRender();
}

function onPointerMove(e) {
  const d = state.drag;
  if (!d || e.pointerId !== d.pointerId) return;

  if (d.kind === "move") {
    const p = clientToView(e.clientX, e.clientY);
    const dx = Math.round(p.x - d.px);
    const dy = Math.round(p.y - d.py);
    const b = d.bounds;
    setCrop({
      x: clamp(d.start.x + dx, b.minX, b.maxX - d.start.w),
      y: clamp(d.start.y + dy, b.minY, b.maxY - d.start.h),
      w: d.start.w,
      h: d.start.h,
    });
    return;
  }

  if (d.kind === "resize") {
    const p = clientToView(e.clientX, e.clientY);
    resizeFrom(d.start, d.edges, Math.round(p.x - d.px), Math.round(p.y - d.py), d.bounds);
    return;
  }

  if (d.kind === "draw") {
    const p = clientToView(e.clientX, e.clientY);
    const b = d.bounds;
    const bx = clamp(Math.round(p.x), b.minX, b.maxX);
    const by = clamp(Math.round(p.y), b.minY, b.maxY);
    const r = {
      x: Math.min(d.ax, bx),
      y: Math.min(d.ay, by),
      w: Math.abs(bx - d.ax),
      h: Math.abs(by - d.ay),
    };
    d.current = r;
    if (r.w >= 1 && r.h >= 1) setCrop(r);
    return;
  }

  if (d.kind === "rotate") {
    const c = cropCentreClient();
    const a = Math.atan2(e.clientY - c.y, e.clientX - c.x);
    const delta = normDeg((a - d.a0) / RAD);
    let deg = d.startAngle + delta;
    const snap = Math.round(deg / 90) * 90;
    if (Math.abs(deg - snap) <= SNAP_TOLERANCE) deg = snap;
    rotateBy(normDeg(deg - state.angle));
  }
}

window.addEventListener("pointermove", onPointerMove);
window.addEventListener("pointerup", endDrag);
window.addEventListener("pointercancel", endDrag);
window.addEventListener("blur", () => { if (state.drag) endDrag(); });

/** Begin drawing a fresh crop from the pointer position. */
function startDraw(e) {
  const p = clientToView(e.clientX, e.clientY);
  const b = imageBounds();
  state.drag = {
    kind: "draw",
    pointerId: e.pointerId,
    el: stageViewport,
    ax: clamp(Math.round(p.x), b.minX, b.maxX),
    ay: clamp(Math.round(p.y), b.minY, b.maxY),
    bounds: b,
    prevCrop: { ...state.crop },
    current: null,
  };
  try { stageViewport.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  document.body.classList.add("is-dragging");
}

// Draw a new crop by dragging on the stage outside the crop frame.
stageViewport.addEventListener("pointerdown", (e) => {
  if (!state.img || state.drag || e.button > 0) return;
  e.preventDefault();
  startDraw(e);
});

// Drag inside the frame to move it. While the frame still covers the whole
// image there is nothing to move, so a drag inside draws a new crop instead.
cropBox.addEventListener("pointerdown", (e) => {
  if (!state.img || state.drag || e.button > 0) return;
  e.preventDefault();
  cropBox.focus({ preventScroll: true });

  const a = imageAABB();
  const c = state.crop;
  const coversAll = c.x <= a.x0 + 0.5 && c.y <= a.y0 + 0.5
    && c.x + c.w >= a.x1 - 0.5 && c.y + c.h >= a.y1 - 0.5;
  if (coversAll) {
    startDraw(e);
    return;
  }

  const p = clientToView(e.clientX, e.clientY);
  beginWindowDrag({
    kind: "move",
    pointerId: e.pointerId,
    el: cropBox,
    px: p.x,
    py: p.y,
    start: { ...c },
    bounds: editBounds(),
  });
  try { cropBox.setPointerCapture(e.pointerId); } catch { /* ignore */ }
});

// Resize with any of the eight handles.
for (const handle of handleButtons) {
  handle.addEventListener("pointerdown", (e) => {
    if (!state.img || state.drag || e.button > 0) return;
    e.preventDefault();
    e.stopPropagation();
    handle.focus({ preventScroll: true });
    const p = clientToView(e.clientX, e.clientY);
    beginWindowDrag({
      kind: "resize",
      pointerId: e.pointerId,
      el: handle,
      edges: HANDLE_EDGES[handle.dataset.handle],
      px: p.x,
      py: p.y,
      start: { ...state.crop },
      bounds: editBounds(),
    });
    handle.classList.add("is-active");
    try { handle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  });
}

// Rotate with the red knob.
rotateHandle.addEventListener("pointerdown", (e) => {
  if (!state.img || state.drag || e.button > 0) return;
  e.preventDefault();
  e.stopPropagation();
  rotateHandle.focus({ preventScroll: true });
  const c = cropCentreClient();
  beginWindowDrag({
    kind: "rotate",
    pointerId: e.pointerId,
    el: rotateHandle,
    a0: Math.atan2(e.clientY - c.y, e.clientX - c.x),
    startAngle: state.angle,
  });
  try { rotateHandle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
});

/* ---------- keyboard ---------- */

const ARROWS = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

for (const handle of handleButtons) {
  handle.addEventListener("keydown", (e) => {
    if (!state.img) return;
    const d = ARROWS[e.key];
    if (!d) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    resizeBy(HANDLE_EDGES[handle.dataset.handle], d[0] * step, d[1] * step);
    announce(`${HANDLE_NAMES[handle.dataset.handle]} handle. `);
  });
}

cropBox.addEventListener("keydown", (e) => {
  if (!state.img || e.target !== cropBox) return;
  const d = ARROWS[e.key];
  if (!d) return;
  e.preventDefault();
  const step = e.shiftKey ? 10 : 1;
  moveBy(d[0] * step, d[1] * step);
  announce("Crop moved. ");
});

rotateHandle.addEventListener("keydown", (e) => {
  if (!state.img) return;
  const dir = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1
    : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
  if (!dir) return;
  e.preventDefault();
  rotateBy(dir * (e.shiftKey ? 1 : 0.1));
  announce("Rotation. ");
});

/* ---------- number inputs ---------- */

function commitCropInput(which) {
  if (!state.img) return;
  const el = { x: inX, y: inY, w: inW, h: inH }[which];
  const raw = Number(el.value);
  if (el.value === "" || !Number.isFinite(raw)) return;
  const b = editBounds();
  const c = { ...state.crop };
  const v = Math.round(raw);
  if (which === "x") c.x = clamp(v, b.minX, b.maxX - c.w);
  if (which === "y") c.y = clamp(v, b.minY, b.maxY - c.h);
  if (which === "w") c.w = clamp(v, 1, b.maxX - c.x);
  if (which === "h") c.h = clamp(v, 1, b.maxY - c.y);
  setCrop(c);
}

for (const [which, el] of [["x", inX], ["y", inY], ["w", inW], ["h", inH]]) {
  el.addEventListener("input", () => commitCropInput(which));
  el.addEventListener("blur", () => syncControls(true));
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") el.blur(); });
}

inAngle.addEventListener("input", () => {
  if (!state.img || inAngle.value === "") return;
  const v = Number(inAngle.value);
  if (!Number.isFinite(v)) return;
  rotateBy(normDeg(v - state.angle));
});
inAngle.addEventListener("blur", () => syncControls(true));
inAngle.addEventListener("keydown", (e) => { if (e.key === "Enter") inAngle.blur(); });

zeroAngleBtn.addEventListener("click", () => {
  if (!state.img) return;
  rotateBy(normDeg(-state.angle));
  announce("Angle reset. ");
});

fitBtn.addEventListener("click", fitInside);
warnFit.addEventListener("click", fitInside);
resetBtn.addEventListener("click", resetAll);

/* ---------- preview controls ---------- */

repeatSeg.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-repeat]");
  if (!btn) return;
  state.repeat = Number(btn.dataset.repeat);
  state.panX = 0;
  state.panY = 0;
  for (const b of repeatSeg.querySelectorAll("button")) {
    const on = b === btn;
    b.classList.toggle("is-active", on);
    b.setAttribute("aria-pressed", String(on));
  }
  syncZoomUI();
  requestRender();
});

zoomRange.addEventListener("input", () => setZoom(Number(zoomRange.value) / 100));
zoomMinus.addEventListener("click", () => setZoom(state.zoom - ZOOM_BUTTON_STEP));
zoomPlus.addEventListener("click", () => setZoom(state.zoom + ZOOM_BUTTON_STEP));
zoomReset.addEventListener("click", resetPreviewView);

// Drag the repeating tile around inside the preview.
previewCanvas.addEventListener("pointerdown", (e) => {
  if (!state.img || e.button > 0 || state.panDrag) return;
  e.preventDefault();
  previewCanvas.focus({ preventScroll: true });
  state.panDrag = {
    pointerId: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    px: state.panX,
    py: state.panY,
  };
  previewWrap.classList.add("is-panning");
  try { previewCanvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
});

previewCanvas.addEventListener("pointermove", (e) => {
  const d = state.panDrag;
  if (!d || e.pointerId !== d.pointerId) return;
  state.panX = d.px + (e.clientX - d.x);
  state.panY = d.py + (e.clientY - d.y);
  syncZoomUI();
  requestRender();
});

function endPan(e) {
  const d = state.panDrag;
  if (!d || (e && e.pointerId !== undefined && e.pointerId !== d.pointerId)) return;
  try { previewCanvas.releasePointerCapture?.(d.pointerId); } catch { /* ignore */ }
  state.panDrag = null;
  previewWrap.classList.remove("is-panning");
}

previewCanvas.addEventListener("pointerup", endPan);
previewCanvas.addEventListener("pointercancel", endPan);
previewCanvas.addEventListener("lostpointercapture", () => {
  if (!state.panDrag) return;
  state.panDrag = null;
  previewWrap.classList.remove("is-panning");
});
previewCanvas.addEventListener("dblclick", resetPreviewView);

previewCanvas.addEventListener("keydown", (e) => {
  if (!state.img) return;
  const panStep = e.shiftKey ? PAN_KEY_STEP * 3 : PAN_KEY_STEP;
  const zoomStep = e.shiftKey ? 0.1 : ZOOM_BUTTON_STEP;
  switch (e.key) {
    case "ArrowLeft": state.panX += panStep; break;
    case "ArrowRight": state.panX -= panStep; break;
    case "ArrowUp": state.panY += panStep; break;
    case "ArrowDown": state.panY -= panStep; break;
    case "+":
    case "=": setZoom(state.zoom + zoomStep); e.preventDefault(); return;
    case "-":
    case "_": setZoom(state.zoom - zoomStep); e.preventDefault(); return;
    case "0": resetPreviewView(); e.preventDefault(); return;
    default: return;
  }
  e.preventDefault();
  syncZoomUI();
  requestRender();
});

/* ---------- export ---------- */

formatSeg.addEventListener("change", (e) => {
  if (e.target.name === "format") selectFormat(e.target.value);
});

qualityRange.addEventListener("input", () => {
  state.quality = Number(qualityRange.value) / 100;
  qualityOut.textContent = `${qualityRange.value}%`;
  state.lastSaved = null;
  syncExportUI();
});

matteColor.addEventListener("input", () => {
  state.matte = matteColor.value;
  state.lastSaved = null;
  requestRender();
});

function canEncodeAvif() {
  try {
    const c = document.createElement("canvas");
    c.width = 2;
    c.height = 2;
    return c.toDataURL("image/avif").startsWith("data:image/avif");
  } catch {
    return false;
  }
}

async function download() {
  if (!state.img || state.busy) return;
  state.busy = true;
  const fmt = FORMATS[state.format];
  const label = `Download ${fmt.label}`;
  downloadBtn.disabled = true;
  downloadBtn.textContent = "Rendering…";
  editorNotice.hidden = true;

  try {
    await nextFrame();
    const c = state.crop;
    const out = document.createElement("canvas");
    out.width = c.w;
    out.height = c.h;
    const ctx = out.getContext("2d");
    if (!ctx) throw new Error("no-canvas");

    if (state.format === "jpeg") {
      ctx.fillStyle = state.matte;
      ctx.fillRect(0, 0, c.w, c.h);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.translate(state.px - c.x, state.py - c.y);
    ctx.rotate(state.angle * RAD);
    ctx.translate(-state.width / 2, -state.height / 2);
    ctx.drawImage(state.img, 0, 0, state.width, state.height);

    const blob = await new Promise((resolve) => {
      out.toBlob(resolve, fmt.mime, fmt.lossy ? state.quality : undefined);
    });
    if (!blob) throw new Error("encode");

    const name = outputName();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);

    state.lastSaved = { name, size: blob.size };
  } catch {
    state.lastSaved = null;
    notify("The browser couldn’t export that image. Try a smaller crop or another file type.");
  } finally {
    state.busy = false;
    downloadBtn.disabled = false;
    downloadBtn.textContent = label;
    syncExportUI();
  }
}

downloadBtn.addEventListener("click", download);

/* ---------- files: picker, drag & drop, paste ---------- */

fileInput.addEventListener("change", () => {
  const file = fileInput.files && fileInput.files[0];
  fileInput.value = "";
  if (file) loadFile(file);
});

replaceInput.addEventListener("change", () => {
  const file = replaceInput.files && replaceInput.files[0];
  replaceInput.value = "";
  if (file) loadFile(file);
});

sampleBtn.addEventListener("click", useSample);

function hasFiles(e) {
  return Boolean(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files"));
}

let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth += 1;
  tray.classList.add("is-dragging");
});
window.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
});
window.addEventListener("dragleave", (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) tray.classList.remove("is-dragging");
});
window.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  tray.classList.remove("is-dragging");
  const files = Array.from(e.dataTransfer.files || []);
  const file = files.find(isImageFile) || files[0];
  if (file) loadFile(file);
});

window.addEventListener("paste", (e) => {
  const items = Array.from(e.clipboardData?.items || []);
  const item = items.find((it) => it.kind === "file" && it.type.startsWith("image/"));
  const file = item?.getAsFile();
  if (file) {
    e.preventDefault();
    loadFile(file);
  }
});

/* ---------- resize & boot ---------- */

if ("ResizeObserver" in window) {
  const ro = new ResizeObserver(() => requestRender());
  ro.observe(board);
  ro.observe(previewWrap);
}
window.addEventListener("resize", requestRender);

if (!canEncodeAvif()) {
  avifOption.hidden = true;
  formatSeg.classList.add("cols-3");
}
selectFormat("png");
syncZoomUI();
