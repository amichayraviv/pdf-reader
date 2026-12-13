import * as pdfjsLib from './node_modules/pdfjs-dist/build/pdf.min.mjs';
import { initEditor } from './edit.js';

let editorApi = null;

const PDFJS_BASE = new URL('./node_modules/pdfjs-dist/', location.href);
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('build/pdf.worker.min.mjs', PDFJS_BASE).href;

const RENDER_MARGIN = 900;   // px מעל/מתחת לחלון שבהם מרנדרים מראש
const CLEANUP_MARGIN = 3000; // px שמעבר להם משחררים עמודים מהזיכרון
const MAX_RECENT = 8;
const RTL_CHARS = /[֐-׿؀-ۿ]/;   // זיהוי כתב מימין לשמאל (עברית/ערבית)

const el = (id) => document.getElementById(id);
const viewer = el('viewer');
const sidebar = el('sidebar');
const welcome = el('welcome');
const pageInput = el('page-input');
const searchInput = el('search-input');
const zoomDdBtn = el('zoom-dd-btn');
const zoomDdMenu = el('zoom-dd-menu');

// מעבר חד-פעמי: ברירת המחדל לפתיחת קובץ נוסף שונתה לחלון נפרד.
// מריצים פעם אחת בלבד — שינוי ידני בהגדרות אחרי כן נשמר כרגיל.
if (!localStorage.getItem('openModeDefaultV2')) {
  localStorage.setItem('openFileMode', 'window');
  localStorage.setItem('openModeDefaultV2', '1');
}

/* ---------------- כרטיסיות ---------------- */

function newTabState() {
  return {
    doc: null,
    name: '',
    path: null,
    numPages: 0,
    scale: 1,
    zoomMode: 'custom',    // ברירת מחדל: 100% | 'fit-width' | 'custom'
    zoomPct: 1,            // אחוז ביחס לבסיס (1 = עמוד מלא בתצוגה)
    baseScale: 1,          // קנה המידה שבו העמוד כולו נכנס לתצוגה
    lastAnchor: null,      // עוגן גלילה אחרון תקף (לשחזור אחרי מזעור/שינוי גודל)
    pages: [],             // 1-based-1: { el, natural:{w,h}|null, rendered, renderPromise, renderTask, textDiv, canvas, hlLayer }
    thumbs: [],
    currentPage: 1,
    pageTexts: [],         // מטמון מחרוזות טקסט לכל עמוד (לחיפוש)
    search: { query: '', qlen: 0, matches: [], current: -1, input: '' },
    defaultNatural: null,
    pagesEl: null,         // מיכל העמודים של הכרטיסייה בתוך ה-viewer
    scrollTop: 0,
    loadSeq: 0,            // מזהה טעינה — מבטל טעינה ישנה שהסתיימה באיחור
  };
}

const tabs = [];
let tabSeq = 0;
let activeTab = null;
let state = null;   // ה-state של הכרטיסייה הפעילה
let openEpoch = 0;  // גדל בכל פתיחה/החלפת כרטיסייה — מבטל עבודה אסינכרונית ששייכת לעבר

function createTab() {
  const tab = { id: ++tabSeq, state: newTabState() };
  tabs.push(tab);
  return tab;
}

function activateTab(tab) {
  if (tab === activeTab) return;
  openEpoch++;
  searchToken++;

  if (activeTab) {
    const old = activeTab.state;
    old.scrollTop = viewer.scrollTop;
    old.search.input = searchInput.value;
    // שחרור זיכרון — העמודים ירונדרו מחדש בחזרה לכרטיסייה
    for (const rec of old.pages) cleanupPage(rec);
    old.pagesEl?.classList.add('hidden');
  }

  activeTab = tab;
  state = tab.state;

  state.pagesEl?.classList.remove('hidden');
  welcome.classList.toggle('hidden', !!state.doc);
  updateTitlebarTitle();

  searchInput.value = state.search.input || '';
  el('search-count').textContent = state.search.query
    ? (state.search.matches.length ? `${state.search.current + 1} / ${state.search.matches.length}` : 'אין תוצאות')
    : '';
  updateSearchButtons();
  updateToolbar();
  updateZoomSelect();
  buildThumbs();
  updateTabbar();
  viewer.scrollTop = state.scrollTop;
  scheduleRenderPass();
  editorApi?.onTabChanged();
}

function closeTab(tab) {
  const idx = tabs.indexOf(tab);
  if (idx === -1) return;
  tabs.splice(idx, 1);
  try { tab.state.doc?.destroy(); } catch { /* המסמך כבר לא רלוונטי */ }
  tab.state.pagesEl?.remove();
  if (tab === activeTab) {
    activeTab = null;
    state = null;
    activateTab(tabs[Math.min(idx, tabs.length - 1)] || createTab());
  } else {
    updateTabbar();
  }
}

const TAB_GAP = 4;   // תואם ל-gap ב-#tabbar
let suppressTabClick = false;

function updateTabbar() {
  const bar = el('tabbar');
  const visible = tabs.length >= 2;
  bar.classList.toggle('hidden', !visible);
  bar.innerHTML = '';
  if (!visible) return;
  for (const tab of tabs) {
    const t = document.createElement('div');
    t.className = 'tab' + (tab === activeTab ? ' active' : '');
    tab._el = t;
    const nameSpan = document.createElement('span');
    nameSpan.className = 'tab-name';
    nameSpan.textContent = tab.state.name || 'כרטיסייה חדשה';
    nameSpan.title = tab.state.name || '';
    const close = document.createElement('button');
    close.className = 'tab-close';
    close.title = 'סגירת כרטיסייה (Ctrl+W)';
    close.innerHTML = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    close.addEventListener('click', (e) => { e.stopPropagation(); closeTab(tab); });
    t.append(nameSpan, close);
    t.addEventListener('click', () => {
      if (suppressTabClick) { suppressTabClick = false; return; }
      activateTab(tab);
    });
    // גרירה עם העכבר (ולא HTML5) — כך אפשר גם לסדר מחדש וגם "לתלוש" כלפי מטה
    t.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest('.tab-close')) return;
      startTabDrag(tab, t, e);
    });
    bar.appendChild(t);
  }
}

// גרירת כרטיסייה: לצדדים = שינוי סדר, כלפי מטה = פתיחה בחלון נפרד
function startTabDrag(tab, el0, downEvent) {
  if (tabs.length < 2) return;
  const bar = el('tabbar');
  const rects = tabs.map((t) => t._el.getBoundingClientRect());
  const originalLeft = new Map(tabs.map((t, i) => [t, rects[i].left]));
  const rtl = rects.length > 1 ? rects[0].left > rects[1].left : true;
  const startX = downEvent.clientX;
  const startY = downEvent.clientY;
  const tearThreshold = bar.getBoundingClientRect().bottom + 40;
  let order = tabs.slice();
  let dragging = false;
  let tearOff = false;

  tabs.forEach((t, i) => { t._w = rects[i].width; });

  // מיקום ה-left של המשבצת ה-p (רוחב כל כרטיסייה שונה)
  const slotLeft = (list, p) => {
    if (rtl) {
      let right = rects[0].right;
      for (let i = 0; i < p; i++) right -= list[i]._w + TAB_GAP;
      return right - list[p]._w;
    }
    let left = rects[0].left;
    for (let i = 0; i < p; i++) left += list[i]._w + TAB_GAP;
    return left;
  };

  const layout = () => {
    order.forEach((t, p) => {
      if (t === tab) return;
      t._el.style.transform = `translateX(${slotLeft(order, p) - originalLeft.get(t)}px)`;
    });
  };

  const onMove = (ev) => {
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!dragging) {
      if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;  // קליק רגיל אינו גרירה
      dragging = true;
      el0.classList.add('dragging');
      document.body.classList.add('dragging-tab');
    }

    const inTearZone = ev.clientY > tearThreshold;
    if (inTearZone !== tearOff) {
      tearOff = inTearZone;
      el0.classList.toggle('tear-off', tearOff);
      showTearHint(tearOff);
      if (!tearOff) clearTabFloat(el0);
    }
    if (tearOff) {
      // הכרטיסייה מרחפת מתחת לסמן (שורת הכרטיסיות חותכת אנכית → position: fixed)
      el0.style.transform = 'none';
      el0.style.position = 'fixed';
      el0.style.width = `${tab._w}px`;
      el0.style.left = `${ev.clientX - tab._w / 2}px`;
      el0.style.top = `${ev.clientY - 14}px`;
      el0.style.zIndex = '200';
      order = tabs.slice();
      layout();
      return;
    }

    el0.style.transform = `translateX(${dx}px)`;   // אופקי בלבד

    const center = originalLeft.get(tab) + dx + tab._w / 2;
    let best = 0, bestDist = Infinity;
    for (let p = 0; p < order.length; p++) {
      const c = rects[p].left + rects[p].width / 2;
      const d = Math.abs(center - c);
      if (d < bestDist) { bestDist = d; best = p; }
    }
    if (order[best] !== tab) {
      order = order.filter((t) => t !== tab);
      order.splice(best, 0, tab);
      layout();
    }
  };

  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.classList.remove('dragging-tab');
    for (const t of tabs) { t._el.style.transform = ''; delete t._w; }
    clearTabFloat(el0);
    el0.classList.remove('dragging', 'tear-off');
    showTearHint(false);
    if (dragging) suppressTabClick = true;
    if (tearOff) { tearOffTab(tab); return; }
    if (dragging) {
      tabs.length = 0;
      tabs.push(...order);
      updateTabbar();
    }
  };

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

function clearTabFloat(e) {
  e.style.position = ''; e.style.left = ''; e.style.top = '';
  e.style.width = ''; e.style.zIndex = '';
}

// רמז ויזואלי בזמן תלישת כרטיסייה כלפי מטה
function showTearHint(show) {
  let hint = el('tear-hint');
  if (show) {
    if (!hint) {
      hint = document.createElement('div');
      hint.id = 'tear-hint';
      hint.textContent = 'שחרר לפתיחה בחלון נפרד';
      document.body.appendChild(hint);
    }
    hint.classList.add('show');
  } else if (hint) {
    hint.classList.remove('show');
  }
}

