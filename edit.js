// מודול עריכה: הוספת טקסט, חתימות, ציור חופשי ומרקר, ושמירה לקובץ PDF.
// העריכות נשמרות בקואורדינטות מנורמלות (שבר מגודל העמוד) כדי לשרוד זום,
// ובזמן שמירה נצרבות לקובץ ע"י רסטריזציה של שכבת העריכה לכל עמוד עם pdf-lib.

import { createColorPicker, closeColorPickers } from './colorpicker.js';
import { createDropdown, closeDropdowns } from './dropdown.js';

const el = (id) => document.getElementById(id);

const SIG_FONTS = ['Segoe Script', 'Brush Script MT', 'Ink Free', 'Gabriola'];

let ctx = null;          // גשר ל-app.js: { viewer, getState, naturalSize }
let enabled = false;     // האם מצב העריכה פעיל
let tool = 'select';
let selected = null;     // אובייקט נבחר
let penColor = '#e02020', penWidth = 3;
let markerColor = '#ffe000';
let textColor = '#111111', textFontPx = 16, textFont = 'Segoe UI';
let pendingSig = null;    // תוצר מעצב החתימות שממתין למיקום

let uid = 0;
const nid = () => ++uid;

/* ---------------- נתוני עריכה לכל כרטיסייה ---------------- */

function data() {
  const st = ctx.getState();
  if (!st) return null;
  if (!st.editData) st.editData = { pages: {}, undo: [], redo: [] };
  return st.editData;
}
function pageData(pageNum) {
  const d = data();
  if (!d.pages[pageNum]) d.pages[pageNum] = { objects: [], strokes: [] };
  return d.pages[pageNum];
}

/* ---------------- אתחול ---------------- */

export function initEditor(context) {
  ctx = context;

  buildToast();
  wireToolbar();
  wireSignature();

  document.addEventListener('keydown', onKeydown, true);
  return {
    onPagesBuilt,      // אחרי בניית עמודים למסמך
    relayout,          // אחרי זום/שינוי גודל
    relayoutPage,      // אחרי רינדור עמוד בודד (גודל טבעי התעדכן)
    onTabChanged,      // אחרי מעבר כרטיסייה
    setDocEnabled,     // הפעלת/כיבוי כפתור העריכה
    isEditing: () => enabled,
    exitEdit,
    renderPageImage: (pageNum, scale) => renderPagePng(ctx.getState(), pageNum, scale), // לשימוש ההדפסה
    // לשימוש תפריטי שורת הכותרת
    saveDoc: (asNew) => save(asNew),
    exportImages: (scope) => exportPng(scope),
    undoEdit: () => undo(),
    redoEdit: () => redo(),
    hasEdits,
  };
}


// האם קיימות עריכות במסמך (מסמן ● בשורת הכותרת)
function hasEdits() {
  const st = ctx.getState();
  const pages = st?.editData?.pages;
  if (!pages) return false;
  return Object.values(pages).some((p) => p.objects.length || p.strokes.length);
}

function onTabChanged() {
  deselect();
  if (enabled) { ensureLayers(); relayout(); }
  updateUndoButtons();
}

function relayoutPage(pageNum) {
  if (!enabled) return;
  const st = ctx.getState();
  const rec = st?.pages?.[pageNum - 1];
  if (rec?.annotLayer) layoutPage(rec, pageNum);
}

/* ---------------- סרגל הכלים ---------------- */

function wireToolbar() {
  el('btn-edit').addEventListener('click', toggleEdit);

  for (const b of document.querySelectorAll('#edit-toolbar .et-tool')) {
    b.addEventListener('click', () => selectTool(b.dataset.tool));
  }
  el('et-undo').addEventListener('click', undo);
  el('et-redo').addEventListener('click', redo);
  el('et-delete').addEventListener('click', () => selected && deleteObject(selected));
  el('et-save').addEventListener('click', () => save(false));
  el('et-export').addEventListener('click', (e) => { e.stopPropagation(); toggleExportMenu(e.currentTarget); });
}

/* ---------------- תפריט ייצוא (PDF / PNG) ---------------- */

let exportMenuEl = null;
function toggleExportMenu(anchor) {
  if (exportMenuEl) { closeExportMenu(); return; }
  closeColorPickers(); closeDropdowns();
  const menu = document.createElement('div');
  menu.className = 'dd-menu export-menu';
  const items = [
    { label: 'שמירה בשם — PDF', act: () => save(true) },
    { label: 'עמוד נוכחי — PNG', act: () => exportPng('current') },
    { label: 'כל העמודים — PNG', act: () => exportPng('all') },
  ];
  for (const it of items) {
    const d = document.createElement('div');
    d.className = 'dd-opt';
    d.textContent = it.label;
    d.addEventListener('click', () => { closeExportMenu(); it.act(); });
    menu.appendChild(d);
  }
  menu.addEventListener('pointerdown', (e) => e.stopPropagation());
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  const mr = menu.getBoundingClientRect();
  let left = Math.max(6, r.right - mr.width);
  menu.style.left = left + 'px';
  menu.style.top = (r.bottom + 4) + 'px';
  exportMenuEl = menu;
  setTimeout(() => document.addEventListener('pointerdown', onExportDoc, true), 0);
}
function onExportDoc(e) { if (exportMenuEl && !exportMenuEl.contains(e.target)) closeExportMenu(); }
function closeExportMenu() {
  if (!exportMenuEl) return;
  exportMenuEl.remove(); exportMenuEl = null;
  document.removeEventListener('pointerdown', onExportDoc, true);
}

const cleanBase = (name) => (name || 'document').replace(/\.pdf$/i, '');

// מרנדר עמוד (תוכן ה-PDF + העריכות) לתמונת PNG
async function renderPagePng(st, pageNum, scale) {
  const page = await st.doc.getPage(pageNum);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const g = canvas.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: g, viewport }).promise;

  const pd = st.editData?.pages?.[pageNum];
  if (pd) {
    const W = canvas.width, H = canvas.height;
    for (const s of pd.strokes) drawStroke(g, s, W, H, scale);
    for (const obj of pd.objects) {
      if (obj.type === 'text') drawTextToCanvas(g, obj, W, H, scale);
      else await drawImageToCanvas(g, obj, W, H);
    }
  }
  return canvas.toDataURL('image/png');
}

