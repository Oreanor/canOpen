// Icons for buttons and the themed tooltips that replace the browser's own.

const PATHS = {
  folder: 'M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2h8.5A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z',
  full: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  done: 'M5 12.5l4.5 4.5L19 7',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  save: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  unpack: 'M3 7h18v4H3zM5 11v9h14v-9M10 15h4',
  files: 'M7 3h7l5 5v13H7zM14 3v5h5M3 7v14h12',
  sort: 'M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4',
  tiles: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  open: 'M13 3H6v18h12V8zM13 3v5h5M12 11v6M9 14l3-3 3 3',
  up: 'M12 19V5M6 11l6-6 6 6',
  rename: 'M4 20h16M7 16v-3l9-9 3 3-9 9z',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  move: 'M4 12h15M13 6l6 6-6 6',
  pack: 'M4 4h16v4H4zM5 8v12h14V8M12 11v6M10 13h4M10 15h4',
  newFolder: 'M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2h8.5A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5zM12 11v6M9 14h6',
  newText: 'M13 3H6v18h12V8zM13 3v5h5M9 13h6M9 17h6',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9.5h.01',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM3 12h18M12 3c3.2 3.6 3.2 14.4 0 18M12 3c-3.2 3.6-3.2 14.4 0 18',
  theme: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 3v18',
  texture: 'M4 4h16v16H4zM4 12h16M12 4v16',
  windows: 'M4 5l7-1v7H4zM13 4l7-1v8h-7zM4 13h7v7l-7-1zM13 13h7v8l-7-1z',
};
const NS = 'http://www.w3.org/2000/svg';

/** An inline SVG icon in the colour of the text. */
export function icon(name) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'i');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', PATHS[name] ?? '');
  if (name === 'theme') { // the dark half
    const half = document.createElementNS(NS, 'path');
    half.setAttribute('d', 'M12 3a9 9 0 0 1 0 18z');
    half.setAttribute('class', 'fill');
    svg.append(half);
  }
  svg.append(p);
  return svg;
}

/** Puts an icon and a text into a button. */
export function label(b, name, text) {
  const kids = [icon(name)];
  if (text) kids.push(Object.assign(document.createElement('span'), { textContent: text }));
  b.replaceChildren(...kids);
  b.classList.toggle('only', !text);
}

/** Buttons of the static markup: <button data-icon="folder">Text</button>. */
export function decorate(root = document) {
  for (const b of root.querySelectorAll('[data-icon]')) {
    const text = b.textContent.trim();
    if (b.firstElementChild?.matches('svg.i')) continue;
    b.prepend(icon(b.dataset.icon));
    b.classList.toggle('only', !text);
  }
}

// ---- tooltips ----
// Every title becomes a themed popup; a shortcut at the end, "(Ctrl+E)", gets its own key caps.

const KEY = /^(Ctrl|Shift|Alt|Esc|Enter|Del|Backspace|Tab|Home|End|Numpad|PgUp|PgDn|F\d|[A-Z0-9]$|[\[\]←→↑↓]|Space|Пробел|Пробіл|Leertaste|Espace|Espacio|Spazio|Espaço|Spatie|Spacja|Mezerník|Mellanslag|Entf|Suppr|Supr|Canc|Elimina)/;
const keysOf = s => {
  const m = /^(.*?)\s*\(([^()]{1,30})\)$/.exec(s);
  if (m && KEY.test(m[2].trim())) return [m[1], m[2].trim()];
  if (s.length <= 24 && s.split(/[+,]\s*|\s+/).every(p => !p || KEY.test(p))) return ['', s];
  return [s, ''];
};

const tip = Object.assign(document.createElement('div'), { id: 'tip', role: 'tooltip', hidden: true });
let target = null, timer = 0;
function show() {
  if (!target?.isConnected) return hide();
  const [text, keys] = keysOf(target.dataset.tip);
  tip.replaceChildren();
  if (text) tip.append(Object.assign(document.createElement('span'), { textContent: text }));
  if (keys) tip.append(...keys.split(/(\s*(?:,|\s(?:\S{1,5})\s)\s*)/).map((k, i) => i % 2
    ? document.createTextNode(k)
    : Object.assign(document.createElement('kbd'), { textContent: k.trim() })));
  tip.hidden = false;
  const r = target.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
  let x = r.left + r.width / 2 - w / 2, y = r.bottom + 8;
  if (y + h > innerHeight - 4) y = r.top - h - 8;
  x = Math.max(6, Math.min(innerWidth - w - 6, x));
  tip.style.left = x + 'px';
  tip.style.top = Math.max(6, y) + 'px';
}
function hide() { clearTimeout(timer); tip.hidden = true; target = null; }

addEventListener('pointerover', e => {
  const el = e.target.closest?.('[title], [data-tip]');
  if (el === target) return;
  hide();
  if (!el || el.closest('#tip')) return;
  if (el.hasAttribute('title')) {
    const t = el.getAttribute('title');
    el.removeAttribute('title'); // no second, native tooltip
    if (t) el.dataset.tip = t; else delete el.dataset.tip;
  }
  if (!el.dataset.tip) return;
  target = el;
  timer = setTimeout(show, tip.dataset.warm ? 80 : 450);
}, true);
addEventListener('pointerout', e => {
  if (target && !target.contains(e.relatedTarget)) {
    const was = !tip.hidden;
    hide();
    // Moving along a toolbar shows the next tooltip at once
    if (was) { tip.dataset.warm = '1'; clearTimeout(tip.cool); tip.cool = setTimeout(() => delete tip.dataset.warm, 600); }
  }
}, true);
for (const ev of ['pointerdown', 'keydown', 'wheel', 'blur']) addEventListener(ev, hide, true);
addEventListener('DOMContentLoaded', () => document.body.append(tip));
if (document.body) document.body.append(tip);