// תלישת כרטיסייה לחלון נפרד
function tearOffTab(tab) {
  const st = tab.state;
  if (!st.doc || !st.bytes) { updateTabbar(); return; }   // כרטיסייה ריקה — אין מה לתלוש
  window.api.openInNewWindow({ name: st.name, path: st.path, data: st.bytes });
  closeTab(tab);
}

/* ---------------- פתיחת מסמך ---------------- */

async function openPdf(payload, forceMode) {
  if (!payload) return;
  const { name, path, data } = payload;
  // עותק של בייטי המקור לצריבת עריכות (pdf.js עלול לנתק את המקור)
  const rawForEdit = data?.slice ? data.slice(0) : null;

  // כשכבר פתוח מסמך — פתיחה בכרטיסייה חדשה או בחלון חדש, לפי ההגדרה
  if (state?.doc) {
    const mode = forceMode || localStorage.getItem('openFileMode') || 'window';
    if (mode === 'window') {
      window.api.openInNewWindow(payload);
      return;
    }
    activateTab(createTab());
  }

  const st = state;
  const loadToken = ++st.loadSeq;
  openEpoch++; // מבטל רינדורים של המסמך הקודם בכרטיסייה

  let doc;
  try {
    doc = await loadWithPassword(data);
  } catch (err) {
    if (err && err.name === 'PasswordCancelled') return;
    alert(`לא ניתן לפתוח את הקובץ "${name}":\n${err.message || err}`);
    return;
  }
  if (!doc) return;
  if (loadToken !== st.loadSeq) { try { doc.destroy(); } catch { /* בוטל */ } return; }

  if (st.doc) {
    try { st.doc.destroy(); } catch { /* המסמך הקודם כבר לא רלוונטי */ }
  }

  st.doc = doc;
  st.name = name;
  st.path = path || null;
  st.numPages = doc.numPages;
  st.currentPage = 1;
  st.pageTexts = new Array(doc.numPages);
  st.search = { query: '', qlen: 0, matches: [], current: -1, input: '' };
  st.bytes = rawForEdit;   // מקור לצריבה בעת שמירה
  st.editData = null;      // עריכות שייכות למסמך — איפוס במסמך חדש

  if (path) addRecent(name, path);

  await buildPages(st);
  editorApi?.onPagesBuilt();

  if (st === state) {
    searchInput.value = '';
    el('search-count').textContent = '';
    updateSearchButtons();
    welcome.classList.add('hidden');
    st.pagesEl.classList.remove('hidden');
    updateTitlebarTitle();
    buildThumbs();
    updateToolbar();
    viewer.focus();
  }
  updateTabbar();
  console.info(`PDF loaded: "${name}", ${doc.numPages} pages`);
}

function loadWithPassword(data) {
  return new Promise((resolve, reject) => {
    const task = pdfjsLib.getDocument({
      data,
      cMapUrl: new URL('cmaps/', PDFJS_BASE).href,
      cMapPacked: true,
      standardFontDataUrl: new URL('standard_fonts/', PDFJS_BASE).href,
      wasmUrl: new URL('wasm/', PDFJS_BASE).href,
      iccUrl: new URL('iccs/', PDFJS_BASE).href,
    });
    task.onPassword = async (updateCallback, reason) => {
      const wrong = reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD;
      const password = await askPassword(wrong ? 'סיסמה שגויה, נסה שוב' : '');
      if (password === null) {
        task.destroy();
        const err = new Error('cancelled');
        err.name = 'PasswordCancelled';
        reject(err);
        return;
      }
      updateCallback(password);
    };
    task.promise.then(resolve, reject);
  });
}

function askPassword(message) {
  return new Promise((resolve) => {
    const overlay = el('password-overlay');
    const input = el('password-input');
    el('password-msg').textContent = message;
    input.value = '';
    overlay.classList.remove('hidden');
    input.focus();

    const done = (value) => {
      overlay.classList.add('hidden');
      el('password-ok').onclick = el('password-cancel').onclick = input.onkeydown = null;
      resolve(value);
    };
    el('password-ok').onclick = () => done(input.value);
    el('password-cancel').onclick = () => done(null);
    input.onkeydown = (e) => {
      if (e.key === 'Enter') done(input.value);
      if (e.key === 'Escape') done(null);
    };
  });
}

/* ---------------- בניית עמודים ורינדור עצל ---------------- */

async function buildPages(st) {
  if (!st.pagesEl) {
    st.pagesEl = document.createElement('div');
    st.pagesEl.className = 'pages hidden';
    viewer.appendChild(st.pagesEl);
  }
  st.pagesEl.innerHTML = '';
  st.pages = [];

  // גודל עמוד ראשון משמש כברירת מחדל לכל השומרים־מקום (מהירות בקבצים ארוכים)
  const first = await st.doc.getPage(1);
  const vp1 = first.getViewport({ scale: 1 });
  st.defaultNatural = { w: vp1.width, h: vp1.height };

  st.baseScale = computeFitPageScale(st);
  st.scale = st.zoomMode === 'custom'
    ? clampScale(st.baseScale * (st.zoomPct || 1))
    : computeFitScale(st);
  if (st === state) updateZoomSelect();

  for (let i = 1; i <= st.numPages; i++) {
    const pageDiv = document.createElement('div');
    pageDiv.className = 'page';
    pageDiv.dataset.page = i;
    const num = document.createElement('div');
    num.className = 'loading-num';
    num.textContent = i;
    pageDiv.appendChild(num);
    st.pagesEl.appendChild(pageDiv);
    const rec = { el: pageDiv, natural: i === 1 ? { ...st.defaultNatural } : null, rendered: false, renderPromise: null, renderTask: null, textDiv: null, canvas: null, hlLayer: null, currentHl: null };
    st.pages.push(rec);
    applyPageSize(rec, st);
  }
  st.scrollTop = 0;
  if (st === state) {
    viewer.scrollTop = 0;
    scheduleRenderPass();
  }
}

function naturalSize(rec, st = state) {
  return rec.natural || st.defaultNatural;
}

function applyPageSize(rec, st = state) {
  const n = naturalSize(rec, st);
  rec.el.style.width = `${Math.round(n.w * st.scale)}px`;
  rec.el.style.height = `${Math.round(n.h * st.scale)}px`;
  rec.el.style.setProperty('--scale-factor', st.scale);
}

function computeFitScale(st = state) {
  const n = st.defaultNatural || { w: 612, h: 792 };
  return (viewer.clientWidth - 36) / n.w; // רוחב מלא
}

// בסיס הזום: 100% = העמוד כולו נכנס לתצוגה, עם מרווח שווה למעלה ולמטה
const PAGE_GAP = 14; // חייב להתאים ל-padding של .pages ול-margin של .page
function computeFitPageScale(st = state) {
  const n = st.defaultNatural || { w: 612, h: 792 };
  const byWidth = (viewer.clientWidth - 36) / n.w;
  const byHeight = (viewer.clientHeight - PAGE_GAP * 2) / n.h;
  return Math.max(0.05, Math.min(byWidth, byHeight));
}

// האחוז המוצג ביחס לבסיס (100% = עמוד מלא)
function currentZoomPct(st = state) {
  if (st.zoomMode === 'custom') return st.zoomPct || 1;
  return st.baseScale ? st.scale / st.baseScale : 1;
}

let renderPassQueued = false;
function scheduleRenderPass() {
  if (renderPassQueued) return;
  renderPassQueued = true;
  requestAnimationFrame(() => {
    renderPassQueued = false;
    renderPass();
  });
}

function renderPass() {
  if (!state.doc) return;
  const top = viewer.scrollTop;
  const bottom = top + viewer.clientHeight;
  // בזמן מזעור המידות מתאפסות והגלילה מתאפסת — לא מעדכנים את העוגן השמור
  const sizeValid = viewer.clientWidth > 0 && viewer.clientHeight > 0;

  let nearest = 1;
  let nearestDist = Infinity;
  let anchorIdx = -1;

  for (let i = 0; i < state.pages.length; i++) {
    const rec = state.pages[i];
    const pTop = rec.el.offsetTop;
    const pBottom = pTop + rec.el.offsetHeight;

    if (anchorIdx === -1 && pBottom > top) anchorIdx = i;

    const dist = Math.abs(pTop + rec.el.offsetHeight / 2 - (top + viewer.clientHeight / 2));
    if (dist < nearestDist) { nearestDist = dist; nearest = i + 1; }

    if (pBottom > top - RENDER_MARGIN && pTop < bottom + RENDER_MARGIN) {
      renderPage(i + 1);
    } else if (rec.rendered && (pBottom < top - CLEANUP_MARGIN || pTop > bottom + CLEANUP_MARGIN)) {
      cleanupPage(rec);
    }
  }

  // שמירת עוגן הגלילה האחרון התקף — משמש לשחזור מדויק אחרי מזעור/שינוי גודל
  if (sizeValid && anchorIdx !== -1) {
    const e0 = state.pages[anchorIdx].el;
    state.lastAnchor = top <= 0
      ? { idx: 0, rel: 0, atTop: true }
      : { idx: anchorIdx, rel: Math.max(0, (top - e0.offsetTop) / Math.max(1, e0.offsetHeight)) };
  }

  if (nearest !== state.currentPage) {
    state.currentPage = nearest;
    pageInput.value = nearest;
    updateThumbHighlight();
    updateNavButtons();
  }
}

// מחזיר promise שמסתיים כשהעמוד מרונדר, גם אם רינדור כבר רץ ברקע
function renderPage(pageNum) {
  const rec = state.pages[pageNum - 1];
  if (!rec || rec.rendered) return Promise.resolve();
  if (rec.renderPromise) return rec.renderPromise;
  rec.renderPromise = doRenderPage(pageNum, rec).finally(() => { rec.renderPromise = null; });
  return rec.renderPromise;
}

