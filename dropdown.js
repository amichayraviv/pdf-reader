// dropdown מותאם ומודרני — מחליף את <select> המובנה כדי שגם הרשימה
// הנפתחת תהיה מעוצבת (למובנה אין שליטת CSS על ה-popup).

let openMenu = null;

export function closeDropdowns() {
  if (openMenu) openMenu.close();
}

export function createDropdown({ options, value, onChange, minWidth, optionFont }) {
  const opts = options.map((o) => (typeof o === 'object' ? o : { value: o, label: String(o) }));
  let current = value;

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'dd';
  if (minWidth) trigger.style.minWidth = minWidth + 'px';

  const labelSpan = document.createElement('span');
  labelSpan.className = 'dd-label';
  const chev = document.createElement('span');
  chev.className = 'dd-chev';
  chev.innerHTML = "<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'><polyline points='6 9 12 15 18 9'/></svg>";
  trigger.append(labelSpan, chev); // RTL: התווית מימין, החץ משמאל

  const labelFor = (v) => opts.find((o) => o.value == v)?.label ?? String(v);
  function syncLabel() {
    labelSpan.textContent = labelFor(current);
    if (optionFont) labelSpan.style.fontFamily = current;
  }
  syncLabel();

  let menu = null;

  function buildMenu() {
    menu = document.createElement('div');
    menu.className = 'dd-menu';
    for (const o of opts) {
      const item = document.createElement('div');
      item.className = 'dd-opt' + (o.value == current ? ' selected' : '');
      item.textContent = o.label;
      if (optionFont) item.style.fontFamily = o.value;
      item.addEventListener('click', () => pick(o.value));
      menu.appendChild(item);
    }
    menu.addEventListener('pointerdown', (e) => e.stopPropagation());
    document.body.appendChild(menu);
    menu.style.minWidth = trigger.offsetWidth + 'px';
    position();
    menu.querySelector('.dd-opt.selected')?.scrollIntoView({ block: 'nearest' });
  }

  function position() {
    const r = trigger.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    let left = r.right - mr.width; // יישור לקצה הימני (RTL)
    let top = r.bottom + 4;
    if (left < 6) left = 6;
    if (left + mr.width > window.innerWidth - 6) left = window.innerWidth - mr.width - 6;
    if (top + mr.height > window.innerHeight - 6) top = r.top - mr.height - 4;
    menu.style.left = Math.max(6, left) + 'px';
    menu.style.top = Math.max(6, top) + 'px';
  }

  function pick(v) { current = v; syncLabel(); close(); onChange && onChange(v); }

  function close() {
    if (!menu) return;
    menu.remove(); menu = null;
    if (openMenu === api) openMenu = null;
    document.removeEventListener('pointerdown', onDoc, true);
    document.removeEventListener('keydown', onKey, true);
    trigger.classList.remove('open');
  }
  function onDoc(e) {
    if (menu && !menu.contains(e.target) && !trigger.contains(e.target)) close();
  }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }

  function toggle() {
    if (menu) { close(); return; }
    if (openMenu) openMenu.close();
    openMenu = api;
    buildMenu();
    trigger.classList.add('open');
    document.addEventListener('pointerdown', onDoc, true);
    document.addEventListener('keydown', onKey, true);
  }
  trigger.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });

  const api = {
    el: trigger,
    close,
    get value() { return current; },
    set value(v) { current = v; syncLabel(); },
  };
  return api;
}