async function exportPng(scope) {
  const st = ctx.getState();
  if (!st?.doc) return;
  const SCALE = 2;
  const base = cleanBase(st.name);

  if (scope === 'current') {
    toast('מייצא PNG…', true);
    try {
      const bytes = dataUrlToBytes(await renderPagePng(st, st.currentPage, SCALE));
      const res = await window.api.saveImageAs({ data: bytes, defaultName: `${base} - עמוד ${st.currentPage}.png` });
      if (res?.ok) toast('התמונה נשמרה ✓');
      else if (res?.canceled) hideToast();
      else toast('השמירה נכשלה: ' + (res?.error || 'שגיאה'));
    } catch (err) { console.error(err); toast('שגיאה בייצוא: ' + (err.message || err)); }
    return;
  }

  // כל העמודים → תיקייה
  const folder = await window.api.chooseFolder();
  if (!folder) return;
  const pad = String(st.numPages).length;
  let ok = 0;
  for (let p = 1; p <= st.numPages; p++) {
    toast(`מייצא PNG… ${p}/${st.numPages}`, true);
    try {
      const bytes = dataUrlToBytes(await renderPagePng(st, p, SCALE));
      const name = `${base} - ${String(p).padStart(pad, '0')}.png`;
      const r = await window.api.writeFileIn({ folder, name, data: bytes });
      if (r?.ok) ok++;
    } catch (err) { console.error('page', p, err); }
  }
  toast(`נשמרו ${ok} מתוך ${st.numPages} תמונות ✓`);
}

function setDocEnabled(on) {
  el('btn-edit').disabled = !on;
  if (!on && enabled) exitEdit();
}

function toggleEdit() {
  if (el('btn-edit').disabled) return;
  enabled ? exitEdit() : enterEdit();
}

function enterEdit() {
  enabled = true;
  el('edit-toolbar').classList.remove('hidden');
  el('btn-edit').classList.add('active');
  document.body.classList.add('edit-mode');
  selectTool('select');
  ensureLayers();
  updateUndoButtons();
}

function exitEdit() {
  enabled = false;
  deselect();
  endSigPlacement();
  closeExportMenu();
  el('edit-toolbar').classList.add('hidden');
  el('btn-edit').classList.remove('active');
  document.body.classList.remove('edit-mode', 'tool-select', 'tool-text', 'tool-pen', 'tool-marker', 'tool-signature');
}

function selectTool(t) {
  tool = t;
  deselect();
  for (const b of document.querySelectorAll('#edit-toolbar .et-tool')) {
    b.classList.toggle('active', b.dataset.tool === t);
  }
  document.body.classList.remove('tool-select', 'tool-text', 'tool-pen', 'tool-marker', 'tool-signature');
  document.body.classList.add('tool-' + t);
  renderOptions();
  updateDrawCursor();
  if (t === 'signature') openSignatureDesigner();
}

// סמן בצורת נקודה בגודל/צבע שנבחרו (עט/מרקר) — במקום צלב
const MARKER_WIDTH = 14;
function dotCursor(diameter, color, alpha) {
  const d = Math.max(4, Math.min(64, diameter));
  const pad = 3;
  const size = Math.ceil(d + pad * 2);
  const c = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d');
  g.beginPath();
  g.arc(c, c, d / 2, 0, Math.PI * 2);
  g.globalAlpha = alpha;
  g.fillStyle = color;
  g.fill();
  g.globalAlpha = 1;
  g.lineWidth = 1;
  g.strokeStyle = 'rgba(0,0,0,0.55)';
  g.stroke();
  // PNG נתמך אמין כסמן ב-Chromium (בניגוד ל-SVG)
  return `url("${canvas.toDataURL('image/png')}") ${Math.round(c)} ${Math.round(c)}, crosshair`;
}

function updateDrawCursor() {
  const st = ctx.getState();
  if (!st?.pages) return;
  let cur = '';
  if (tool === 'pen') cur = dotCursor(penWidth, penColor, 1);
  else if (tool === 'marker') cur = dotCursor(MARKER_WIDTH, markerColor, 0.4);
  for (const rec of st.pages) if (rec.drawCanvas) rec.drawCanvas.style.cursor = cur;
}

/* ---------------- פאנל אפשרויות הכלי ---------------- */

function renderOptions() {
  closeColorPickers();
  closeDropdowns();
  const box = el('et-options');
  box.innerHTML = '';
  if (tool === 'pen') {
    box.append(
      colorControl('צבע', penColor, (v) => { penColor = v; updateDrawCursor(); }),
      rangeControl('עובי', 1, 10, penWidth, (v) => { penWidth = v; updateDrawCursor(); }),
    );
  } else if (tool === 'marker') {
    box.append(colorControl('צבע', markerColor, (v) => { markerColor = v; updateDrawCursor(); }));
  } else if (tool === 'text' || (selected && selected.type === 'text')) {
    // בקרות טקסט מוצגות גם כשתיבת טקסט קיימת נבחרת — לא רק בכלי "טקסט"
    box.append(
      colorControl('צבע', textColor, (v) => { textColor = v; applySelectedText(); }),
      sizeControl(),
      fontControl(),
    );
  } else if (tool === 'select') {
    const hint = document.createElement('span');
    hint.style.cssText = 'font-size:12px;color:var(--text-dim)';
    hint.textContent = 'לחצו על אובייקט כדי לבחור, לגרור להזזה, לשנות גודל מהפינה';
    box.append(hint);
  }
}

function colorControl(label, value, onChange) {
  const l = document.createElement('label');
  l.textContent = label + ':';
  const picker = createColorPicker({ value, title: label, onChange });
  l.appendChild(picker.el);
  return l;
}
function rangeControl(label, min, max, value, onChange) {
  const l = document.createElement('label');
  l.textContent = label + ':';
  const inp = document.createElement('input');
  inp.type = 'range';
  inp.min = min; inp.max = max; inp.value = value;
  inp.addEventListener('input', () => onChange(parseInt(inp.value, 10)));
  l.appendChild(inp);
  return l;
}
function sizeControl() {
  const l = document.createElement('label');
  l.textContent = 'גודל:';
  const dd = createDropdown({
    options: [12, 14, 16, 18, 20, 24, 28, 36, 48],
    value: textFontPx,
    minWidth: 58,
    onChange: (v) => { textFontPx = parseInt(v, 10); applySelectedText(); },
  });
  l.appendChild(dd.el);
  return l;
}
function fontControl() {
  const l = document.createElement('label');
  l.textContent = 'גופן:';
  const dd = createDropdown({
    options: ['Segoe UI', 'Arial', 'David', 'Times New Roman', 'Courier New'],
    value: textFont,
    minWidth: 118,
    optionFont: true,
    onChange: (v) => { textFont = v; applySelectedText(); },
  });
  l.appendChild(dd.el);
  return l;
}