async function doRenderPage(pageNum, rec) {
  const st = state;
  const token = openEpoch;
  const scaleAtStart = st.scale;

  try {
    const page = await st.doc.getPage(pageNum);
    if (token !== openEpoch) return;

    const vp1 = page.getViewport({ scale: 1 });
    rec.natural = { w: vp1.width, h: vp1.height };
    applyPageSize(rec, st);

    const viewport = page.getViewport({ scale: st.scale });
    const dpr = Math.min(window.devicePixelRatio || 1, 3);

    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    const ctx = canvas.getContext('2d', { alpha: false });

    rec.renderTask = page.render({
      canvasContext: ctx,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
    });
    await rec.renderTask.promise;
    if (token !== openEpoch || scaleAtStart !== st.scale) return;

    const textDiv = document.createElement('div');
    textDiv.className = 'textLayer';
    const textLayer = new pdfjsLib.TextLayer({
      textContentSource: page.streamTextContent({ includeMarkedContent: false, disableNormalization: true }),
      container: textDiv,
      viewport,
    });
    await textLayer.render();
    if (token !== openEpoch || scaleAtStart !== st.scale) return;

    rec.el.querySelector('.loading-num')?.remove();
    rec.canvas?.remove();
    rec.textDiv?.remove();
    rec.hlLayer?.remove();
    const hlLayer = document.createElement('div');
    hlLayer.className = 'highlightLayer';
    textDiv.addEventListener('pointerdown', () => textDiv.classList.add('selecting'));

    rec.el.appendChild(canvas);
    rec.el.appendChild(hlLayer);
    rec.el.appendChild(textDiv);
    // סידור המקטעים בסדר קריאה (חייב להתבצע אחרי הצירוף לדף, כדי שיהיו מידות)
    reorderTextSpans(textDiv);
    // אלמנט העזר של pdf.js — בלעדיו הבחירה "קופצת" כשהסמן יוצא ממקטע טקסט
    const eoc = document.createElement('div');
    eoc.className = 'endOfContent';
    textDiv.appendChild(eoc);
    rec.canvas = canvas;
    rec.hlLayer = hlLayer;
    rec.textDiv = textDiv;
    rec.rendered = true;
    console.info(`page ${pageNum} rendered`);

    editorApi?.relayoutPage(pageNum);
    if (st.search.query) highlightPageMatches(pageNum);
  } catch (err) {
    if (!(err instanceof pdfjsLib.RenderingCancelledException)) {
      console.error(`שגיאה ברינדור עמוד ${pageNum}:`, err);
    }
  } finally {
    rec.renderTask = null;
  }
}


// pdf.js פולט את מקטעי הטקסט בסדר האחסון של הקובץ, שאינו סדר הקריאה —
// ולכן סימון עם העכבר יוצא מקוטע ו"מדלג" על מילים.
// המקטעים ממוקמים אבסולוטית, ולכן אפשר לסדר אותם מחדש ב-DOM בלי לשנות את המראה.
// סדר ה-DOM החדש הוא סדר הקריאה, וכך הסימון רציף וההעתקה נכונה.
function reorderTextSpans(textDiv) {
  const spans = [...textDiv.querySelectorAll(':scope > span')];
  if (spans.length < 2) return;
  const items = spans.map((elm, i) => {
    const r = elm.getBoundingClientRect();
    elm.dataset.i = i;   // הסדר המקורי — מיפוי החיפוש מסתמך עליו
    return { elm, top: r.top, left: r.left, right: r.right, h: r.height || 1, txt: elm.textContent };
  });

  items.sort((a, b) => a.top - b.top);
  const lines = [];
  for (const p of items) {
    const line = lines.find((L) => Math.abs(L.top - p.top) < Math.max(4, p.h * 0.6));
    if (line) line.items.push(p);
    else lines.push({ top: p.top, items: [p] });
  }

  const frag = document.createDocumentFragment();
  for (const L of lines) {
    const rtl = RTL_CHARS.test(L.items.map((i) => i.txt).join(''));
    L.items.sort((a, b) => (rtl ? b.right - a.right : a.left - b.left));
    for (const it of L.items) frag.appendChild(it.elm);
  }
  textDiv.appendChild(frag);
}

function cleanupPage(rec) {
  rec.renderTask?.cancel();
  rec.canvas?.remove();
  rec.textDiv?.remove();
  rec.hlLayer?.remove();
  rec.selLayer?.remove();
  rec.selLayer = null;
  rec.canvas = null;
  rec.textDiv = null;
  rec.hlLayer = null;
  rec.currentHl = null;
  rec.rendered = false;
  if (!rec.el.querySelector('.loading-num')) {
    const num = document.createElement('div');
    num.className = 'loading-num';
    num.textContent = rec.el.dataset.page;
    rec.el.appendChild(num);
  }
}

function rerenderAll() {
  for (const rec of state.pages) {
    rec.renderTask?.cancel();
    cleanupPage(rec);
    applyPageSize(rec);
  }
  editorApi?.relayout();
  scheduleRenderPass();
}

/* ---------------- זום ---------------- */

// עוגן גלילה מדויק: העמוד שבראש התצוגה + ההיסט היחסי בתוכו.
// עדיף על יחס גלילה גלובלי — נשמר במדויק גם בראש המסמך ובשינוי גודל חלון.
function captureScrollAnchor(st = state) {
  if (!st?.doc || !st.pages.length) return null;
  const top = viewer.scrollTop;
  if (top <= 0) return { idx: 0, rel: 0, atTop: true }; // ראש המסמך — משוחזר במדויק
  let idx = st.pages.length - 1;
  for (let i = 0; i < st.pages.length; i++) {
    const e = st.pages[i].el;
    if (e.offsetTop + e.offsetHeight > top) { idx = i; break; }
  }
  const el0 = st.pages[idx].el;
  const rel = (top - el0.offsetTop) / Math.max(1, el0.offsetHeight);
  return { idx, rel: Math.max(0, rel) };
}

function restoreScrollAnchor(a, st = state) {
  if (!a || !st?.pages?.length) return;
  if (a.atTop) { viewer.scrollTop = 0; return; }
  const rec = st.pages[Math.min(a.idx, st.pages.length - 1)];
  if (!rec) return;
  viewer.scrollTop = rec.el.offsetTop + a.rel * rec.el.offsetHeight;
}

// anchorOverride: עוגן שנשמר מראש (למשל אחרי מזעור, כשהגלילה כבר התאפסה)
function setZoom(mode, value, anchorOverride) {
  if (!state.doc) return;
  const anchor = anchorOverride || captureScrollAnchor();

  state.zoomMode = mode;
  state.baseScale = computeFitPageScale();
  if (mode === 'custom') {
    state.zoomPct = value;
    state.scale = clampScale(state.baseScale * value);
  } else {
    state.scale = computeFitScale();
  }
  updateZoomSelect();
  rerenderAll();

  restoreScrollAnchor(anchor);
  scheduleRenderPass();
}

// המינימום נמוך כדי שגם עמודים גדולים מאוד ייכנסו במלואם ב-100%
const clampScale = (s) => Math.min(6, Math.max(0.05, s));

function zoomStep(dir) {
  setZoom('custom', currentZoomPct() * (dir > 0 ? 1.15 : 1 / 1.15));
}

function updateZoomSelect() {
  const pct = currentZoomPct();
  el('zoom-dd-label').textContent =
    state.zoomMode === 'fit-width' ? 'רוחב מלא' : `${Math.round(pct * 100)}%`;
  for (const item of zoomDdMenu.children) {
    const v = item.dataset.value;
    const selected = state.zoomMode === 'fit-width'
      ? v === 'fit-width'
      : v !== 'fit-width' && Math.abs(parseFloat(v) - pct) < 0.001;
    item.classList.toggle('selected', selected);
  }
}

function toggleZoomMenu(open = zoomDdMenu.classList.contains('hidden')) {
  zoomDdMenu.classList.toggle('hidden', !open);
  el('zoom-dd').classList.toggle('open', open);
}

/* ---------------- ניווט ---------------- */

function goToPage(n) {
  n = Math.min(state.numPages, Math.max(1, n));
  const rec = state.pages[n - 1];
  if (!rec) return;
  viewer.scrollTop = rec.el.offsetTop - 14;
}

function updateNavButtons() {
  el('btn-prev').disabled = state.currentPage <= 1;
  el('btn-next').disabled = state.currentPage >= state.numPages;
}

function updateToolbar() {
  const on = !!state.doc;
  for (const id of ['btn-sidebar', 'btn-prev', 'btn-next', 'btn-zoom-out', 'btn-zoom-in',
    'btn-share', 'btn-print', 'btn-fit', 'btn-search-toggle', 'btn-save']) {
    el(id).disabled = !on;
  }
  if (!on) closeSearchBar();
  editorApi?.setDocEnabled(on);
  pageInput.disabled = !on;
  zoomDdBtn.disabled = !on;
  if (!on) toggleZoomMenu(false);
  searchInput.disabled = !on;
  el('page-count').textContent = state.numPages;
  pageInput.value = state.currentPage;
  // רוחב שדה העמוד תואם למספר הספרות — כך "1 / 12" נשאר סימטרי סביב הקו
  pageInput.style.width = `${Math.max(1, String(state.numPages).length)}ch`;
  updateNavButtons();
}

/* ---------------- תמונות ממוזערות ---------------- */

function buildThumbs() {
  sidebar.innerHTML = '';
  state.thumbs = [];
  const thumbW = 130;
  for (let i = 1; i <= state.numPages; i++) {
    const wrap = document.createElement('div');
    wrap.className = 'thumb';
    wrap.dataset.page = i;
    const n = naturalSize(state.pages[i - 1]);
    const ph = document.createElement('div');
    ph.className = 'thumb-placeholder';
    ph.style.width = `${thumbW}px`;
    ph.style.height = `${Math.round((n.h / n.w) * thumbW)}px`;
    const label = document.createElement('div');
    label.className = 'thumb-label';
    label.textContent = i;
    wrap.append(ph, label);
    wrap.addEventListener('click', () => goToPage(i));
    sidebar.appendChild(wrap);
    state.thumbs.push({ el: wrap, rendered: false, rendering: false });
  }
  updateThumbHighlight();
  renderVisibleThumbs();
}

