// Shared parts of the editors: talking to the host, dialogs, the save window, background jobs, undo.

import { t } from '../t.js';

const host = chrome.webview;
let nextId = 1;
const waiting = new Map();

host.addEventListener('message', ({ data: m }) => {
  if (m.t === 'progress') waiting.get(String(m.id))?.progress?.(m.p);
  else if (m.t === 'reply') {
    const w = waiting.get(String(m.id));
    if (!w) return;
    waiting.delete(String(m.id));
    if (m.ok) w.done(m.v);
    else w.failed(Object.assign(new Error(m.error || t('ошибка')), { log: m.log, cancelled: !!m.cancelled }));
  }
});

/** Asks the host to do something. The promise has .cancel() for long jobs. */
export function call(fn, a = {}, progress) {
  const id = String(nextId++);
  const p = new Promise((done, failed) => waiting.set(id, { done, failed, progress }));
  host.postMessage({ t: 'call', id, fn, a });
  p.cancel = () => host.postMessage({ t: 'cancel', id });
  return p;
}

/** Sends a blob to the host; it lands in the temporary folder under the returned id. */
export async function upload(blob) {
  const id = crypto.randomUUID().replaceAll('-', '');
  // no type on the body: a plain POST, without a preflight request
  const r = await fetch('https://media.example/put?id=' + id, { method: 'POST', body: new Blob([blob]) });
  if (!r.ok) throw new Error(t('не получилось передать файл'));
  return id;
}

let caps = null;
export const capabilities = () => caps ??= call('caps').catch(() => ({ ffmpeg: false, enc: [] }));

export const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k.startsWith('data-')) e.setAttribute(k, v);
    else e[k] = v;
  }
  e.append(...kids.flat().filter(x => x != null && x !== false));
  return e;
};

/** A toolbar button that does not keep the focus, so the keys keep going to the editor. */
export const button = (label, title, f, className = '') =>
  el('button', { textContent: label, title, className, onclick: e => { e.currentTarget.blur(); f(); } });

export const toast = text => window.dispatchEvent(new CustomEvent('glb-toast', { detail: text }));

export function fmt(t, ms = true) {
  if (!isFinite(t)) return '';
  const sign = t < 0 ? '-' : '';
  t = Math.abs(t);
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60;
  const sec = ms ? s.toFixed(3).padStart(6, '0') : String(Math.floor(s)).padStart(2, '0');
  return sign + (h ? `${h}:${String(m).padStart(2, '0')}:` : `${m}:`) + sec;
}
/** "1:02.5", "62.5", "1:02:03" → seconds, or NaN. */
export function parseTime(s) {
  const parts = String(s).trim().replace(',', '.').split(':');
  if (!parts.length || parts.some(p => p === '' || isNaN(+p))) return NaN;
  return parts.reduce((acc, p) => acc * 60 + +p, 0);
}

// ---- dialogs ----

let layer = null;
/** A modal card. `buttons` are [label, value, main?]; Enter takes the main one, Esc the last one. Resolves with the value. */
export function dialog(title, body, buttons, { wide = false, onOpen } = {}) {
  return new Promise(resolve => {
    const prev = document.activeElement;
    const close = v => { layer?.remove(); layer = null; window.removeEventListener('keydown', keys, true); prev?.focus?.({ preventScroll: true }); resolve(v); };
    const row = el('div', { className: 'actions' });
    let main = null;
    for (const [label, value, isMain] of buttons) {
      if (label === '|') { row.append(el('span', { className: 'grow' })); continue; }
      const b = el('button', { textContent: label, className: isMain ? 'main' : '', onclick: () => close(typeof value === 'function' ? value() : value) });
      if (isMain) main = b;
      row.append(b);
    }
    const cancelValue = buttons.at(-1)[1];
    const keys = e => {
      if (e.code === 'Escape') { e.preventDefault(); e.stopPropagation(); close(typeof cancelValue === 'function' ? cancelValue() : cancelValue); }
      else if ((e.code === 'Enter' || e.code === 'NumpadEnter') && main && !main.disabled && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON') {
        e.preventDefault(); e.stopPropagation(); main.click();
      } else e.stopPropagation(); // the viewer must not react to typing in the dialog
    };
    layer?.remove();
    layer = el('section', { className: 'modal' }, el('div', { className: 'card' + (wide ? ' wide' : '') }, el('h2', { textContent: title }), body, row));
    layer.addEventListener('pointerdown', e => { if (e.target === layer) close(typeof cancelValue === 'function' ? cancelValue() : cancelValue); });
    document.body.append(layer);
    window.addEventListener('keydown', keys, true);
    (layer.querySelector('input:not([type=checkbox]):not([type=radio]), select') ?? main)?.focus();
    onOpen?.(layer, main);
  });
}

