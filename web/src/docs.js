// Documents: PDF, docx, tables and text. Each library is a chunk of its own, so a text file does not wait for pdf.js.
import { t, lang } from './t.js';

const TEXT_LIMIT = 2 << 20, ROWS = 3000, COLS = 200;

/** Shows a document in `box`. Returns { close, zoom } when it has them. `stale()` says the user has moved on. */
export async function open(kind, url, ext, box, info, stale) {
  if (kind === 'pdf') return openPdf(url, box, info, stale);
  if (kind === 'text') return openText(url, ext, box, info, stale);
  const [data, lib] = await Promise.all([(await fetch(url)).arrayBuffer(), kind === 'doc' ? import('docx-preview') : import('./xlsx.js')]);
  if (stale()) return;
  return kind === 'doc' ? openDocx(lib, data, box) : openSheet(lib, data, ext, box, info);
}

const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};

// ---- text ----

/** Reads at most `limit` bytes, so a gigabyte log does not choke the window. */
async function readStart(url, limit) {
  const r = (await fetch(url)).body.getReader();
  const parts = [];
  let size = 0, more = false;
  for (; ;) {
    const { done, value } = await r.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    if (size >= limit) { more = true; r.cancel(); break; }
  }
  return { bytes: new Uint8Array(await new Blob(parts).arrayBuffer()), more };
}

function decode(b) {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b, { stream: true }); } // stream: the tail may be cut mid-letter
  catch { return new TextDecoder('windows-1251').decode(b); }
}

async function openText(url, ext, box, info, stale) {
  const { bytes, more } = await readStart(url, TEXT_LIMIT);
  if (stale()) return;
  let text = decode(bytes);
  if (ext === 'json' && !more && !text.trim().includes('\n'))
    try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { }
  box.replaceChildren(el('pre', { textContent: text }));
  if (more) box.append(el('p', { className: 'note', textContent: t('Файл большой, показано только начало.') }));
  info(more ? t('начало файла') : t('строк: {0}', text.split('\n').length.toLocaleString(lang())));
}

// ---- PDF ----

const base = new URL('libs/pdf/', location.href).href;
let pdfjs;
const loadPdf = async url => {
  pdfjs ??= await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.js';
  return pdfjs.getDocument({
    url, cMapUrl: base + 'cmaps/', standardFontDataUrl: base + 'standard_fonts/', wasmUrl: base + 'wasm/', iccUrl: base + 'iccs/',
    isEvalSupported: false,
  });
};

async function openPdf(url, box, info, stale) {
  const task = await loadPdf(url);
  const pdf = await task.promise;
  const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
  if (stale()) { task.destroy(); return; }

  let zoom = 1;
  const fitWidth = () => Math.min(box.clientWidth - 128, 1000);
  const pages = Array.from({ length: pdf.numPages }, (_, i) => ({ n: i + 1, w: first.width, h: first.height, box: el('div', { className: 'page' }) }));
  const byBox = new Map(pages.map(p => [p.box, p]));
  const layout = p => {
    const scale = fitWidth() * zoom / first.width;
    p.scale = scale;
    p.box.style.width = p.w * scale + 'px';
    p.box.style.height = p.h * scale + 'px';
    p.box.style.setProperty('--total-scale-factor', scale);
  };
  pages.forEach(layout);
  box.replaceChildren(...pages.map(p => p.box));

  async function draw(p) {
    p.wanted = true;
    if (p.drawn === p.scale || p.busy) return;
    p.busy = true;
    try {
      const page = await pdf.getPage(p.n);
      const own = page.getViewport({ scale: 1 });
      if (own.width !== p.w || own.height !== p.h) { p.w = own.width; p.h = own.height; layout(p); }
      const scale = p.scale, viewport = page.getViewport({ scale });
      const sharp = Math.min(devicePixelRatio, Math.sqrt(3e7 / (viewport.width * viewport.height))); // keeps huge zoom affordable
      const canvas = el('canvas', { width: Math.floor(viewport.width * sharp), height: Math.floor(viewport.height * sharp) });
      await page.render({ canvas, viewport, transform: [sharp, 0, 0, sharp, 0, 0] }).promise;
      const layer = el('div', { className: 'textLayer' });
      p.box.replaceChildren(canvas, layer);
      p.drawn = scale;
      await new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport }).render();
    } catch (e) { if (!stale()) console.warn('page', p.n, e); p.drawn = p.scale; }
    p.busy = false;
    if (!p.wanted) clear(p); else if (p.drawn !== p.scale) draw(p);
  }
  const clear = p => { p.box.replaceChildren(); p.drawn = 0; };
  const near = new IntersectionObserver(es => es.forEach(e => {
    const p = byBox.get(e.target);
    if (e.isIntersecting) draw(p);
    else { p.wanted = false; if (!p.busy) clear(p); }
  }), { root: box, rootMargin: '800px' });
  pages.forEach(p => near.observe(p.box));

  const current = () => {
    const middle = box.scrollTop + box.clientHeight / 2;
    let lo = 0, hi = pages.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (pages[m].box.offsetTop <= middle) lo = m; else hi = m - 1; }
    return lo;
  };
  const tell = () => info(t('стр. {0} из {1}', current() + 1, pages.length));
  box.addEventListener('scroll', tell);
  tell();

  let timer;
  const relayout = () => {
    const at = box.scrollTop / box.scrollHeight;
    pages.forEach(layout);
    box.scrollTop = at * box.scrollHeight;
    clearTimeout(timer); // the old picture is stretched until zooming stops
    timer = setTimeout(() => pages.forEach(p => p.wanted && draw(p)), 150);
  };
  addEventListener('resize', relayout);
  return {
    zoom(k) { zoom = k ? Math.max(0.3, Math.min(6, zoom * k)) : 1; relayout(); },
    close() {
      clearTimeout(timer);
      near.disconnect();
      box.removeEventListener('scroll', tell);
      removeEventListener('resize', relayout);
      task.destroy();
    },
  };
}