function applySelectedText() {
  if (!selected || selected.type !== 'text') return;
  selected.color = textColor;
  selected.fontPx = textFontPx;
  selected.fontFamily = textFont;
  styleTextEl(selected);
  pushUndo();
}

/* ---------------- שכבות עריכה בעמודים ---------------- */

function onPagesBuilt() {
  if (enabled) ensureLayers();
}

// יוצר שכבת עריכה + קנבס ציור לכל עמוד (פעם אחת)
function ensureLayers() {
  const st = ctx.getState();
  if (!st || !st.doc) return;
  st.pages.forEach((rec, i) => {
    if (rec.annotLayer) return;
    const layer = document.createElement('div');
    layer.className = 'annot-layer';
    const canvas = document.createElement('canvas');
    canvas.className = 'annot-draw';
    layer.appendChild(canvas);
    rec.el.appendChild(layer);
    rec.annotLayer = layer;
    rec.drawCanvas = canvas;
    wireLayer(rec, i + 1);
    layoutPage(rec, i + 1);
  });
  updateDrawCursor();
}

function pageDims(rec) {
  const st = ctx.getState();
  const n = ctx.naturalSize(rec, st);
  return { W: n.w * st.scale, H: n.h * st.scale, n };
}

function relayout() {
  const st = ctx.getState();
  if (!st || !st.doc) return;
  st.pages.forEach((rec, i) => { if (rec.annotLayer) layoutPage(rec, i + 1); });
}

// ממקם מחדש את כל האובייקטים והציורים של עמוד לפי הזום הנוכחי
function layoutPage(rec, pageNum) {
  const { W, H } = pageDims(rec);
  const pd = pageData(pageNum);

  // קנבס ציור
  const canvas = rec.drawCanvas;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.floor(W * dpr));
  canvas.height = Math.max(1, Math.floor(H * dpr));
  redrawStrokes(rec, pageNum);

  // אובייקטים
  for (const obj of pd.objects) {
    if (!obj._el) createObjectEl(rec, pageNum, obj);
    positionObjectEl(obj, W, H);
  }
}

function positionObjectEl(obj, W, H) {
  const e = obj._el;
  e.style.left = `${obj.nx * W}px`;
  e.style.top = `${obj.ny * H}px`;
  e.style.width = `${obj.nw * W}px`;
  if (obj.type === 'text') {
    styleTextEl(obj, W);
  } else {
    e.style.height = `${obj.nh * H}px`;
  }
}

/* ---------------- מיקום חתימה בגרירה ---------------- */

// אחרי בחירת חתימה היא נצמדת לסמן, והמשתמש לוחץ במקום הרצוי על הדף
let placingSig = null;    // { src, ratio, nw, originId }
let sigGhost = null;
let sigDragOrigin = null; // נקודת תחילת הגרירה (אם התחיל מלחיצה על חתימה)
let sigArmed = false;     // האם שחרור העכבר ימקם את החתימה

function pageAtPoint(x, y) {
  const st = ctx.getState();
  if (!st?.pages) return null;
  for (let i = 0; i < st.pages.length; i++) {
    const rec = st.pages[i];
    const r = rec.el.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
      return { rec, pageNum: i + 1, rect: r };
    }
  }
  return null;
}

function ghostSize() {
  // גודל הרוח זהה לגודל שבו החתימה תוצב, לפי רוחב העמוד הנוכחי
  const st = ctx.getState();
  const rec = st?.pages?.[(st.currentPage || 1) - 1];
  const W = rec ? rec.el.getBoundingClientRect().width : 600;
  const w = Math.max(40, placingSig.nw * W);
  return { w, h: w / (placingSig.ratio || 1) };
}

// ev: אירוע הלחיצה שממנו התחילה הגרירה (אם יש) — אז השחרור ימקם את החתימה
function startSigPlacement(sig, ev) {
  ensureLayers();
  placingSig = sig;
  sigDragOrigin = ev ? { x: ev.clientX, y: ev.clientY } : null;
  sigArmed = !ev;   // בלי גרירה — עוברים ישר למצב "לחצו כדי למקם"

  sigGhost = document.createElement('div');
  sigGhost.className = 'sig-ghost';
  const img = document.createElement('img');
  img.src = sig.src;
  sigGhost.appendChild(img);
  document.body.appendChild(sigGhost);
  document.body.classList.add('placing-sig');
  const { w, h } = ghostSize();
  sigGhost.style.width = `${w}px`;
  sigGhost.style.height = `${h}px`;
  sigGhost.style.left = '-9999px';

  document.addEventListener('pointermove', onSigMove, true);
  document.addEventListener('pointerdown', onSigDown, true);
  document.addEventListener('pointerup', onSigUp, true);
  document.addEventListener('keydown', onSigKey, true);
  if (ev) onSigMove(ev);   // הרוח מופיעה מיד מתחת לסמן
  toast('גררו ושחררו על הדף (או לחצו במקום הרצוי) — Esc לביטול');
}

function onSigMove(e) {
  if (!sigGhost) return;
  const { w, h } = ghostSize();
  sigGhost.style.width = `${w}px`;
  sigGhost.style.height = `${h}px`;
  sigGhost.style.left = `${e.clientX - w / 2}px`;
  sigGhost.style.top = `${e.clientY - h / 2}px`;
  // תזוזה מספקת הופכת את הפעולה לגרירה — השחרור ימקם
  if (!sigArmed && sigDragOrigin
      && Math.hypot(e.clientX - sigDragOrigin.x, e.clientY - sigDragOrigin.y) > 6) {
    sigArmed = true;
  }
}

// בזמן מיקום, לחיצות לא מגיעות לשכבות שמתחת
function onSigDown(e) {
  if (!placingSig) return;
  e.preventDefault();
  e.stopPropagation();
}

function onSigUp(e) {
  if (!placingSig) return;
  if (!sigArmed) { sigArmed = true; return; }  // הייתה לחיצה בלבד — ממתינים ללחיצה הבאה
  dropSigAt(e);
}

