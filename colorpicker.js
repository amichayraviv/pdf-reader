// בורר צבעים מותאם ומודרני — מחליף את input[type=color] המובנה של הדפדפן.
// מציג swatch עגול; בלחיצה נפתח פופאפ עם ריבוע רוויה/בהירות, פס גוון,
// שדה HEX, ופלטת צבעים מהירה.

const PRESETS = [
  '#000000', '#5f6368', '#d44e47', '#e8710a', '#f9ab00', '#1e8e3e',
  '#12b5cb', '#1a73e8', '#3f51b5', '#8e24aa', '#e91e63', '#ffffff',
];

let openPop = null; // הפופאפ הפתוח כרגע (רק אחד בכל רגע)

export function closeColorPickers() {
  if (openPop) openPop.close();
}

function hexToRgb(hex) {
  hex = (hex || '#000000').replace('#', '');
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  const n = parseInt(hex, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('');
}
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}
function hsvToRgb(h, s, v) {
  const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
  let r, g, b;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function createColorPicker({ value = '#000000', onChange, title = 'צבע' } = {}) {
  let hex = value;
  let { h, s, v } = rgbToHsv(...Object.values(hexToRgb(hex)));

  const swatch = document.createElement('button');
  swatch.type = 'button';
  swatch.className = 'cp-swatch';
  swatch.title = title;
  swatch.style.background = hex;

  let pop = null;

  function emit() {
    onChange && onChange(hex);
  }

  function syncFromHsv() {
    const { r, g, b } = hsvToRgb(h, s, v);
    hex = rgbToHex(r, g, b);
    swatch.style.background = hex;
    if (pop) updatePop();
  }

  function updatePop() {
    const sv = pop.querySelector('.cp-sv');
    const svThumb = pop.querySelector('.cp-sv-thumb');
    const hueThumb = pop.querySelector('.cp-hue-thumb');
    const preview = pop.querySelector('.cp-preview');
    const hexInput = pop.querySelector('.cp-hex');
    const pure = hsvToRgb(h, 1, 1);
    sv.style.background = `rgb(${pure.r},${pure.g},${pure.b})`;
    svThumb.style.left = `${s * 100}%`;
    svThumb.style.top = `${(1 - v) * 100}%`;
    svThumb.style.background = hex;
    hueThumb.style.left = `${(h / 360) * 100}%`;
    preview.style.background = hex;
    if (document.activeElement !== hexInput) hexInput.value = hex.toUpperCase();
  }

  function buildPop() {
    pop = document.createElement('div');
    pop.className = 'cp-pop';
    pop.innerHTML = `
      <div class="cp-sv">
        <div class="cp-sv-white"></div>
        <div class="cp-sv-black"></div>
        <div class="cp-sv-thumb"></div>
      </div>
      <div class="cp-hue"><div class="cp-hue-thumb"></div></div>
      <div class="cp-row">
        <div class="cp-preview"></div>
        <input class="cp-hex" spellcheck="false" maxlength="7" dir="ltr" />
      </div>
      <div class="cp-presets"></div>`;

    const presetsBox = pop.querySelector('.cp-presets');
    for (const c of PRESETS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cp-preset';
      b.style.background = c;
      b.title = c;
      b.addEventListener('click', () => {
        hex = c;
        const hsv = rgbToHsv(...Object.values(hexToRgb(c)));
        h = hsv.h; s = hsv.s; v = hsv.v;
        swatch.style.background = hex;
        updatePop(); emit();
      });
      presetsBox.appendChild(b);
    }

    // גרירה על ריבוע הרוויה/בהירות
    const sv = pop.querySelector('.cp-sv');
    const svDrag = (e) => {
      const r = sv.getBoundingClientRect();
      s = clamp((e.clientX - r.left) / r.width, 0, 1);
      v = clamp(1 - (e.clientY - r.top) / r.height, 0, 1);
      syncFromHsv(); emit();
    };
    sv.addEventListener('pointerdown', (e) => {
      sv.setPointerCapture(e.pointerId); svDrag(e);
      const mv = (ev) => svDrag(ev);
      const up = () => { sv.removeEventListener('pointermove', mv); sv.removeEventListener('pointerup', up); };
      sv.addEventListener('pointermove', mv); sv.addEventListener('pointerup', up);
    });

    // גרירה על פס הגוון
    const hue = pop.querySelector('.cp-hue');
    const hueDrag = (e) => {
      const r = hue.getBoundingClientRect();
      h = clamp((e.clientX - r.left) / r.width, 0, 1) * 360;
      syncFromHsv(); emit();
    };
    hue.addEventListener('pointerdown', (e) => {
      hue.setPointerCapture(e.pointerId); hueDrag(e);
      const mv = (ev) => hueDrag(ev);
      const up = () => { hue.removeEventListener('pointermove', mv); hue.removeEventListener('pointerup', up); };
      hue.addEventListener('pointermove', mv); hue.addEventListener('pointerup', up);
    });

    // שדה HEX
    const hexInput = pop.querySelector('.cp-hex');
    hexInput.addEventListener('input', () => {
      let val = hexInput.value.trim();
      if (!val.startsWith('#')) val = '#' + val;
      if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(val)) {
        hex = val;
        const hsv = rgbToHsv(...Object.values(hexToRgb(val)));
        h = hsv.h; s = hsv.s; v = hsv.v;
        swatch.style.background = hex;
        const pure = hsvToRgb(h, 1, 1);
        pop.querySelector('.cp-sv').style.background = `rgb(${pure.r},${pure.g},${pure.b})`;
        pop.querySelector('.cp-sv-thumb').style.left = `${s * 100}%`;
        pop.querySelector('.cp-sv-thumb').style.top = `${(1 - v) * 100}%`;
        pop.querySelector('.cp-sv-thumb').style.background = hex;
        pop.querySelector('.cp-hue-thumb').style.left = `${(h / 360) * 100}%`;
        pop.querySelector('.cp-preview').style.background = hex;
        emit();
      }
    });

    pop.addEventListener('pointerdown', (e) => e.stopPropagation());
    document.body.appendChild(pop);
    updatePop();
    position();
  }

  function position() {
    const r = swatch.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    let left = r.left;
    let top = r.bottom + 6;
    if (left + pr.width > window.innerWidth - 8) left = window.innerWidth - pr.width - 8;
    if (left < 8) left = 8;
    if (top + pr.height > window.innerHeight - 8) top = r.top - pr.height - 6;
    pop.style.left = `${Math.max(8, left)}px`;
    pop.style.top = `${Math.max(8, top)}px`;
  }

  function close() {
    if (!pop) return;
    pop.remove(); pop = null;
    if (openPop === api) openPop = null;
    document.removeEventListener('pointerdown', onDocDown, true);
    document.removeEventListener('keydown', onKey, true);
    swatch.classList.remove('open');
  }
  function onDocDown(e) {
    if (pop && !pop.contains(e.target) && e.target !== swatch) close();
  }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }

  function toggle() {
    if (pop) { close(); return; }
    if (openPop) openPop.close();
    openPop = api;
    buildPop();
    swatch.classList.add('open');
    document.addEventListener('pointerdown', onDocDown, true);
    document.addEventListener('keydown', onKey, true);
  }

  swatch.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });

  const api = {
    el: swatch,
    close,
    get value() { return hex; },
    set value(val) {
      hex = val;
      const hsv = rgbToHsv(...Object.values(hexToRgb(val)));
      h = hsv.h; s = hsv.s; v = hsv.v;
      swatch.style.background = hex;
      if (pop) updatePop();
    },
  };
  return api;
}