export const ask = (title, text, buttons) => dialog(title, el('p', { textContent: text }), buttons);

/** Asks what to do with unsaved edits: 'save', 'drop' or null (stay). */
export const askUnsaved = name => ask(t('Есть несохранённые правки'), t('Сохранить изменения в «{0}»?', name),
  [[t('Сохранить'), 'save', true], [t('Не сохранять'), 'drop'], ['|'], [t('Отмена'), null]]);

/** A labelled field. */
export const field = (label, ...control) => el('label', { className: 'field' }, el('span', { textContent: label }), ...control);

export function select(options, value, onchange) {
  const s = el('select', { onchange: () => onchange?.(s.value) });
  for (const o of options) {
    const [v, label, disabled] = Array.isArray(o) ? o : [o, o];
    s.append(el('option', { value: v, textContent: label, disabled: !!disabled }));
  }
  s.value = value;
  if (s.selectedOptions[0]?.disabled) s.value = [...s.options].find(o => !o.disabled)?.value ?? value;
  return s;
}

// ---- jobs ----

let jobBox = null;
/** Runs a long host call with a progress bar and a cancel button. Resolves with the result, null if cancelled. */
export async function job(title, start) {
  jobBox?.remove();
  const bar = el('i'), text = el('span', { textContent: title });
  const cancel = el('button', { textContent: t('Отмена') });
  jobBox = el('div', { className: 'job' }, text, el('b', {}, bar), cancel);
  document.body.append(jobBox);
  const p = start(v => { bar.style.width = Math.round(v * 100) + '%'; text.textContent = `${title} ${Math.round(v * 100)}%`; });
  cancel.onclick = () => p.cancel?.();
  try { return await p; }
  catch (e) {
    if (e.cancelled) { toast(t('Отменено')); return null; }
    throw e;
  } finally { jobBox?.remove(); jobBox = null; }
}

/** Shows an error of a host call with the tail of ffmpeg's log under a spoiler. */
export function showError(e, what = t('Не получилось')) {
  console.error(e);
  const body = el('div', {}, el('p', { textContent: e.message }));
  if (e.log) body.append(el('details', {}, el('summary', { textContent: t('Подробности') }), el('pre', { textContent: e.log })));
  return dialog(what, body, [[t('Закрыть'), null, true]]);
}

// ---- undo ----

/** Undo and redo of plain-data states. `get` returns the state, `set` puts one back. */
export class History {
  constructor(get, set, onChange) { this.get = get; this.set = set; this.onChange = onChange; this.back = []; this.ahead = []; this.saved = 0; }
  /** Call before every change. */
  push() {
    if (this.back.length < this.saved) this.saved = -1; // the saved state can no longer be reached
    this.back.push(structuredClone(this.get()));
    if (this.back.length > 200) { this.back.shift(); this.saved--; }
    this.ahead.length = 0;
    this.onChange?.();
  }
  undo() { return this.move(this.back, this.ahead); }
  redo() { return this.move(this.ahead, this.back); }
  move(from, to) {
    if (!from.length) return false;
    to.push(structuredClone(this.get()));
    this.set(from.pop());
    this.onChange?.();
    return true;
  }
  get dirty() { return this.back.length !== this.saved; }
  markSaved() { this.saved = this.back.length; this.onChange?.(); }
}

// ---- the save window ----

const remember = (kind, v) => { localStorage['save.' + kind] = JSON.stringify(v); };
const recall = kind => { try { return JSON.parse(localStorage['save.' + kind] ?? '{}'); } catch { return {}; } };

/**
 * The common "Сохранить" window.
 * spec: { kind, path (original), title, fields: [{ key, label, options: s => [[v, label, disabled]], def }],
 *         ext: s => extension for the chosen state, hint: s => text, check: s => error text or '', canReplace, suffix }
 * Resolves with { ...state, dir, name, replace, overwrite } or null.
 */