async function renderVisibleThumbs() {
  if (sidebar.classList.contains('hidden') || !state?.doc) return;
  const st = state;
  const top = sidebar.scrollTop;
  const bottom = top + sidebar.clientHeight + 400;
  const token = openEpoch;

  for (let i = 0; i < st.thumbs.length; i++) {
    const t = st.thumbs[i];
    if (t.rendered || t.rendering) continue;
    const y = t.el.offsetTop;
    if (y + t.el.offsetHeight < top - 400 || y > bottom) continue;

    t.rendering = true;
    try {
      const page = await st.doc.getPage(i + 1);
      if (token !== openEpoch) return;
      const vp1 = page.getViewport({ scale: 1 });
      const scale = 130 / vp1.width;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      await page.render({
        canvasContext: canvas.getContext('2d', { alpha: false }),
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
      }).promise;
      if (token !== openEpoch) return;
      t.el.querySelector('.thumb-placeholder')?.replaceWith(canvas);
      t.rendered = true;
    } catch { /* עמוד בעייתי — נשאיר שומר מקום */ }
    t.rendering = false;
  }
}

function updateThumbHighlight() {
  for (const t of state.thumbs) t.el.classList.remove('current');
  const cur = state.thumbs[state.currentPage - 1];
  if (cur) {
    cur.el.classList.add('current');
    if (!sidebar.classList.contains('hidden')) {
      const y = cur.el.offsetTop;
      if (y < sidebar.scrollTop || y + cur.el.offsetHeight > sidebar.scrollTop + sidebar.clientHeight) {
        sidebar.scrollTop = y - sidebar.clientHeight / 2 + cur.el.offsetHeight / 2;
      }
    }
  }
}

/* ---------------- חיפוש ---------------- */

// טקסט מלא של עמוד — מקטעי הטקסט מחוברים לרצף אחד, כך שחיפוש
// מוצא גם מילים שמפוצלות בין מקטעים בתוך ה-PDF
async function getPageText(pageNum) {
  const st = state;
  if (st.pageTexts[pageNum - 1]) return st.pageTexts[pageNum - 1];
  const page = await st.doc.getPage(pageNum);
  // disableNormalization חייב להיות זהה לזה של שכבת הטקסט המצוירת —
  // אחרת האורכים שונים וההדגשות זזות
  const content = await page.getTextContent({ disableNormalization: true });
  const full = content.items.map((it) => it.str).join('');
  const entry = { raw: full, lower: full.toLowerCase() };
  st.pageTexts[pageNum - 1] = entry;
  return entry;
}

let searchToken = 0;

async function runSearch(query) {
  const st = state;
  const token = ++searchToken;
  const q = query.trim().toLowerCase();
  st.search.query = q;
  st.search.qlen = q.length;
  st.search.input = query;
  st.search.matches = [];
  st.search.current = -1;

  if (!q || !st.doc) {
    clearAllHighlights();
    el('search-count').textContent = '';
    updateSearchButtons();
    return;
  }

  // חלק מקבצי ה-PDF בעברית מאחסנים את הטקסט בסדר חזותי (הפוך) —
  // מחפשים גם את המחרוזת ההפוכה כדי לא לפספס
  const needles = [q];
  if (/[֐-׿]/.test(q)) {
    const reversed = [...q].reverse().join('');
    if (reversed !== q) needles.push(reversed);
  }

  el('search-count').textContent = '…';
  const matches = [];
  for (let p = 1; p <= st.numPages; p++) {
    const { lower } = await getPageText(p);
    if (token !== searchToken) return;
    const pageHits = [];
    for (const needle of needles) {
      let idx = 0;
      while ((idx = lower.indexOf(needle, idx)) !== -1) {
        pageHits.push(idx);
        idx += needle.length;
      }
    }
    pageHits.sort((a, b) => a - b);
    for (const start of pageHits) matches.push({ page: p, start });
  }
  if (token !== searchToken) return;

  st.search.matches = matches;
  refreshVisibleHighlights();

  if (matches.length > 0) {
    // קפיצה לתוצאה הראשונה מהעמוד הנוכחי ואילך
    let start = matches.findIndex((m) => m.page >= st.currentPage);
    if (start === -1) start = 0;
    goToMatch(start);
  } else {
    updateSearchCount();
  }
  updateSearchButtons();
}

async function goToMatch(index) {
  const st = state;
  const { matches } = st.search;
  if (matches.length === 0) return;
  st.search.current = ((index % matches.length) + matches.length) % matches.length;
  const pageNum = matches[st.search.current].page;

  await renderPage(pageNum);
  if (st !== state) return; // הכרטיסייה הוחלפה בזמן ההמתנה
  refreshVisibleHighlights();

  // גלילה מדויקת אל התוצאה עצמה, לא רק אל ראש העמוד
  const rec = st.pages[pageNum - 1];
  if (rec.currentHl) {
    rec.currentHl.scrollIntoView({ block: 'center', inline: 'nearest' });
  } else {
    goToPage(pageNum);
  }
  updateSearchCount();
  scheduleRenderPass();
}

function updateSearchCount() {
  const { matches, current } = state.search;
  el('search-count').textContent = matches.length === 0 ? 'אין תוצאות' : `${current + 1} / ${matches.length}`;
}

function updateSearchButtons() {
  const has = state.search.matches.length > 0;
  el('btn-search-prev').disabled = !has;
  el('btn-search-next').disabled = !has;
  el('search-nav').classList.toggle('hidden', !has);
}

function clearSearch() {
  searchToken++;
  state.search = { query: '', qlen: 0, matches: [], current: -1, input: '' };
  searchInput.value = '';
  el('search-count').textContent = '';
  updateSearchButtons();
  clearAllHighlights();
}

function clearAllHighlights() {
  for (const rec of state.pages) {
    if (rec.hlLayer) rec.hlLayer.innerHTML = '';
    rec.currentHl = null;
  }
}

function refreshVisibleHighlights() {
  for (let i = 1; i <= state.numPages; i++) {
    if (state.pages[i - 1].rendered) highlightPageMatches(i);
  }
}

// ההדגשה מצוירת כשכבת מלבנים נפרדת, בלי לגעת בטקסט עצמו:
// עטיפת טקסט דו-כיווני (עברית) באלמנט משבשת את סדר ההצגה,
// ואילו Range.getClientRects מחזיר את המיקום המצויר האמיתי
function highlightPageMatches(pageNum) {
  const rec = state.pages[pageNum - 1];
  if (!rec.textDiv || !rec.hlLayer) return;
  rec.hlLayer.innerHTML = '';
  rec.currentHl = null;

  const { query, qlen, matches, current } = state.search;
  if (!query) return;

  // טווחי התוצאות של העמוד הזה, ביחס לטקסט המלא של העמוד
  const pageRanges = [];
  for (let g = 0; g < matches.length; g++) {
    if (matches[g].page !== pageNum) continue;
    pageRanges.push({ start: matches[g].start, end: matches[g].start + qlen, isCurrent: g === current });
  }
  if (pageRanges.length === 0) return;

  const pageRect = rec.el.getBoundingClientRect();
  const range = document.createRange();

  // הליכה על מקטעי שכבת הטקסט עם היסט מצטבר; תוצאה שחוצה
  // גבול מקטע מקבלת מלבנים בכל מקטע שהיא נוגעת בו
  let offset = 0;
  // מעבר בסדר המקורי (ולא בסדר ה-DOM שסודר מחדש) — ההיסטים מחושבים מולו
  const spansByOrigin = [...rec.textDiv.querySelectorAll(':scope > span')]
    .sort((x, y) => (+x.dataset.i || 0) - (+y.dataset.i || 0));
  for (const span of spansByOrigin) {
    const node = span.firstChild;
    const len = span.textContent.length;
    const spanStart = offset;
    const spanEnd = offset + len;
    offset = spanEnd;
    if (!node || node.nodeType !== Node.TEXT_NODE) continue;

    for (const r of pageRanges) {
      const s = Math.max(r.start, spanStart);
      const e = Math.min(r.end, spanEnd);
      if (s >= e) continue;
      range.setStart(node, s - spanStart);
      range.setEnd(node, e - spanStart);
      for (const rect of range.getClientRects()) {
        if (rect.width <= 0 || rect.height <= 0) continue;
        const hl = document.createElement('div');
        hl.className = r.isCurrent ? 'hl current' : 'hl';
        hl.style.left = `${rect.left - pageRect.left}px`;
        hl.style.top = `${rect.top - pageRect.top}px`;
        hl.style.width = `${rect.width}px`;
        hl.style.height = `${rect.height}px`;
        rec.hlLayer.appendChild(hl);
        if (r.isCurrent && !rec.currentHl) rec.currentHl = hl;
      }
    }
  }
}

/* ---------------- קבצים אחרונים ---------------- */

function getRecent() {
  try { return JSON.parse(localStorage.getItem('recentFiles')) || []; }
  catch { return []; }
}

function addRecent(name, path) {
  const list = getRecent().filter((r) => r.path !== path);
  list.unshift({ name, path });
  localStorage.setItem('recentFiles', JSON.stringify(list.slice(0, MAX_RECENT)));
  renderRecent();
}

function renderRecent() {
  const container = el('recent-list');
  const list = getRecent();
  container.innerHTML = '';
  if (list.length === 0) return;
  const h = document.createElement('h3');
  h.textContent = 'קבצים אחרונים';
  container.appendChild(h);
  for (const r of list) {
    const btn = document.createElement('button');
    btn.className = 'recent-item';
    btn.textContent = r.name;
    const p = document.createElement('span');
    p.className = 'recent-path';
    p.textContent = r.path;
    btn.appendChild(p);
    btn.addEventListener('click', async () => {
      const payload = await window.api.readPdf(r.path);
      if (payload) {
        openPdf(payload);
      } else {
        alert('הקובץ לא נמצא — ייתכן שהוזז או נמחק.');
        localStorage.setItem('recentFiles', JSON.stringify(getRecent().filter((x) => x.path !== r.path)));
        renderRecent();
      }
    });
    container.appendChild(btn);
  }
}