// ---- office ----

async function openDocx({ renderAsync }, data, box) {
  const inner = el('div');
  await renderAsync(data, inner, null, { ignoreLastRenderedPageBreak: false, useBase64URL: true, renderAltChunks: false });
  box.replaceChildren(inner);
}

function openSheet(XLSX, data, ext, box, info) {
  const text = ext === 'csv' || ext === 'tsv';
  const book = text
    ? XLSX.read(decode(new Uint8Array(data)).replace(/^﻿/, ''), { type: 'string', raw: true, sheetRows: ROWS + 1 })
    : XLSX.read(data, { sheetRows: ROWS + 1, dateNF: 'dd.mm.yyyy' });
  const names = book.SheetNames.filter((_, i) => !book.Workbook?.Sheets?.[i]?.Hidden);
  const view = el('div'), tabs = el('nav');
  const pick = name => {
    for (const b of tabs.children) b.classList.toggle('on', b.textContent === name);
    view.replaceChildren(...sheetTable(XLSX, book.Sheets[name], info));
  };
  for (const n of names) tabs.append(el('button', { textContent: n, tabIndex: -1, onclick: e => { pick(n); e.target.blur(); } }));
  box.replaceChildren(...(names.length > 1 ? [tabs] : []), view);
  if (names.length) pick(names[0]);
}

function sheetTable(XLSX, ws, info) {
  if (!ws['!ref']) { info(t('пусто')); return [el('p', { className: 'note', textContent: t('Лист пустой.') })]; }
  const full = XLSX.utils.decode_range(ws['!fullref'] ?? ws['!ref']), { s, e } = XLSX.utils.decode_range(ws['!ref']);
  const lastRow = Math.min(e.r, s.r + ROWS - 1), lastCol = Math.min(e.c, s.c + COLS - 1);
  const spans = new Map(), covered = new Set();
  for (const m of ws['!merges'] ?? []) {
    spans.set(m.s.r + ',' + m.s.c, m);
    for (let r = m.s.r; r <= Math.min(m.e.r, lastRow); r++) for (let c = m.s.c; c <= Math.min(m.e.c, lastCol); c++)
      if (r !== m.s.r || c !== m.s.c) covered.add(r + ',' + c);
  }
  const table = el('table', { className: 'sheet' });
  const head = el('tr', {}, el('th'));
  for (let c = s.c; c <= lastCol; c++) head.append(el('th', { textContent: XLSX.utils.encode_col(c) }));
  table.append(head);
  for (let r = s.r; r <= lastRow; r++) {
    const tr = el('tr', {}, el('th', { textContent: r + 1 }));
    for (let c = s.c; c <= lastCol; c++) {
      const at = r + ',' + c;
      if (covered.has(at)) continue;
      const cell = ws[XLSX.utils.encode_cell({ r, c })], m = spans.get(at);
      const value = cell ? cell.w ?? String(cell.v ?? '') : '';
      const td = el('td', { textContent: value, className: cell?.t === 'n' ? 'n' : '' });
      if (value.length > 50) td.title = value;
      if (m) { td.rowSpan = Math.min(m.e.r, lastRow) - m.s.r + 1; td.colSpan = Math.min(m.e.c, lastCol) - m.s.c + 1; }
      tr.append(td);
    }
    table.append(tr);
  }
  const rows = full.e.r - full.s.r + 1;
  info(t('строк: {0}', rows.toLocaleString(lang())));
  const cut = full.e.r > lastRow || e.c > lastCol;
  return cut ? [table, el('p', { className: 'note', textContent: t('Таблица большая, показаны первые {0} строк и {1} столбцов.', ROWS, COLS) })] : [table];
}

// ---- thumbnails ----

export async function thumb(kind, url) {
  if (kind === 'pdf') {
    const task = await loadPdf(url);
    try {
      const page = await (await task.promise).getPage(1);
      const one = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 320 / Math.max(one.width, one.height) });
      const canvas = el('canvas', { width: Math.ceil(viewport.width), height: Math.ceil(viewport.height) });
      await page.render({ canvas, viewport }).promise;
      const copy = new OffscreenCanvas(canvas.width, canvas.height);
      copy.getContext('2d').drawImage(canvas, 0, 0);
      return copy;
    } finally { task.destroy(); }
  }
  const text = decode((await readStart(url, 3000)).bytes);
  const c = new OffscreenCanvas(240, 300), g = c.getContext('2d');
  g.fillStyle = '#f4f4f1';
  g.fillRect(0, 0, 240, 300);
  g.fillStyle = '#33363d';
  g.font = '11px Consolas, monospace';
  text.split(/\r?\n/).slice(0, 20).forEach((line, i) => g.fillText(line.replaceAll('\t', '  ').slice(0, 60), 12, 22 + i * 14));
  return c;
}