function dropSigAt(e) {
  const hit = pageAtPoint(e.clientX, e.clientY);
  if (!hit) { endSigPlacement(); return; }   // שחרור מחוץ לדף מבטל
  e.preventDefault();
  e.stopPropagation();
  // המידות שנראו על המסך — כדי שהחתימה תונח בדיוק היכן שהוצגה
  const g = sigGhost.getBoundingClientRect();
  const nx = (e.clientX - hit.rect.left - g.width / 2) / hit.rect.width;
  const ny = (e.clientY - hit.rect.top - g.height / 2) / hit.rect.height;
  const sig = placingSig;
  endSigPlacement();
  selectTool('select');
  addImageObject(hit.rec, hit.pageNum, sig.src, sig.ratio, sig.nw, sig.originId,
    { nx: clamp01(nx), ny: clamp01(ny) });
  toast('החתימה נוספה ✓');
}

function onSigKey(e) {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endSigPlacement(); }
}

function endSigPlacement() {
  placingSig = null;
  sigDragOrigin = null;
  sigArmed = false;
  sigGhost?.remove();
  sigGhost = null;
  document.body.classList.remove('placing-sig');
  document.removeEventListener('pointermove', onSigMove, true);
  document.removeEventListener('pointerdown', onSigDown, true);
  document.removeEventListener('pointerup', onSigUp, true);
  document.removeEventListener('keydown', onSigKey, true);
  hideToast();
}

/* ---------------- אירועי שכבה: מיקום/ציור ---------------- */