/* ---------------- אירועים ---------------- */

// mode: 'tab' | 'window' — כופה את אופן הפתיחה לקריאה הזו בלבד
async function openViaDialog(mode) {
  const payload = await window.api.choosePdf();
  if (payload) openPdf(payload, mode);
}

// כפתור "פתח" בסרגל מציג את מסך הפתיחה (עם קבצים אחרונים וגרירה),
// בכרטיסייה ריקה — בלי לדרוס את המסמך הפתוח
function showWelcomeTab() {
  renderRecent();
  if (state && !state.doc) return; // כבר במסך הפתיחה
  const empty = tabs.find((t) => !t.state.doc);
  if (empty) {
    activateTab(empty);
    return;
  }
  activateTab(createTab());
}

el('btn-welcome-open').addEventListener('click', openViaDialog);

el('btn-prev').addEventListener('click', () => goToPage(state.currentPage - 1));
el('btn-next').addEventListener('click', () => goToPage(state.currentPage + 1));

pageInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const n = parseInt(pageInput.value, 10);
    if (!isNaN(n)) goToPage(n);
    viewer.focus();
  }
});
pageInput.addEventListener('blur', () => { pageInput.value = state.currentPage; });

el('btn-zoom-in').addEventListener('click', () => zoomStep(1));
el('btn-zoom-out').addEventListener('click', () => zoomStep(-1));
// התאמה לחלון — חוזר ל-100% (עמוד מלא בתצוגה)
el('btn-fit').addEventListener('click', () => setZoom('custom', 1));

/* ---- חיפוש מתקפל בחלון צר ---- */

function searchCollapsed() {
  return getComputedStyle(el('btn-search-toggle')).display !== 'none';
}
function openSearchBar() {
  document.body.classList.add('search-open');
  searchInput.focus();
  searchInput.select();
}
function closeSearchBar() {
  document.body.classList.remove('search-open');
}
el('btn-search-toggle').addEventListener('click', (e) => {
  e.stopPropagation();
  if (el('btn-search-toggle').disabled) return;
  if (document.body.classList.contains('search-open')) closeSearchBar();
  else openSearchBar();
});

zoomDdBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!zoomDdBtn.disabled) toggleZoomMenu();
});

for (const item of zoomDdMenu.children) {
  item.addEventListener('click', () => {
    const v = item.dataset.value;
    if (v === 'fit-width') setZoom(v);
    else setZoom('custom', parseFloat(v));
    toggleZoomMenu(false);
  });
}

el('btn-sidebar').addEventListener('click', () => {
  sidebar.classList.toggle('hidden');
  if (!sidebar.classList.contains('hidden')) {
    renderVisibleThumbs();
    updateThumbHighlight();
  }
  if (state.doc) setZoom(state.zoomMode, state.zoomPct);
});

let searchDebounce = null;
searchInput.addEventListener('input', () => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => runSearch(searchInput.value), 300);
});
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    if (state.search.matches.length > 0) goToMatch(state.search.current + (e.shiftKey ? -1 : 1));
    else runSearch(searchInput.value);
  }
  if (e.key === 'Escape') {
    clearSearch();
    closeSearchBar();
    viewer.focus();
  }
});
el('btn-search-next').addEventListener('click', () => goToMatch(state.search.current + 1));
el('btn-search-prev').addEventListener('click', () => goToMatch(state.search.current - 1));

document.addEventListener('pointerup', () => {
  for (const t of viewer.querySelectorAll('.textLayer.selecting')) t.classList.remove('selecting');
});

viewer.addEventListener('scroll', scheduleRenderPass, { passive: true });
sidebar.addEventListener('scroll', () => renderVisibleThumbs(), { passive: true });

let resizeDebounce = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeDebounce);
  resizeDebounce = setTimeout(() => {
    // בזמן מזעור המידות מתאפסות — מתעלמים, אחרת קנה המידה והמיקום ייהרסו
    if (!state.doc || viewer.clientWidth === 0 || viewer.clientHeight === 0) return;
    // משתמשים בעוגן האחרון התקף: אחרי מזעור הגלילה כבר התאפסה
    // גם במצב אחוזים צריך לחשב מחדש — הבסיס (עמוד מלא) תלוי בגודל התצוגה
    setZoom(state.zoomMode, state.zoomPct, state.lastAnchor);
  }, 150);
});

// זום עם Ctrl+גלגלת
viewer.addEventListener('wheel', (e) => {
  if (!e.ctrlKey || !state.doc) return;
  e.preventDefault();
  zoomStep(e.deltaY < 0 ? 1 : -1);
}, { passive: false });

document.addEventListener('keydown', (e) => {
  const inInput = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);

  if (e.ctrlKey && e.key.toLowerCase() === 'o') { e.preventDefault(); openViaDialog(); return; }
  if (e.ctrlKey && e.key.toLowerCase() === 't') { e.preventDefault(); activateTab(createTab()); return; }
  if (e.ctrlKey && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (state.doc) editorApi?.saveDoc(e.shiftKey);
    return;
  }
  if (e.ctrlKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    if (searchCollapsed()) openSearchBar();
    else { searchInput.focus(); searchInput.select(); }
    return;
  }
  if (e.ctrlKey && e.key.toLowerCase() === 'w') {
    e.preventDefault();
    if (state.doc || tabs.length > 1) closeTab(activeTab);
    return;
  }
  if (e.ctrlKey && e.key === 'Tab') {
    e.preventDefault();
    if (tabs.length > 1) {
      const i = tabs.indexOf(activeTab);
      activateTab(tabs[(i + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length]);
    }
    return;
  }
  if (!state.doc) return;
  if (e.ctrlKey && e.key.toLowerCase() === 'p') { e.preventDefault(); openPrintDialog(); return; }
  if (e.ctrlKey && (e.key === '=' || e.key === '+')) { e.preventDefault(); zoomStep(1); return; }
  if (e.ctrlKey && e.key === '-') { e.preventDefault(); zoomStep(-1); return; }
  if (e.ctrlKey && e.key === '0') { e.preventDefault(); setZoom('custom', 1); return; }

  if (inInput) return;
  switch (e.key) {
    case 'ArrowRight':
    case 'ArrowLeft': {
      // בהתאם לכיוון קריאה: ימינה = אחורה בעברית, אבל נשמור על מוסכמת קוראי PDF: שמאלה=קודם
      const delta = e.key === 'ArrowRight' ? 1 : -1;
      e.preventDefault();
      goToPage(state.currentPage + delta);
      break;
    }
    case 'Home': e.preventDefault(); viewer.scrollTop = 0; break;
    case 'End': e.preventDefault(); viewer.scrollTop = viewer.scrollHeight; break;
  }
});

/* ---------------- גרירת קבצים ---------------- */

let dragCounter = 0;
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragCounter++;
  if ([...(e.dataTransfer?.items || [])].some((i) => i.kind === 'file')) {
    el('drop-hint').classList.remove('hidden');
  }
});
window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  if (--dragCounter <= 0) { dragCounter = 0; el('drop-hint').classList.add('hidden'); }
});
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragCounter = 0;
  el('drop-hint').classList.add('hidden');
  const file = [...(e.dataTransfer?.files || [])].find((f) => f.name.toLowerCase().endsWith('.pdf'));
  if (!file) return;
  const data = new Uint8Array(await file.arrayBuffer());
  openPdf({ name: file.name, path: null, data });
});

/* ---------------- תפריטי שורת הכותרת ---------------- */

// אייקונים בסגנון Lucide, זהים לעורך הטקסט
const MENU_ICONS = {
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><polyline points="21 3 21 9 15 9"/></svg>',
  filePlus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/></svg>',
  folderOpen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/></svg>',
  externalLink: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>',
  save: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>',
  saveAll: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/><line x1="12" y1="15" x2="12" y2="19"/><polyline points="10 17 12 19 14 17"/></svg>',
  image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>',
  images: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="3" width="14" height="14" rx="2"/><path d="M3 7v12a2 2 0 0 0 2 2h12"/><circle cx="11" cy="8" r="1.5"/></svg>',
  mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><polyline points="3 7 12 13 21 7"/></svg>',
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-8.5 8.5 8.5 8.5 0 0 1-4-1L3 21l2-4.5a8.5 8.5 0 0 1-1-4A8.38 8.38 0 0 1 12.5 4 8.5 8.5 0 0 1 21 11.5z"/></svg>',
  clipboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/></svg>',
  window: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/></svg>',
  tab: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9V6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  cloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 16.5a4 4 0 0 0-1.2-7.8A6 6 0 0 0 5 10.5a3.5 3.5 0 0 0 .5 6z"/></svg>',
};

const openModeIs = (v) => (localStorage.getItem('openFileMode') || 'window') === v;
const setOpenMode = (v) => localStorage.setItem('openFileMode', v);