export async function saveDialog(spec) {
  const kept = recall(spec.kind);
  const s = {};
  for (const f of spec.fields) s[f.key] = kept[f.key] ?? f.def;
  const ext0 = spec.ext(s);
  const target = await call('target', { p: spec.path, ext: ext0, suffix: spec.suffix ?? t(' (правка)') });
  const canReplace = spec.canReplace !== false && !target.archive;
  let dir = target.dir, where = 'near';
  const name = el('input', { type: 'text', value: target.name, spellcheck: false });
  const dirText = el('small', { className: 'dir', textContent: dir });
  const hint = el('p', { className: 'hint' });
  const controls = el('div', { className: 'fields' });
  const original = spec.path.split('\\').pop();
  const stem = n => n.includes('.') ? n.slice(0, n.lastIndexOf('.')) : n;
  let lastExt = ext0, auto = target.name; // auto: the name as offered, until the user types their own

  const whereRow = el('div', { className: 'where' });
  const radio = (v, label, disabled) => {
    const r = el('input', { type: 'radio', name: 'where', value: v, checked: v === where, disabled });
    r.onchange = () => setWhere(v);
    return el('label', { className: disabled ? 'off' : '' }, r, label);
  };
  async function setWhere(v) {
    if (v === 'pick') {
      const p = await call('pickFolder');
      if (p) { dir = p; where = 'pick'; } else where = where === 'pick' ? 'pick' : 'near';
    } else if (v === 'near') { dir = target.dir; where = 'near'; }
    else where = 'replace';
    if (where === 'replace') name.value = stem(original) + '.' + spec.ext(s);
    else if (name.value === stem(original) + '.' + spec.ext(s) && where !== 'replace') name.value = target.name.replace(/\.[^.]+$/, '.' + spec.ext(s));
    name.disabled = where === 'replace';
    for (const r of whereRow.querySelectorAll('input')) r.checked = r.value === where;
    dirText.textContent = where === 'replace' ? t('Оригинал уйдёт в Корзину') : dir;
  }
  whereRow.append(radio('near', t('Рядом с оригиналом')), radio('pick', t('Выбрать папку…')), radio('replace', t('Заменить оригинал'), !canReplace));

  let ok = null;
  const render = () => {
    controls.replaceChildren();
    for (const f of spec.fields) {
      if (f.visible && !f.visible(s)) continue;
      const opts = f.options(s);
      const control = select(opts, s[f.key], v => { s[f.key] = isNaN(+v) || v === '' ? v : +v; render(); });
      s[f.key] = isNaN(+control.value) || control.value === '' ? control.value : +control.value;
      controls.append(field(f.label, control));
    }
    const ext = spec.ext(s);
    if (ext !== lastExt) {
      const untouched = name.value === auto;
      name.value = auto = name.value.replace(/\.[^.]*$/, '') + '.' + ext;
      lastExt = ext;
      // A name nobody typed was free for the old extension: ask again for one free with the new one
      if (untouched && where !== 'replace') call('target', { p: spec.path, ext, suffix: spec.suffix ?? t(' (правка)') })
        .then(r => { if (name.value === auto && lastExt === ext) name.value = auto = r.name; }, () => {});
    }
    const problem = spec.check?.(s) ?? '';
    hint.textContent = problem || spec.hint?.(s) || '';
    hint.classList.toggle('bad', !!problem);
    if (ok) ok.disabled = !!problem;
  };
  render();

  const body = el('div', { className: 'save' }, controls, field(t('Куда'), whereRow), dirText, field(t('Имя файла'), name), hint);
  for (;;) {
    const go = await dialog(spec.title ?? t('Сохранить'), body, [[t('Сохранить'), true, true], ['|'], [t('Отмена'), false]], { onOpen: (_, b) => { ok = b; render(); } });
    if (!go) return null;
    const result = { ...s, dir, name: name.value.trim(), replace: where === 'replace', overwrite: false, p: spec.path };
    if (!result.name) continue;
    if (!result.replace && await call('exists', { dir, name: result.name })) {
      const again = await ask(t('Файл уже есть'), t('«{0}» уже есть в этой папке. Заменить его? Старый уйдёт в Корзину.', result.name), [[t('Заменить'), true, true], ['|'], [t('Назад'), false]]);
      if (!again) continue;
      result.overwrite = true;
    }
    const keep = {};
    for (const f of spec.fields) keep[f.key] = s[f.key];
    remember(spec.kind, keep);
    return result;
  }
}