function wireLayer(rec, pageNum) {
  const layer = rec.annotLayer;
  const canvas = rec.drawCanvas;

  // הוספת טקסט בלחיצה
  layer.addEventListener('pointerdown', (e) => {
    if (!enabled) return;
    if (tool === 'text' && e.target === layer) {
      const { W, H } = pageDims(rec);
      const r = layer.getBoundingClientRect();
      addText(rec, pageNum, (e.clientX - r.left) / W, (e.clientY - r.top) / H);
      e.preventDefault();
    } else if (tool === 'select' && e.target === layer) {
      deselect();
    }
  });

  // ציור עט/מרקר
  canvas.addEventListener('pointerdown', (e) => {
    if (!enabled || (tool !== 'pen' && tool !== 'marker')) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const { W, H } = pageDims(rec);
    const r = canvas.getBoundingClientRect();
    const isMarker = tool === 'marker';
    const stroke = {
      tool,
      color: isMarker ? markerColor : penColor,
      widthN: (isMarker ? MARKER_WIDTH : penWidth) / ctx.getState().scale,
      pts: [{ x: (e.clientX - r.left) / W, y: (e.clientY - r.top) / H }],
    };
    const move = (ev) => {
      stroke.pts.push({ x: (ev.clientX - r.left) / W, y: (ev.clientY - r.top) / H });
      redrawStrokes(rec, pageNum, stroke);
    };
    const up = () => {
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
      if (stroke.pts.length > 1) {
        pageData(pageNum).strokes.push(stroke);
        pushUndo();
      }
      redrawStrokes(rec, pageNum);
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
  });
}

function redrawStrokes(rec, pageNum, extra) {
  const canvas = rec.drawCanvas;
  const g = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const { W, H } = pageDims(rec);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const all = pageData(pageNum).strokes.concat(extra ? [extra] : []);
  for (const s of all) drawStroke(g, s, W, H, ctx.getState().scale);
}

function drawStroke(g, s, W, H, scale) {
  if (s.pts.length < 1) return;
  g.lineJoin = g.lineCap = 'round';
  g.strokeStyle = s.color;
  g.globalAlpha = s.tool === 'marker' ? 0.4 : 1;
  g.lineWidth = s.widthN * scale;
  g.beginPath();
  g.moveTo(s.pts[0].x * W, s.pts[0].y * H);
  for (let i = 1; i < s.pts.length; i++) g.lineTo(s.pts[i].x * W, s.pts[i].y * H);
  g.stroke();
  g.globalAlpha = 1;
}

/* ---------------- אובייקטים: טקסט / חתימה / תמונה ---------------- */

function addText(rec, pageNum, nx, ny) {
  const { W } = pageDims(rec);
  const obj = {
    id: nid(), type: 'text',
    nx, ny, nw: Math.min(0.4, 220 / W),
    text: '', color: textColor, fontPx: textFontPx, fontFamily: textFont,
  };
  pageData(pageNum).objects.push(obj);
  createObjectEl(rec, pageNum, obj);
  const dims = pageDims(rec);
  positionObjectEl(obj, dims.W, dims.H);
  selectTool('select');
  selectObject(obj);
  obj._el.querySelector('.annot-text').focus();
  pushUndo();
}

// pos: { nx, ny } למיקום מדויק; בהיעדרו — ממורכז אופקית
function addImageObject(rec, pageNum, src, ratio, sizeFrac, originId, pos) {
  const { W, H } = pageDims(rec);
  const nw = sizeFrac || 0.3;
  const wpx = nw * W;
  const hpx = wpx / ratio;
  const obj = {
    id: nid(), type: 'sign', originId: originId || null,
    nx: pos ? pos.nx : (1 - nw) / 2,
    ny: pos ? pos.ny : 0.4,
    nw, nh: hpx / H, ratio, src,
  };
  pageData(pageNum).objects.push(obj);
  createObjectEl(rec, pageNum, obj);
  positionObjectEl(obj, W, H);
  selectTool('select');
  selectObject(obj);
  pushUndo();
}

function createObjectEl(rec, pageNum, obj) {
  const wrap = document.createElement('div');
  wrap.className = 'annot-obj annot-' + (obj.type === 'text' ? 'text-wrap' : obj.type);
  wrap.dataset.id = obj.id;

  if (obj.type === 'text') {
    const t = document.createElement('div');
    t.className = 'annot-text';
    t.contentEditable = 'true';
    t.dir = 'auto';
    t.dataset.ph = 'טקסט';
    t.textContent = obj.text || '';
    t.addEventListener('input', () => { obj.text = t.textContent; });
    t.addEventListener('blur', () => {
      obj.text = t.textContent;
      // מדידת גובה מנורמל אחרי עריכה (לשמירה)
      const { H } = pageDims(rec);
      obj.nh = wrap.offsetHeight / H;
      if (!obj.text.trim()) deleteObject(obj);
      else pushUndo();
    });
    wrap.appendChild(t);
  } else {
    const img = document.createElement('img');
    img.className = 'annot-img';
    img.src = obj.src;
    img.draggable = false;
    wrap.appendChild(img);
  }

  const del = document.createElement('div');
  del.className = 'annot-del';
  del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  del.addEventListener('pointerdown', (e) => { e.stopPropagation(); e.preventDefault(); deleteObject(obj); });
  wrap.appendChild(del);

  const handle = document.createElement('div');
  handle.className = 'annot-handle';
  wrap.appendChild(handle);

  obj._el = wrap;
  obj._rec = rec;
  obj._page = pageNum;
  rec.annotLayer.appendChild(wrap);

  wireObject(obj);
  return wrap;
}

function styleTextEl(obj, W) {
  const st = ctx.getState();
  const scale = st.scale;
  const t = obj._el.querySelector('.annot-text');
  t.style.color = obj.color;
  t.style.fontFamily = obj.fontFamily;
  t.style.fontSize = `${obj.fontPx * scale}px`;
}

function wireObject(obj) {
  const wrap = obj._el;
  const handle = wrap.querySelector('.annot-handle');
  const textEl = obj.type === 'text' ? wrap.querySelector('.annot-text') : null;

  wrap.addEventListener('pointerdown', (e) => {
    if (!enabled || tool !== 'select') return;
    if (e.target === handle) return;               // שינוי גודל מטופל בנפרד
    // תיבת טקסט במצב עריכה פעיל — משאירים בחירת טקסט ומיקום סמן טבעיים
    if (textEl && document.activeElement === textEl) return;
    e.stopPropagation();
    const wasSelected = wrap.classList.contains('selected');
    selectObject(obj);
    if (textEl) e.preventDefault(); // מונע פוקוס מיידי — נחליט לפי גרירה מול קליק
    startDrag(obj, e, textEl && wasSelected ? (ev) => {
      // קליק (בלי גרירה) על טקסט שכבר נבחר → כניסה לעריכה במקום שנלחץ
      textEl.focus();
      placeCaretAtPoint(ev.clientX, ev.clientY);
    } : null);
  });

  handle.addEventListener('pointerdown', (e) => {
    if (!enabled || tool !== 'select') return;
    e.stopPropagation(); e.preventDefault();
    selectObject(obj);
    startResize(obj, e);
  });
}

// גרירה עם סף תנועה: פחות מ-4px נחשב קליק ומפעיל onClick (אם ניתן)
function startDrag(obj, e, onClick) {
  const rec = obj._rec;
  const { W, H } = pageDims(rec);
  const sx = e.clientX, sy = e.clientY;
  const ox = obj.nx, oy = obj.ny;
  const elp = obj._el;
  elp.setPointerCapture(e.pointerId);
  let moved = false;
  const move = (ev) => {
    if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
    moved = true;
    obj.nx = clamp01(ox + (ev.clientX - sx) / W);
    obj.ny = clamp01(oy + (ev.clientY - sy) / H);
    elp.style.left = `${obj.nx * W}px`;
    elp.style.top = `${obj.ny * H}px`;
  };
  const up = (ev) => {
    elp.removeEventListener('pointermove', move);
    elp.removeEventListener('pointerup', up);
    try { elp.releasePointerCapture(e.pointerId); } catch { /* בוטל */ }
    if (moved) pushUndo();
    else if (onClick) onClick(ev);
  };
  elp.addEventListener('pointermove', move);
  elp.addEventListener('pointerup', up);
}

function placeCaretAtPoint(x, y) {
  const range = document.caretRangeFromPoint?.(x, y);
  if (!range) return;
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function startResize(obj, e) {
  const rec = obj._rec;
  const { W, H } = pageDims(rec);
  const sx = e.clientX;
  const startW = obj.nw * W;
  obj._el.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const newW = Math.max(24, startW + (ev.clientX - sx));
    obj.nw = newW / W;
    if (obj.type === 'text') {
      obj._el.style.width = `${newW}px`;
    } else {
      const hpx = newW / obj.ratio;
      obj.nh = hpx / H;
      obj._el.style.width = `${newW}px`;
      obj._el.style.height = `${hpx}px`;
    }
  };
  const up = () => {
    obj._el.removeEventListener('pointermove', move);
    obj._el.removeEventListener('pointerup', up);
    if (obj.type === 'text') { const { H: hh } = pageDims(rec); obj.nh = obj._el.offsetHeight / hh; }
    // חתימה: זוכרים את הגודל להוספות הבאות
    if (obj.type === 'sign') {
      saveLastSigSize(obj.nw);
      if (obj.originId) updateSavedSigSize(obj.originId, obj.nw);
    }
    pushUndo();
  };
  obj._el.addEventListener('pointermove', move);
  obj._el.addEventListener('pointerup', up);
}

function selectObject(obj) {
  deselect();
  selected = obj;
  obj._el.classList.add('selected');
  el('et-delete').disabled = false;
  if (obj.type === 'text') {
    // סנכרון בקרות הפאנל לערכי התיבה הנבחרת, והצגתן
    textColor = obj.color; textFontPx = obj.fontPx; textFont = obj.fontFamily;
    renderOptions();
  }
}

function deselect() {
  const hadText = selected && selected.type === 'text';
  if (selected) selected._el?.classList.remove('selected');
  selected = null;
  el('et-delete').disabled = true;
  // כשמבטלים בחירת טקסט — מחזירים את הפאנל למצב הכלי הנוכחי
  if (hadText) renderOptions();
}

function deleteObject(obj) {
  const pd = pageData(obj._page);
  const i = pd.objects.indexOf(obj);
  if (i !== -1) pd.objects.splice(i, 1);
  obj._el?.remove();
  if (selected === obj) deselect();
  pushUndo();
}

const clamp01 = (v) => Math.max(0, Math.min(0.98, v));

/* ---------------- מעצב חתימות ---------------- */

let sigMode = 'draw';
let sigDrawn = false;
let sigDrawPicker = null, sigTypePicker = null;

/* ---- חתימות שמורות (נשמרות ב-localStorage בין מסמכים והפעלות) ---- */

const SAVED_SIG_KEY = 'savedSignatures';
const SIG_SIZE_KEY = 'lastSignatureSize';
let sigIdSeq = 0;

function loadSavedSigs() {
  try { return JSON.parse(localStorage.getItem(SAVED_SIG_KEY)) || []; }
  catch { return []; }
}
function persistSavedSigs(list) {
  try { localStorage.setItem(SAVED_SIG_KEY, JSON.stringify(list)); }
  catch { toast('לא ניתן לשמור — נפח האחסון מלא'); }
}

// גודל אחרון שבו הוצבה חתימה (שבר מרוחב העמוד) — נזכר בין הוספות והפעלות
function loadLastSigSize() {
  const v = parseFloat(localStorage.getItem(SIG_SIZE_KEY));
  return v > 0 && v <= 1 ? v : 0.3;
}
function saveLastSigSize(nw) {
  try { localStorage.setItem(SIG_SIZE_KEY, String(nw)); } catch { /* אחסון מלא */ }
}
function updateSavedSigSize(id, nw) {
  const list = loadSavedSigs();
  const s = list.find((x) => x.id === id);
  if (s) { s.nw = nw; persistSavedSigs(list); }
}

async function saveSignature(sig) {
  const norm = await downscaleImage(sig.src, sig.ratio, 700);
  const list = loadSavedSigs();
  const id = 's' + Date.now().toString(36) + (++sigIdSeq);
  list.unshift({ id, src: norm.src, ratio: norm.ratio, nw: loadLastSigSize() });
  persistSavedSigs(list.slice(0, 24));
  renderSavedList();
  return id;
}

function deleteSavedSig(id) {
  persistSavedSigs(loadSavedSigs().filter((s) => s.id !== id));
  renderSavedList();
}

function renderSavedList() {
  const list = loadSavedSigs();
  const box = el('sig-saved-list');
  el('sig-saved-empty').classList.toggle('hidden', list.length > 0);
  box.innerHTML = '';
  if (list.length) {
    const hint = document.createElement('div');
    hint.className = 'sig-saved-hint';
    hint.textContent = 'לחצו על חתימה כדי להוסיף אותה למסמך';
    box.appendChild(hint);
  }
  for (const s of list) {
    const item = document.createElement('div');
    item.className = 'sig-saved-item';
    item.title = 'הוספה למסמך';
    const img = document.createElement('img');
    img.src = s.src;
    item.appendChild(img);
    const del = document.createElement('button');
    del.className = 'sig-saved-del';
    del.innerHTML = '&times;';
    del.title = 'מחיקת החתימה השמורה';
    del.addEventListener('pointerdown', (e) => e.stopPropagation());
    del.addEventListener('click', (e) => { e.stopPropagation(); deleteSavedSig(s.id); });
    item.appendChild(del);
    // מתחילים כבר בלחיצה — כך אפשר לגרור ולשחרר על הדף בתנועה אחת,
    // והחלון נעלם מיד כדי לראות את כל העמוד
    item.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      placeSavedSignature(s, e);
    });
    box.appendChild(item);
  }
}