function menuDefs() {
  const hasDoc = !!state?.doc;
  return {
    open: [
      { label: 'כרטיסייה חדשה', hint: 'Ctrl+T', icon: MENU_ICONS.filePlus, run: () => activateTab(createTab()) },
      'sep',
      { label: 'פתח בכרטיסייה חדשה', icon: MENU_ICONS.folderOpen, run: () => openViaDialog('tab') },
      { label: 'פתח בחלון חדש', icon: MENU_ICONS.externalLink, run: () => openViaDialog('window') },
      'sep',
      { label: 'קבצים אחרונים...', icon: MENU_ICONS.clock, run: showWelcomeTab },
    ],
    save: [
      { label: 'שמור', hint: 'Ctrl+S', icon: MENU_ICONS.save, enabled: hasDoc, run: () => editorApi.saveDoc(false) },
      { label: 'שמור בשם...', hint: 'Ctrl+Shift+S', icon: MENU_ICONS.saveAll, enabled: hasDoc, run: () => editorApi.saveDoc(true) },
      'sep',
      { label: 'ייצוא עמוד נוכחי — PNG', icon: MENU_ICONS.image, enabled: hasDoc, run: () => editorApi.exportImages('current') },
      { label: 'ייצוא כל העמודים — PNG', icon: MENU_ICONS.images, enabled: hasDoc, run: () => editorApi.exportImages('all') },
    ],
    share: [
      { label: 'מייל', icon: MENU_ICONS.mail, enabled: hasDoc, run: shareEmail },
      { label: 'וואטסאפ', icon: MENU_ICONS.chat, enabled: hasDoc, run: shareWhatsapp },
      { label: 'העתק קובץ', icon: MENU_ICONS.clipboard, enabled: hasDoc, run: shareCopyFile },
      'sep',
      { label: 'הצג את הקובץ בתיקייה', icon: MENU_ICONS.folder, enabled: hasDoc, run: () => window.api.showInFolder(state.path) },
    ],
    settings: [
      { label: 'הגדל תצוגה', hint: 'Ctrl+=', enabled: hasDoc, run: () => zoomStep(1) },
      { label: 'הקטן תצוגה', hint: 'Ctrl+-', enabled: hasDoc, run: () => zoomStep(-1) },
      { label: 'התאמה לחלון', hint: 'Ctrl+0', enabled: hasDoc, run: () => setZoom('custom', 1) },
      'sep',
      { label: 'פתיחת קבצים: בחלון חדש', icon: MENU_ICONS.window, check: () => openModeIs('window'), run: () => setOpenMode('window') },
      { label: 'פתיחת קבצים: בכרטיסיות', icon: MENU_ICONS.tab, check: () => openModeIs('tab'), run: () => setOpenMode('tab') },
      'sep',
      { label: 'שיתוף: חיבור Google Drive…', icon: MENU_ICONS.cloud, run: openGdriveModal },
      'sep',
      { label: 'בדוק עדכונים…', icon: MENU_ICONS.refresh, run: checkForUpdatesManually },
    ],
  };
}

let titlebarMenuEl = null;

function closeTitlebarMenu() {
  if (!titlebarMenuEl) return;
  document.querySelectorAll('#titlebar .icon-btn.open').forEach((b) => b.classList.remove('open'));
  titlebarMenuEl.remove();
  titlebarMenuEl = null;
  document.removeEventListener('pointerdown', onTitlebarMenuDoc, true);
  document.removeEventListener('keydown', onTitlebarMenuKey, true);
}
function onTitlebarMenuDoc(e) {
  if (titlebarMenuEl && !titlebarMenuEl.contains(e.target) && !e.target.closest('#titlebar .menu-btn')) {
    closeTitlebarMenu();
  }
}
function onTitlebarMenuKey(e) {
  if (e.key === 'Escape') { e.stopPropagation(); closeTitlebarMenu(); }
}

function openTitlebarMenu(btn) {
  const wasOpen = titlebarMenuEl && btn.classList.contains('open');
  closeTitlebarMenu();
  if (wasOpen) return;

  const items = menuDefs()[btn.dataset.menu] || [];
  const wrap = document.createElement('div');
  wrap.className = 'titlebar-menu';
  for (const item of items) {
    if (item === 'sep') {
      const hr = document.createElement('div');
      hr.className = 'menu-sep';
      wrap.appendChild(hr);
      continue;
    }
    const checked = item.check && item.check();
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'menu-item' + (checked ? ' current' : '');
    if (item.enabled === false) b.disabled = true;
    if (item.icon) b.insertAdjacentHTML('beforeend', item.icon);
    const label = document.createElement('span');
    label.textContent = (checked ? '✓ ' : '') + item.label;
    b.appendChild(label);
    if (item.hint) {
      const h = document.createElement('span');
      h.className = 'menu-hint';
      h.textContent = item.hint;
      b.appendChild(h);
    }
    b.addEventListener('click', () => { closeTitlebarMenu(); item.run(); });
    wrap.appendChild(b);
  }
  wrap.addEventListener('pointerdown', (e) => e.stopPropagation());
  document.body.appendChild(wrap);

  const r = btn.getBoundingClientRect();
  const mr = wrap.getBoundingClientRect();
  let left = r.right - mr.width;                      // יישור לקצה הימני של הכפתור (RTL)
  left = Math.max(6, Math.min(left, window.innerWidth - mr.width - 6));
  wrap.style.left = `${left}px`;
  wrap.style.top = `${r.bottom + 4}px`;
  btn.classList.add('open');
  titlebarMenuEl = wrap;
  setTimeout(() => {
    document.addEventListener('pointerdown', onTitlebarMenuDoc, true);
    document.addEventListener('keydown', onTitlebarMenuKey, true);
  }, 0);
}

document.addEventListener('click', (e) => {
  if (!zoomDdMenu.classList.contains('hidden') && !zoomDdMenu.contains(e.target)) {
    toggleZoomMenu(false);
  }
});

for (const btn of document.querySelectorAll('#titlebar .menu-btn')) {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!btn.disabled) openTitlebarMenu(btn);
  });
}

el('btn-undo').addEventListener('click', () => editorApi?.undoEdit());
el('btn-redo').addEventListener('click', () => editorApi?.redoEdit());

// שם הקובץ במרכז שורת הכותרת
window.updateTitlebarTitle = updateTitlebarTitle;
function updateTitlebarTitle() {
  const name = state?.name || 'קורא PDF';
  const dirty = editorApi?.hasEdits?.() ? '● ' : '';
  el('titlebar-title').textContent = dirty + name;
  document.title = state?.doc ? `${state.name} — קורא PDF` : 'קורא PDF';
}

/* ---------------- הדפסה ---------------- */

// "1-5, 8, 11-13" → [1,2,3,4,5,8,11,12,13] (ממוין, בלי כפילויות, בתוך גבולות המסמך)
function parsePageRange(text, maxPage) {
  const pages = new Set();
  for (const partRaw of String(text).split(',')) {
    const part = partRaw.trim();
    if (!part) continue;
    const m = part.match(/^(\d+)\s*(?:[-–]\s*(\d+))?$/);
    if (!m) return null;
    let from = parseInt(m[1], 10);
    let to = m[2] ? parseInt(m[2], 10) : from;
    if (from > to) [from, to] = [to, from];
    if (from < 1 || to > maxPage) return null;
    for (let p = from; p <= to; p++) pages.add(p);
  }
  return pages.size ? [...pages].sort((a, b) => a - b) : null;
}

function openPrintDialog() {
  if (!state.doc) return;
  el('print-msg').textContent = '';
  el('print-custom').value = '';
  document.querySelector('input[name="printrange"][value="all"]').checked = true;
  el('print-ok').disabled = false;
  el('print-ok').textContent = 'הדפס';
  el('print-overlay').classList.remove('hidden');
}
function closePrintDialog() { el('print-overlay').classList.add('hidden'); }

async function doPrint() {
  const st = state;
  const mode = document.querySelector('input[name="printrange"]:checked')?.value || 'all';
  let pages;
  if (mode === 'all') pages = Array.from({ length: st.numPages }, (_, i) => i + 1);
  else if (mode === 'current') pages = [st.currentPage];
  else {
    pages = parsePageRange(el('print-custom').value, st.numPages);
    if (!pages) { el('print-msg').textContent = `טווח לא תקין (העמודים בקובץ: 1-${st.numPages})`; return; }
  }

  const btn = el('print-ok');
  btn.disabled = true;
  const images = [];
  try {
    for (let i = 0; i < pages.length; i++) {
      btn.textContent = `מכין… ${i + 1}/${pages.length}`;
      images.push(await editorApi.renderPageImage(pages[i], 2));
      if (st !== state) return; // הכרטיסייה הוחלפה
    }
  } catch (err) {
    console.error(err);
    el('print-msg').textContent = 'שגיאה בהכנת העמודים: ' + (err.message || err);
    btn.disabled = false; btn.textContent = 'הדפס';
    return;
  }

  // הדפסה מהחלון הראשי: מזריקים מיכל הדפסה ומסתירים את שאר הממשק ב-@media print.
  // (הדפסה מחלון נפרד/נסתר נכשלת ב-Electron עם "Invalid printer settings")
  const container = document.createElement('div');
  container.id = 'print-container';
  for (const src of images) {
    const pg = document.createElement('div');
    pg.className = 'print-page';
    const img = document.createElement('img');
    img.src = src;
    pg.appendChild(img);
    container.appendChild(pg);
  }
  document.body.appendChild(container);

  closePrintDialog();
  btn.disabled = false; btn.textContent = 'הדפס';

  // המתנה לפריסה מלאה של התמונות לפני פתיחת דיאלוג ההדפסה
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  try {
    window.print();
  } finally {
    container.remove();
  }
}

el('btn-print').addEventListener('click', () => { if (!el('btn-print').disabled) openPrintDialog(); });
el('print-cancel').addEventListener('click', closePrintDialog);
el('print-ok').addEventListener('click', doPrint);
el('print-custom').addEventListener('focus', () => {
  document.querySelector('input[name="printrange"][value="custom"]').checked = true;
});
el('print-custom').addEventListener('keydown', (e) => { if (e.key === 'Enter') doPrint(); });

/* ---------------- שיתוף ---------------- */