function placeSavedSignature(s, ev) {
  closeSignatureDesigner();   // החלון נעלם מיד כדי לראות את כל הדף
  startSigPlacement({ src: s.src, ratio: s.ratio, nw: s.nw || loadLastSigSize(), originId: s.id }, ev);
}

// הקטנת תמונה לאחסון חסכוני (עד maxW פיקסלים רוחב), שמירה על שקיפות
function downscaleImage(src, ratio, maxW) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      let w = img.naturalWidth, h = img.naturalHeight;
      const r = ratio || (w / h) || 1;
      if (w > maxW) { w = maxW; h = Math.round(maxW / r); }
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      resolve({ src: canvas.toDataURL('image/png'), ratio: r });
    };
    img.onerror = () => resolve({ src, ratio: ratio || 1 });
    img.src = src;
  });
}

function wireSignature() {
  // בניית רשימת גופנים לחתימה מוקלדת
  const list = el('sig-font-list');
  for (const f of SIG_FONTS) {
    const opt = document.createElement('div');
    opt.className = 'sig-font-opt';
    opt.style.fontFamily = f;
    opt.dataset.font = f;
    opt.addEventListener('click', () => {
      for (const o of list.children) o.classList.remove('active');
      opt.classList.add('active');
    });
    list.appendChild(opt);
  }
  list.firstChild?.classList.add('active');

  // בוררי צבע מותאמים לחתימה
  sigDrawPicker = createColorPicker({ value: '#0b3d91', title: 'צבע החתימה' });
  el('sig-draw-color').appendChild(sigDrawPicker.el);
  sigTypePicker = createColorPicker({ value: '#0b3d91', title: 'צבע החתימה' });
  el('sig-type-color').appendChild(sigTypePicker.el);

  for (const tab of document.querySelectorAll('.sig-tab')) {
    tab.addEventListener('click', () => setSigMode(tab.dataset.mode));
  }
  el('sig-type-input').addEventListener('input', updateSigFontPreviews);
  el('sig-clear').addEventListener('click', clearSigCanvas);
  el('sig-choose-image').addEventListener('click', chooseSigImage);
  el('sig-place').addEventListener('click', placeSignature);
  el('sig-save-btn').addEventListener('click', saveCurrentSignature);
  el('sig-cancel').addEventListener('click', closeSignatureDesigner);

  initSigCanvas();
}

function openSignatureDesigner() {
  el('signature-overlay').classList.remove('hidden');
  clearSigCanvas();
  el('sig-type-input').value = '';
  updateSigFontPreviews();
  el('sig-image-preview').innerHTML = '';
  sigImageData = null;
  renderSavedList();
  // אם יש חתימות שמורות — נפתחים ישר בלשונית "שמורות" לגישה מהירה
  setSigMode(loadSavedSigs().length ? 'saved' : 'draw');
}

function closeSignatureDesigner() {
  closeColorPickers();
  el('signature-overlay').classList.add('hidden');
  if (tool === 'signature') selectTool('select');
}

function setSigMode(mode) {
  sigMode = mode;
  for (const tab of document.querySelectorAll('.sig-tab')) tab.classList.toggle('active', tab.dataset.mode === mode);
  for (const pane of document.querySelectorAll('.sig-pane')) pane.classList.toggle('hidden', pane.dataset.pane !== mode);
  // בלשונית "שמורות" מוסיפים בלחיצה על תמונה — אין צורך ב"שמור"/"הוסף למסמך"
  const inSaved = mode === 'saved';
  el('sig-save-row').classList.toggle('hidden', inSaved);
  el('sig-place').classList.toggle('hidden', inSaved);
}

let sigCtx = null;
function initSigCanvas() {
  const canvas = el('sig-canvas');
  const g = canvas.getContext('2d');
  sigCtx = g;
  let drawing = false, last = null;
  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (canvas.width / r.width), y: (e.clientY - r.top) * (canvas.height / r.height) };
  };
  canvas.addEventListener('pointerdown', (e) => {
    drawing = true; last = pos(e); sigDrawn = true;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const p = pos(e);
    g.strokeStyle = sigDrawPicker.value;
    g.lineWidth = parseInt(el('sig-draw-width').value, 10) * (canvas.width / canvas.getBoundingClientRect().width);
    g.lineJoin = g.lineCap = 'round';
    g.beginPath(); g.moveTo(last.x, last.y); g.lineTo(p.x, p.y); g.stroke();
    last = p;
  });
  canvas.addEventListener('pointerup', () => { drawing = false; });
}

function clearSigCanvas() {
  const canvas = el('sig-canvas');
  sigCtx.clearRect(0, 0, canvas.width, canvas.height);
  sigDrawn = false;
}

function updateSigFontPreviews() {
  const name = el('sig-type-input').value || '';
  for (const o of el('sig-font-list').children) o.textContent = name;
}

let sigImageData = null;
async function chooseSigImage() {
  const dataUrl = await window.api.chooseImage();
  if (!dataUrl) return;
  sigImageData = dataUrl;
  const prev = el('sig-image-preview');
  prev.innerHTML = '';
  const img = document.createElement('img');
  img.src = dataUrl;
  prev.appendChild(img);
}

// יוצר תמונת חתימה (dataURL + יחס) לפי המצב הנבחר
async function buildSignatureImage() {
  if (sigMode === 'draw') {
    if (!sigDrawn) return null;
    return trimCanvas(el('sig-canvas'));
  }
  if (sigMode === 'type') {
    const name = el('sig-type-input').value.trim();
    if (!name) return null;
    const font = el('sig-font-list').querySelector('.active')?.dataset.font || SIG_FONTS[0];
    return renderTypedSignature(name, font, sigTypePicker.value);
  }
  if (sigMode === 'image') {
    if (!sigImageData) return null;
    const ratio = await imageRatio(sigImageData);
    return { src: sigImageData, ratio };
  }
  return null;
}

async function placeSignature() {
  const sig = await buildSignatureImage();
  if (!sig) { toast('אין חתימה להוספה'); return; }
  closeSignatureDesigner();
  startSigPlacement({ src: sig.src, ratio: sig.ratio, nw: loadLastSigSize() });
}

// שמירת החתימה הנוכחית לספרייה בלי להוסיף למסמך
async function saveCurrentSignature() {
  const sig = await buildSignatureImage();
  if (!sig) { toast('אין חתימה לשמירה'); return; }
  await saveSignature(sig);
  toast('החתימה נשמרה לשימוש חוזר ✓');
  setSigMode('saved');
}

// חיתוך שוליים שקופים מקנבס הציור → dataURL + יחס
function trimCanvas(canvas) {
  const g = canvas.getContext('2d');
  const { width: w, height: h } = canvas;
  const px = g.getImageData(0, 0, w, h).data;
  let minX = w, minY = h, maxX = 0, maxY = 0, found = false;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (px[(y * w + x) * 4 + 3] > 10) {
        found = true;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  if (!found) return null;
  const pad = 8;
  minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
  maxX = Math.min(w - 1, maxX + pad); maxY = Math.min(h - 1, maxY + pad);
  const cw = maxX - minX + 1, ch = maxY - minY + 1;
  const out = document.createElement('canvas');
  out.width = cw; out.height = ch;
  out.getContext('2d').drawImage(canvas, minX, minY, cw, ch, 0, 0, cw, ch);
  return { src: out.toDataURL('image/png'), ratio: cw / ch };
}

function renderTypedSignature(text, font, color) {
  const Q = 3;
  const fontPx = 64 * Q;
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = `${fontPx}px "${font}"`;
  const w = Math.ceil(measure.measureText(text).width) + 40 * Q;
  const h = Math.ceil(fontPx * 1.6);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d');
  g.font = `${fontPx}px "${font}"`;
  g.fillStyle = color;
  g.textBaseline = 'middle';
  g.textAlign = 'center';
  g.direction = /[֐-׿]/.test(text) ? 'rtl' : 'ltr';
  g.fillText(text, w / 2, h / 2);
  return { src: canvas.toDataURL('image/png'), ratio: w / h };
}

function imageRatio(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth / img.naturalHeight || 1);
    img.onerror = () => resolve(1);
    img.src = src;
  });
}

/* ---------------- בטל / בצע שוב ---------------- */

function snapshot() {
  const d = data();
  const pages = {};
  for (const [pn, pd] of Object.entries(d.pages)) {
    pages[pn] = {
      objects: pd.objects.map((o) => ({ id: o.id, type: o.type, originId: o.originId, nx: o.nx, ny: o.ny, nw: o.nw, nh: o.nh, ratio: o.ratio, src: o.src, text: o.text, color: o.color, fontPx: o.fontPx, fontFamily: o.fontFamily })),
      strokes: pd.strokes.map((s) => ({ tool: s.tool, color: s.color, widthN: s.widthN, pts: s.pts.slice() })),
    };
  }
  return JSON.stringify(pages);
}

let restoring = false;
function pushUndo() {
  if (restoring) return;
  const d = data();
  d.undo.push(snapshot());
  if (d.undo.length > 60) d.undo.shift();
  d.redo.length = 0;
  updateUndoButtons();
}

function undo() {
  const d = data();
  if (d.undo.length < 2) {
    if (d.undo.length === 1) { d.redo.push(d.undo.pop()); applyState('{}'); }
    updateUndoButtons();
    return;
  }
  d.redo.push(d.undo.pop());
  applyState(d.undo[d.undo.length - 1]);
  updateUndoButtons();
}

function redo() {
  const d = data();
  if (!d.redo.length) return;
  const s = d.redo.pop();
  d.undo.push(s);
  applyState(s);
  updateUndoButtons();
}