function appToast(msg) {
  const t = el('edit-toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(appToast._t);
  appToast._t = setTimeout(() => t.classList.remove('show'), 2200);
}

// שיתוף שולח את הקובץ עצמו: מעתיק אותו ללוח + פותח את התיקייה לגרירה + פותח את היעד.
// צירוף אוטומטי אינו אפשרי (וואטסאפ/Gmail חוסמים זאת) — נשאר צעד אחד: גרור או הדבק.
async function shareEmail() {
  if (!state.path) { appToast('יש לשמור את הקובץ כדי לשתף אותו'); return; }
  await window.api.copyFile(state.path);
  window.api.showInFolder(state.path);
  window.api.openExternal(`https://mail.google.com/mail/?view=cm&fs=1&su=${encodeURIComponent(state.name || 'PDF')}`);
  appToast('גרור את הקובץ מהתיקייה אל המייל (או הדבק Ctrl+V)');
}
async function shareWhatsapp() {
  if (!state.path) { appToast('יש לשמור את הקובץ כדי לשתף אותו'); return; }
  await window.api.copyFile(state.path);
  window.api.showInFolder(state.path);
  window.api.openExternal('whatsapp://send');
  appToast("גרור את הקובץ מהתיקייה אל הצ'אט (או הדבק Ctrl+V)");
}
async function shareCopyFile() {
  if (!state.path) { appToast('יש לשמור את הקובץ כדי לשתף אותו'); return; }
  const r = await window.api.copyFile(state.path);
  appToast(r?.ok ? 'הקובץ הועתק — הדבק בכל מקום (Ctrl+V)' : 'ההעתקה נכשלה');
}

/* ---- חיבור Google Drive ---- */

function openGdriveModal() {
  el('gdrive-overlay').classList.remove('hidden');
  refreshGdriveStatus();
}
async function refreshGdriveStatus() {
  const st = await window.api.gdrive.status();
  el('gdrive-status-line').textContent = st.connected ? 'מחובר ל-Google Drive ✓' : 'לא מחובר';
  el('gdrive-disconnect').classList.toggle('hidden', !st.connected);
  el('gdrive-connect').classList.toggle('hidden', st.connected);
  el('gdrive-setup').classList.toggle('hidden', st.connected);
}
el('gdrive-close').addEventListener('click', () => el('gdrive-overlay').classList.add('hidden'));
el('gdrive-guide-link').addEventListener('click', (e) => { e.preventDefault(); window.api.openExternal('https://console.cloud.google.com/apis/credentials'); });
el('gdrive-disconnect').addEventListener('click', async () => { await window.api.gdrive.disconnect(); refreshGdriveStatus(); });
el('gdrive-connect').addEventListener('click', async () => {
  const clientId = el('gdrive-client-id').value.trim();
  const clientSecret = el('gdrive-client-secret').value.trim();
  if (!clientId || !clientSecret) { appToast('הזן Client ID ו-Client Secret'); return; }
  const btn = el('gdrive-connect');
  btn.disabled = true; btn.textContent = 'ממתין לאישור בדפדפן…';
  const r = await window.api.gdrive.connect({ clientId, clientSecret });
  btn.disabled = false; btn.textContent = 'התחבר';
  if (r.ok) { appToast('חובר ל-Google Drive ✓'); refreshGdriveStatus(); }
  else appToast('החיבור נכשל: ' + (r.error || ''));
});

/* ---------------- העתקת טקסט בסדר קריאה נכון ---------------- */

// ב-PDF סדר פריטי הטקסט אינו בהכרח סדר הקריאה (למשל כותרת תחתונה נשמרת ראשונה),
// והדפדפן מעתיק לפי סדר ה-DOM. לכן בונים מחדש את הטקסט לפי המיקום על הדף.

// הטקסט שנבחר בתוך span מסוים (חלקי בקצוות הבחירה)
function spanSelectedText(span, range) {
  const node = span.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE) return '';
  const full = node.nodeValue || '';
  let start = 0;
  let end = full.length;
  if (node === range.startContainer) start = range.startOffset;
  if (node === range.endContainer) end = range.endOffset;
  return start < end ? full.slice(start, end) : '';
}

// מרכיב את הטקסט הנבחר לפי שורות (מלמעלה למטה) ובתוך כל שורה לפי כיוון הכתיבה
function orderedSelectionText(sel) {
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);

  const parts = [];
  for (const span of viewer.querySelectorAll('.textLayer > span')) {
    if (!range.intersectsNode(span)) continue;
    const txt = spanSelectedText(span, range);
    if (!txt) continue;
    const r = span.getBoundingClientRect();
    if (r.height === 0) continue;
    parts.push({ txt, top: r.top, left: r.left, right: r.right, h: r.height });
  }
  if (parts.length === 0) return null;

  // קיבוץ לשורות לפי קרבה אנכית
  parts.sort((a, b) => a.top - b.top);
  const lines = [];
  for (const p of parts) {
    const line = lines.find((L) => Math.abs(L.top - p.top) < Math.max(4, p.h * 0.6));
    if (line) line.items.push(p);
    else lines.push({ top: p.top, items: [p] });
  }

  const out = [];
  for (const L of lines) {
    const rtl = RTL_CHARS.test(L.items.map((i) => i.txt).join(''));
    // בעברית קוראים מימין לשמאל — הפריט הימני ביותר ראשון
    L.items.sort((a, b) => (rtl ? b.right - a.right : a.left - b.left));
    let text = '';
    let prev = null;
    for (const it of L.items) {
      if (prev) {
        const gap = rtl ? prev.left - it.right : it.left - prev.right;
        // רווח חזותי משמעותי בין מקטעים → רווח בטקסט
        if (gap > it.h * 0.25 && !/\s$/.test(text) && !/^\s/.test(it.txt)) text += ' ';
      }
      text += it.txt;
      prev = it;
    }
    out.push(text.trim());
  }
  return out.filter(Boolean).join('\n');
}

document.addEventListener('copy', (e) => {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) return;
  // רק כשהבחירה בתוך שכבת הטקסט של המסמך
  const anchor = sel.anchorNode;
  if (!anchor || !viewer.contains(anchor.nodeType === 1 ? anchor : anchor.parentElement)) return;
  const text = orderedSelectionText(sel);
  if (!text) return;
  e.clipboardData.setData('text/plain', text);
  e.preventDefault();
});

/* ---------------- סימון טקסט אחיד ---------------- */

// מקטעי הטקסט של pdf.js חופפים מעט זה לזה, ולכן ::selection של הדפדפן
// מצייר את הצבע פעמיים באזורי החפיפה ונוצרים "כתמים" כהים.
// לכן מציירים סימון משלנו: מלבנים ממוזגים לשורה אחידה, בצבע אחד.

function selLayerFor(rec) {
  if (!rec.selLayer) {
    const l = document.createElement('div');
    l.className = 'selLayer';
    rec.el.appendChild(l);
    rec.selLayer = l;
  }
  return rec.selLayer;
}

function clearSelectionOverlay() {
  for (const rec of state?.pages || []) {
    if (rec.selLayer) rec.selLayer.innerHTML = '';
  }
}

// איחוד מלבנים לשורות רציפות — מונע תפרים וכפילויות
function mergeRects(rects) {
  const lines = [];
  for (const r of rects) {
    const L = lines.find((x) => Math.abs(x.top - r.top) < Math.max(3, (r.bottom - r.top) * 0.5));
    if (L) { L.items.push(r); L.top = Math.min(L.top, r.top); }
    else lines.push({ top: r.top, items: [r] });
  }
  const out = [];
  for (const L of lines) {
    L.items.sort((a, b) => a.left - b.left);
    let cur = null;
    for (const r of L.items) {
      if (cur && r.left <= cur.right + 1.5) {
        cur.right = Math.max(cur.right, r.right);
        cur.top = Math.min(cur.top, r.top);
        cur.bottom = Math.max(cur.bottom, r.bottom);
      } else {
        if (cur) out.push(cur);
        cur = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      }
    }
    if (cur) out.push(cur);
  }
  return out;
}

function paintSelection() {
  clearSelectionOverlay();
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);

  for (const rec of state?.pages || []) {
    if (!rec.rendered || !rec.textDiv) continue;
    const pageRect = rec.el.getBoundingClientRect();
    const rects = [];
    for (const span of rec.textDiv.querySelectorAll(':scope > span')) {
      if (!range.intersectsNode(span)) continue;
      const node = span.firstChild;
      if (!node || node.nodeType !== Node.TEXT_NODE) continue;
      const len = (node.nodeValue || '').length;
      const from = node === range.startContainer ? range.startOffset : 0;
      const to = node === range.endContainer ? range.endOffset : len;
      if (from >= to) continue;
      const r = document.createRange();
      r.setStart(node, from);
      r.setEnd(node, to);
      for (const cr of r.getClientRects()) {
        if (cr.width <= 0 || cr.height <= 0) continue;
        rects.push({ left: cr.left, right: cr.right, top: cr.top, bottom: cr.bottom });
      }
    }
    if (!rects.length) continue;
    const layer = selLayerFor(rec);
    for (const m of mergeRects(rects)) {
      const d = document.createElement('div');
      d.className = 'sel';
      d.style.left = `${m.left - pageRect.left}px`;
      d.style.top = `${m.top - pageRect.top}px`;
      d.style.width = `${m.right - m.left}px`;
      d.style.height = `${m.bottom - m.top}px`;
      layer.appendChild(d);
    }
  }
}

let selRaf = 0;
document.addEventListener('selectionchange', () => {
  if (selRaf) return;
  selRaf = requestAnimationFrame(() => { selRaf = 0; paintSelection(); });
});

/* ---------------- תפריט קליק ימני ---------------- */

let ctxMenuEl = null;

function closeContextMenu() {
  if (!ctxMenuEl) return;
  ctxMenuEl.remove();
  ctxMenuEl = null;
  document.removeEventListener('pointerdown', onCtxDoc, true);
  document.removeEventListener('keydown', onCtxKey, true);
}
function onCtxDoc(e) { if (ctxMenuEl && !ctxMenuEl.contains(e.target)) closeContextMenu(); }
function onCtxKey(e) { if (e.key === 'Escape') { e.stopPropagation(); closeContextMenu(); } }

function showContextMenu(x, y, items) {
  closeContextMenu();
  const wrap = document.createElement('div');
  wrap.className = 'titlebar-menu context-menu';
  for (const item of items) {
    if (item === 'sep') {
      const hr = document.createElement('div');
      hr.className = 'menu-sep';
      wrap.appendChild(hr);
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'menu-item';
    if (item.enabled === false) b.disabled = true;
    const label = document.createElement('span');
    label.textContent = item.label;
    b.appendChild(label);
    if (item.hint) {
      const h = document.createElement('span');
      h.className = 'menu-hint';
      h.textContent = item.hint;
      b.appendChild(h);
    }
    b.addEventListener('click', () => { closeContextMenu(); item.run(); });
    wrap.appendChild(b);
  }
  wrap.addEventListener('pointerdown', (e) => e.stopPropagation());
  document.body.appendChild(wrap);
  const mr = wrap.getBoundingClientRect();
  wrap.style.left = `${Math.max(6, Math.min(x, window.innerWidth - mr.width - 6))}px`;
  wrap.style.top = `${Math.max(6, Math.min(y, window.innerHeight - mr.height - 6))}px`;
  ctxMenuEl = wrap;
  setTimeout(() => {
    document.addEventListener('pointerdown', onCtxDoc, true);
    document.addEventListener('keydown', onCtxKey, true);
  }, 0);
}

function selectAllPageText() {
  const rec = state?.pages?.[state.currentPage - 1];
  if (!rec?.textDiv) return;
  const sel = window.getSelection();
  const r = document.createRange();
  r.selectNodeContents(rec.textDiv);
  sel.removeAllRanges();
  sel.addRange(r);
}

viewer.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const sel = window.getSelection();
  const hasSel = sel && !sel.isCollapsed && sel.toString().trim().length > 0;
  const inTextBox = e.target.closest?.('.annot-text');

  const items = inTextBox
    ? [
        { label: 'גזור', hint: 'Ctrl+X', enabled: hasSel, run: () => window.api.editCommand('cut') },
        { label: 'העתק', hint: 'Ctrl+C', enabled: hasSel, run: () => window.api.editCommand('copy') },
        { label: 'הדבק', hint: 'Ctrl+V', run: () => window.api.editCommand('paste') },
        'sep',
        { label: 'בחר הכל', hint: 'Ctrl+A', run: () => window.api.editCommand('selectAll') },
      ]
    : [
        { label: 'העתק', hint: 'Ctrl+C', enabled: hasSel, run: () => window.api.editCommand('copy') },
        { label: 'בחר את כל העמוד', run: selectAllPageText },
        'sep',
        {
          label: 'חפש את הנבחר',
          enabled: hasSel,
          run: () => {
            const q = sel.toString().trim().slice(0, 80);
            if (searchCollapsed()) openSearchBar();
            searchInput.value = q;
            runSearch(q);
          },
        },
        'sep',
        { label: 'הדפסה…', hint: 'Ctrl+P', enabled: !!state?.doc, run: openPrintDialog },
      ];
  showContextMenu(e.clientX, e.clientY, items);
});

/* ---------------- עדכון אוטומטי ---------------- */

// הודעות העדכון מגיעות מ-main. בהפעלה רגילה המשתמש רואה הודעה
// רק כשהעדכון כבר הורד ומוכן; בבדיקה ידנית מוצג כל שלב.

let updateBannerEl = null;
let updateHideTimer = 0;

function closeUpdateBanner() {
  clearTimeout(updateHideTimer);
  if (!updateBannerEl) return;
  updateBannerEl.classList.remove('show');
  const node = updateBannerEl;
  updateBannerEl = null;
  setTimeout(() => node.remove(), 250);
}

function showUpdateBanner(text, actions = [], autoHideMs = 0) {
  closeUpdateBanner();
  const box = document.createElement('div');
  box.id = 'update-banner';

  const icon = document.createElement('span');
  icon.className = 'ub-icon';
  icon.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><polyline points="21 3 21 9 15 9"/></svg>';
  box.appendChild(icon);

  const msg = document.createElement('span');
  msg.className = 'ub-text';
  msg.textContent = text;
  box.appendChild(msg);

  for (const a of actions) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = a.primary ? 'ub-btn ub-primary' : 'ub-btn';
    b.textContent = a.label;
    b.addEventListener('click', a.run);
    box.appendChild(b);
  }

  document.body.appendChild(box);
  requestAnimationFrame(() => box.classList.add('show'));
  updateBannerEl = box;
  if (autoHideMs) updateHideTimer = setTimeout(closeUpdateBanner, autoHideMs);
}

function initUpdateUi() {
  window.api.update?.onStatus((s) => {
    switch (s.state) {
      case 'checking':
        if (s.manual) showUpdateBanner('בודק עדכונים…');
        break;

      case 'downloading':
        // ההורדה שקטה אלא אם המשתמש ביקש לבדוק בעצמו
        if (s.manual || updateBannerEl) {
          const pct = s.percent ? ` ${s.percent}%` : '';
          showUpdateBanner(`מוריד גרסה ${s.version || 'חדשה'}…${pct}`);
        }
        break;

      case 'none':
        if (s.manual) showUpdateBanner('הגרסה שלך מעודכנת', [], 3000);
        break;

      case 'ready':
        showUpdateBanner(
          `גרסה ${s.version} מוכנה להתקנה`,
          [
            { label: 'התקן והפעל מחדש', primary: true, run: () => window.api.update.install() },
            { label: 'אחר כך', run: closeUpdateBanner },
          ],
        );
        break;

      case 'error':
        if (s.manual) showUpdateBanner('בדיקת העדכונים נכשלה', [{ label: 'סגור', run: closeUpdateBanner }], 6000);
        break;
    }
  });
}

async function checkForUpdatesManually() {
  const res = await window.api.update.check();
  if (res?.dev) showUpdateBanner('עדכונים זמינים רק בגרסה מותקנת', [], 3000);
}

/* ---------------- אתחול ---------------- */

editorApi = initEditor({
  viewer,
  getState: () => state,
  naturalSize: (rec, st) => naturalSize(rec, st),
});

activateTab(createTab());

window.api.onOpenPdf(async (payload) => {
  await openPdf(payload);
  runTestHooks();
});

// מצב בדיקה: חיפוש אוטומטי / פתיחת קובץ שני, ודיווח (ראו main.js)
let testRan = false;
async function runTestHooks() {
  if (testRan) return;
  const params = new URLSearchParams(location.search);
  const testQuery = params.get('q');
  const open2 = params.get('open2');
  if (!testQuery && !open2 && !params.get('welcome') && !params.get('zoomdd')) return;
  testRan = true;




  if (open2) {
    const p2 = await window.api.readPdf(open2);
    if (p2) await openPdf(p2);
    console.info(`TEST_TABS count=${tabs.length} active="${state.name}" bar=${!el('tabbar').classList.contains('hidden')}`);

    // מעבר חזרה לכרטיסייה הראשונה — בדיקת ניקוי/רינדור מחדש ושחזור גלילה
    activateTab(tabs[0]);
    for (let i = 0; i < 50 && !state.pages[0]?.rendered; i++) await new Promise((r) => setTimeout(r, 100));
    console.info(`TEST_SWITCH active="${state.name}" firstPageRendered=${!!state.pages[0]?.rendered}`);
  }

  if (params.get('welcome')) {
    showWelcomeTab();
    console.info(`TEST_WELCOME tabs=${tabs.length} activeHasDoc=${!!state.doc} welcomeVisible=${!welcome.classList.contains('hidden')}`);
  }

  if (params.get('zoomdd')) {
    toggleZoomMenu(true);
    console.info('TEST_ZOOMDD open');
  }

  if (testQuery && state.doc) {
    searchInput.value = testQuery;
    await runSearch(testQuery);

    // המתנה לרינדור העמוד הראשון לפני ההשוואה
    const rec = state.pages[0];
    for (let i = 0; i < 50 && !rec.rendered; i++) await new Promise((r) => setTimeout(r, 100));

    const cached = state.pageTexts[0];
    const searchText = cached ? cached.raw : '';
    const domSpans = [...rec.textDiv.querySelectorAll(':scope > span')].map((s) => s.textContent);
    const domText = domSpans.join('');
    if (domText !== searchText) {
      let d = 0;
      while (d < Math.min(domText.length, searchText.length) && domText[d] === searchText[d]) d++;
      console.warn(`TEST_TEXT_MISMATCH at ${d}: dom="${domText.slice(d, d + 40)}" search="${searchText.slice(d, d + 40)}"`);
    } else {
      console.info(`TEST_TEXT_OK (${domText.length} chars)`);
    }
    console.info('TEST_SPANS ' + JSON.stringify(domSpans.slice(0, 40)));
    console.info('TEST_MATCHES ' + JSON.stringify(state.search.matches));
    const hlInfo = [...(rec.hlLayer?.children || [])].map((h) => ({
      left: Math.round(parseFloat(h.style.left)),
      top: Math.round(parseFloat(h.style.top)),
      w: Math.round(parseFloat(h.style.width)),
    }));
    console.info('TEST_MARKS ' + JSON.stringify(hlInfo));

    // מדידת המקטע שמכיל את התוצאה הראשונה: מלבן המקטע, מלבני מילים, וסגנון
    const m0 = state.search.matches[0];
    if (m0) {
      let off = 0;
      for (const span of rec.textDiv.querySelectorAll(':scope > span')) {
        const len = span.textContent.length;
        if (m0.start >= off && m0.start < off + len) {
          const sr = span.getBoundingClientRect();
          const pr = rec.el.getBoundingClientRect();
          const cs = getComputedStyle(span);
          console.info(`TEST_SPAN_BOX text="${span.textContent}" rel=[${Math.round(sr.left - pr.left)},${Math.round(sr.top - pr.top)},w=${Math.round(sr.width)}] dir=${cs.direction} transform=${cs.transform}`);
          const node = span.firstChild;
          const words = span.textContent.split(/(\s+)/).filter((w) => w.trim());
          let p = 0;
          for (const w of words.slice(0, 4)) {
            const i = span.textContent.indexOf(w, p);
            p = i + w.length;
            const r = document.createRange();
            r.setStart(node, i); r.setEnd(node, p);
            const rr = r.getBoundingClientRect();
            console.info(`TEST_WORD "${w}" chars[${i},${p}] rel=[${Math.round(rr.left - pr.left)},w=${Math.round(rr.width)}]`);
          }
          break;
        }
        off += len;
      }
    }
  }
  console.info(`TEST_SEARCH_DONE matches=${state.search.matches.length}`);
}

renderRecent();
updateTitlebarTitle();
initUpdateUi();
window.api.ready();