// שחזור מצב מ-snapshot: מוחק DOM קיים ובונה מחדש
function applyState(json) {
  restoring = true;
  const st = ctx.getState();
  const d = data();
  // ניקוי DOM נוכחי
  for (const pd of Object.values(d.pages)) {
    for (const o of pd.objects) o._el?.remove();
  }
  const pages = JSON.parse(json || '{}');
  d.pages = {};
  for (const [pn, pdata] of Object.entries(pages)) {
    d.pages[pn] = { objects: pdata.objects.map((o) => ({ ...o })), strokes: pdata.strokes.map((s) => ({ ...s, pts: s.pts.slice() })) };
  }
  deselect();
  relayout();
  restoring = false;
}

function updateUndoButtons() {
  const d = data();
  const noUndo = !d || d.undo.length < 1;
  const noRedo = !d || d.redo.length < 1;
  el('et-undo').disabled = noUndo;
  el('et-redo').disabled = noRedo;
  // אותם כפתורים גם בשורת הכותרת
  el('btn-undo').disabled = noUndo;
  el('btn-redo').disabled = noRedo;
  window.updateTitlebarTitle?.();
}

/* ---------------- שמירה + צריבה עם pdf-lib ---------------- */

async function save(asNew) {
  const st = ctx.getState();
  if (!st || !st.doc) return;
  toast('שומר…', true);
  let bytes;
  try {
    bytes = await bake(st);
  } catch (err) {
    console.error(err);
    toast('שגיאה בצריבת העריכות: ' + (err.message || err));
    return;
  }

  const useSaveAs = asNew || !st.path;
  let res;
  if (useSaveAs) {
    res = await window.api.savePdfAs({ data: bytes, defaultName: suggestName(st.name) });
  } else {
    res = await window.api.savePdf({ path: st.path, data: bytes });
  }

  if (res?.ok) {
    if (res.path) { st.path = res.path; if (res.name) st.name = res.name; }
    toast('הקובץ נשמר בהצלחה ✓');
  } else if (res?.canceled) {
    hideToast();
  } else {
    toast('השמירה נכשלה: ' + (res?.error || 'שגיאה'));
  }
}

function suggestName(name) {
  const base = (name || 'document').replace(/\.pdf$/i, '');
  return `${base} (ערוך).pdf`;
}

async function bake(st) {
  const { PDFDocument } = await import('./node_modules/pdf-lib/dist/pdf-lib.esm.min.js');
  const src = st.bytes;
  if (!src) throw new Error('חסרים נתוני המקור');
  const doc = await PDFDocument.load(src, { ignoreEncryption: true });
  const pages = doc.getPages();
  const d = st.editData;
  if (!d) return await doc.save();

  const Q = 2;
  for (const [pnStr, pd] of Object.entries(d.pages)) {
    if (!pd.objects.length && !pd.strokes.length) continue;
    const pn = parseInt(pnStr, 10);
    const page = pages[pn - 1];
    if (!page) continue;
    const { width, height } = page.getSize();
    const W = width * Q, H = height * Q;

    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(W);
    canvas.height = Math.floor(H);
    const g = canvas.getContext('2d');

    // ציורים
    for (const s of pd.strokes) drawStroke(g, s, W, H, Q);

    // אובייקטים
    for (const obj of pd.objects) {
      if (obj.type === 'text') {
        drawTextToCanvas(g, obj, W, H, Q);
      } else {
        await drawImageToCanvas(g, obj, W, H);
      }
    }

    const pngBytes = dataUrlToBytes(canvas.toDataURL('image/png'));
    const emb = await doc.embedPng(pngBytes);
    page.drawImage(emb, { x: 0, y: 0, width, height });
  }

  return await doc.save();
}

function drawTextToCanvas(g, obj, W, H, Q) {
  const x = obj.nx * W, y = obj.ny * H;
  const boxW = obj.nw * W;
  const fontPx = obj.fontPx * Q;
  const lineH = fontPx * 1.25;
  const pad = 4 * Q;
  g.font = `${fontPx}px "${obj.fontFamily}"`;
  g.fillStyle = obj.color;
  g.textBaseline = 'top';
  const rtl = /[֐-׿]/.test(obj.text);
  g.direction = rtl ? 'rtl' : 'ltr';
  g.textAlign = rtl ? 'right' : 'left';
  const anchorX = rtl ? x + boxW - pad : x + pad;

  let ty = y + pad;
  for (const para of obj.text.split('\n')) {
    for (const line of wrapText(g, para, boxW - pad * 2)) {
      g.fillText(line, anchorX, ty);
      ty += lineH;
    }
  }
}

function wrapText(g, text, maxW) {
  if (!text) return [''];
  const words = text.split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? cur + ' ' + w : w;
    if (g.measureText(test).width > maxW && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = test;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawImageToCanvas(g, obj, W, H) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      g.drawImage(img, obj.nx * W, obj.ny * H, obj.nw * W, obj.nh * H);
      resolve();
    };
    img.onerror = () => resolve();
    img.src = obj.src;
  });
}

function dataUrlToBytes(dataUrl) {
  const b64 = dataUrl.split(',')[1];
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/* ---------------- מקלדת + טוסט ---------------- */

function onKeydown(e) {
  if (!enabled) return;
  const editingText = document.activeElement?.classList?.contains('annot-text');
  if (e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); save(false); return; }
  if (e.ctrlKey && e.key.toLowerCase() === 'z') { e.preventDefault(); e.stopPropagation(); undo(); return; }
  if (e.ctrlKey && e.key.toLowerCase() === 'y') { e.preventDefault(); e.stopPropagation(); redo(); return; }

  // בזמן עריכת תיבת טקסט — לא נותנים למקשי הניווט/קיצורים של הקורא לתפוס
  if (editingText) {
    if (e.key === 'Escape') { document.activeElement.blur(); deselect(); }
    e.stopPropagation();
    return;
  }

  if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
    e.preventDefault(); e.stopPropagation(); deleteObject(selected); return;
  }
  if (e.key === 'Escape') { deselect(); }
}

let toastTimer = null;
function buildToast() {
  if (el('edit-toast')) return;
  const t = document.createElement('div');
  t.id = 'edit-toast';
  document.body.appendChild(t);
}
function toast(msg, sticky) {
  const t = el('edit-toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  if (!sticky) toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}
function hideToast() {
  clearTimeout(toastTimer);
  el('edit-toast')?.classList.remove('show');
}
