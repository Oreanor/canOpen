// Picture editor: turn, flip, crop with a frame, change size; ImageMagick on the host does the real work.
import { t } from '../t.js';
import { call, el, History, saveDialog, job, showError, toast, dialog, field, select } from './common.js';

const PREVIEW = 4096;
const RATIOS = [['free', t('Свободно')], ['orig', t('Исходные')], ['1', '1:1'], ['1.3333', '4:3'], ['1.5', '3:2'], ['1.7778', '16:9'], ['0.5625', '9:16'], ['0.75', '3:4']];
const FORMATS = [['jpg', 'JPG'], ['png', 'PNG'], ['webp', 'WebP'], ['avif', 'AVIF'], ['bmp', 'BMP'], ['tif', 'TIFF'], ['ico', t('ICO (иконка)')], ['gif', 'GIF']];
const FORMAT_OF = { jpg: 'jpg', jpeg: 'jpg', jpe: 'jpg', jfif: 'jpg', png: 'png', apng: 'png', webp: 'webp', avif: 'avif', bmp: 'bmp', dib: 'bmp', tif: 'tif', tiff: 'tif', ico: 'ico', gif: 'gif' };

export async function imageEditor(ctx) {
  const img = ctx.image, path = ctx.file.p;
  const W0 = img.naturalWidth, H0 = img.naturalHeight;
  if (!W0 || !H0) throw new Error(t('Картинка ещё не загрузилась'));
  const ext = path.split('.').pop().toLowerCase();
  const own = FORMAT_OF[ext];

  // A copy to draw from, not bigger than the screen needs
  const k0 = Math.min(1, PREVIEW / Math.max(W0, H0));
  const base = el('canvas', { width: Math.max(1, Math.round(W0 * k0)), height: Math.max(1, Math.round(H0 * k0)) });
  base.getContext('2d').drawImage(img, 0, 0, base.width, base.height);

  let state = { ops: [] };
  const history = new History(() => state, s => { state = s; changed(); }, () => ctx.dirty(history.dirty));

  const view = el('canvas', { className: 'edcanvas' + (img.classList.contains('opaque') ? '' : ' checker') });
  const box = el('div', { className: 'edimage' }, view);
  const sizeText = el('span', { className: 'dim' });
  const btn = (label, title, f, cls = '') => el('button', { textContent: label, title, className: cls, onclick: e => { e.currentTarget.blur(); f(); } });
  const undoBtn = btn('↶', t('Отменить (Ctrl+Z)'), () => history.undo()), redoBtn = btn('↷', t('Вернуть (Ctrl+Y)'), () => history.redo());
  const main = el('div', { className: 'tools' },
    btn('⟲', t('Повернуть влево ( [ )'), () => op({ t: 'rot', v: -90 })), btn('⟳', t('Повернуть вправо ( ] )'), () => op({ t: 'rot', v: 90 })),
    btn('⇋', t('Отразить слева направо'), () => op({ t: 'flip', v: 'h' })), btn('⇵', t('Отразить сверху вниз'), () => op({ t: 'flip', v: 'v' })),
    el('span', { className: 'sep' }),
    btn(t('Кадрировать'), t('Рамка: тянуть углы и стороны, Enter применить (C)'), () => startCrop()),
    btn(t('Размер…'), t('Изменить размер в пикселях или процентах'), () => resizeDialog()),
    undoBtn, redoBtn, sizeText,
    el('span', { className: 'grow' }),
    btn(t('Копировать'), t('Картинку с правками в буфер обмена (Ctrl+C)'), () => copy()),
    btn(t('Сохранить…'), 'Ctrl+S', () => save(), 'main'));
  const ratio = select(RATIOS, localStorage.cropRatio ?? 'free', v => { localStorage.cropRatio = v; fitRatio(); });
  const cw = el('input', { type: 'number', min: 1, className: 'px' }), ch = el('input', { type: 'number', min: 1, className: 'px' });
  const cropBar = el('div', { className: 'tools', hidden: true },
    el('span', { className: 'dim', textContent: t('Рамка') }), ratio, cw, el('span', { textContent: '×' }), ch,
    el('span', { className: 'grow' }),
    btn(t('Применить'), 'Enter', () => applyCrop(), 'main'), btn(t('Отмена'), 'Esc', () => endCrop()));
  const panel = el('div', { className: 'edpanel image' }, main, cropBar);
  img.hidden = true;
  ctx.stage.append(box, panel);

  // ---- picture after the edits ----
  let shown = { cv: base, w: W0, h: H0 };
  function render() {
    let cv = base, w = W0, h = H0;
    const fresh = (cw, ch) => el('canvas', { width: Math.max(1, Math.round(cw)), height: Math.max(1, Math.round(ch)) });
    for (const o of state.ops) {
      let next;
      if (o.t === 'rot') {
        next = fresh(cv.height, cv.width);
        const g = next.getContext('2d');
        g.translate(next.width / 2, next.height / 2);
        g.rotate(o.v * Math.PI / 180);
        g.drawImage(cv, -cv.width / 2, -cv.height / 2);
        [w, h] = [h, w];
      } else if (o.t === 'flip') {
        next = fresh(cv.width, cv.height);
        const g = next.getContext('2d');
        if (o.v === 'h') { g.translate(cv.width, 0); g.scale(-1, 1); } else { g.translate(0, cv.height); g.scale(1, -1); }
        g.drawImage(cv, 0, 0);
      } else if (o.t === 'crop') {
        const s = cv.width / w;
        next = fresh(o.w * s, o.h * s);
        next.getContext('2d').drawImage(cv, o.x * s, o.y * s, o.w * s, o.h * s, 0, 0, next.width, next.height);
        w = o.w; h = o.h;
      } else if (o.t === 'resize') {
        const pw = Math.min(o.w, PREVIEW, cv.width * o.w / w * 2);
        next = fresh(pw, pw * o.h / o.w);
        const g = next.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(cv, 0, 0, next.width, next.height);
        w = o.w; h = o.h;
      }
      cv = next;
    }
    shown = { cv, w, h };
    view.width = cv.width;
    view.height = cv.height;
    view.getContext('2d').drawImage(cv, 0, 0);
    sizeText.textContent = `${w}×${h}`;
    ctx.info(`${w}×${h}`);
  }
  function op(o) {
    if (cropping) endCrop();
    history.push();
    state.ops.push(o);
    changed();
  }
  function changed() {
    undoBtn.disabled = !history.back.length;
    redoBtn.disabled = !history.ahead.length;
    render();
  }

  // ---- crop frame ----
  let cropping = null; // { x, y, w, h } in pixels of the edited picture
  const frame = el('div', { className: 'cropframe', hidden: true }, ...['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map(d => el('i', { className: d, 'data-d': d })));
  box.append(frame);
  const aspect = () => ratio.value === 'free' ? null : ratio.value === 'orig' ? W0 / H0 : +ratio.value;
  function startCrop() {
    if (cropping) return;
    const { w, h } = shown;
    cropping = { x: 0, y: 0, w, h };
    fitRatio();
    cropBar.hidden = false;
    main.hidden = true;
    frame.hidden = false;
    placeFrame();
  }
  function endCrop() { cropping = null; cropBar.hidden = true; main.hidden = false; frame.hidden = true; }
  function applyCrop() {
    if (!cropping) return;
    const r = clampRect(cropping), { w, h } = shown;
    endCrop();
    if (r.x === 0 && r.y === 0 && r.w === w && r.h === h) return;
    op({ t: 'crop', x: r.x, y: r.y, w: r.w, h: r.h });
  }
  function clampRect(r) {
    const { w, h } = shown;
    const x = Math.round(Math.max(0, Math.min(w - 1, r.x))), y = Math.round(Math.max(0, Math.min(h - 1, r.y)));
    return { x, y, w: Math.round(Math.max(1, Math.min(w - x, r.w))), h: Math.round(Math.max(1, Math.min(h - y, r.h))) };
  }
  function fitRatio() {
    if (!cropping) return;
    const a = aspect(), { w, h } = shown;
    if (a) {
      let nw = cropping.w, nh = nw / a;
      if (nh > h) { nh = h; nw = nh * a; }
      if (nw > w) { nw = w; nh = nw / a; }
      const cx = cropping.x + cropping.w / 2, cy = cropping.y + cropping.h / 2;
      cropping = { x: Math.max(0, Math.min(w - nw, cx - nw / 2)), y: Math.max(0, Math.min(h - nh, cy - nh / 2)), w: nw, h: nh };
    }
    placeFrame();
  }
  function scale() { const r = view.getBoundingClientRect(); return { r, s: r.width / shown.w }; }
  function placeFrame() {
    if (!cropping) return;
    const { r, s } = scale(), b = box.getBoundingClientRect();
    Object.assign(frame.style, { left: r.left - b.left + cropping.x * s + 'px', top: r.top - b.top + cropping.y * s + 'px', width: cropping.w * s + 'px', height: cropping.h * s + 'px' });
    if (document.activeElement !== cw) cw.value = Math.round(cropping.w);
    if (document.activeElement !== ch) ch.value = Math.round(cropping.h);
  }
  let drag = null;
  box.addEventListener('pointerdown', e => {
    if (!cropping || e.button !== 0 || e.target.closest('.tools')) return;
    const { r, s } = scale();
    const px = (e.clientX - r.left) / s, py = (e.clientY - r.top) / s;
    const d = e.target.dataset?.d ?? (e.target === frame ? 'move' : 'new');
    drag = { d, px, py, start: { ...cropping } };
    if (d === 'new') { cropping = { x: px, y: py, w: 1, h: 1 }; drag = { d: 'se', px, py, start: { ...cropping } }; }
    box.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  box.addEventListener('pointermove', e => {
    if (!drag) return;
    const { r, s } = scale(), { w, h } = shown, a = aspect();
    const dx = (e.clientX - r.left) / s - drag.px, dy = (e.clientY - r.top) / s - drag.py;
    let { x, y, w: cw0, h: ch0 } = drag.start;
    if (drag.d === 'move') {
      x = Math.max(0, Math.min(w - cw0, x + dx)); y = Math.max(0, Math.min(h - ch0, y + dy));
      cropping = { x, y, w: cw0, h: ch0 };
    } else {
      let l = x, t = y, rr = x + cw0, bb = y + ch0;
      if (drag.d.includes('w')) l = Math.min(rr - 1, Math.max(0, l + dx));
      if (drag.d.includes('e')) rr = Math.max(l + 1, Math.min(w, rr + dx));
      if (drag.d.includes('n')) t = Math.min(bb - 1, Math.max(0, t + dy));
      if (drag.d.includes('s')) bb = Math.max(t + 1, Math.min(h, bb + dy));
      if (a) { // keep the proportions: the side that moved leads
        let nw = rr - l, nh = bb - t;
        if (drag.d === 'n' || drag.d === 's') nw = nh * a; else nh = nw / a;
        if (drag.d.includes('w')) l = rr - nw; else rr = l + nw;
        if (drag.d.includes('n')) t = bb - nh; else bb = t + nh;
        if (l < 0 || t < 0 || rr > w || bb > h) return;
      }
      cropping = { x: l, y: t, w: rr - l, h: bb - t };
    }
    placeFrame();
  });
  box.addEventListener('pointerup', () => { drag = null; });
  for (const input of [cw, ch]) {
    input.addEventListener('keydown', e => { e.stopPropagation(); if (e.code === 'Enter') { input.blur(); applyCrop(); } if (e.code === 'Escape') input.blur(); });
    input.addEventListener('change', () => {
      if (!cropping) return;
      const a = aspect();
      let nw = +cw.value || cropping.w, nh = +ch.value || cropping.h;
      if (a) { if (input === cw) nh = nw / a; else nw = nh * a; }
      cropping = { ...cropping, w: Math.min(nw, shown.w - cropping.x), h: Math.min(nh, shown.h - cropping.y) };
      placeFrame();
    });
  }
  const onResize = () => placeFrame();
  addEventListener('resize', onResize);

  // ---- size ----
  async function resizeDialog() {
    const { w, h } = shown;
    const mode = select([['px', t('Пиксели')], ['pct', t('Проценты')]], 'px');
    const iw = el('input', { type: 'number', min: 1, value: w }), ih = el('input', { type: 'number', min: 1, value: h });
    const lock = el('input', { type: 'checkbox', checked: true });
    const sync = from => {
      if (!lock.checked) return;
      if (mode.value === 'pct') { if (from === iw) ih.value = iw.value; else iw.value = ih.value; return; }
      if (from === iw) ih.value = Math.max(1, Math.round(+iw.value * h / w)); else iw.value = Math.max(1, Math.round(+ih.value * w / h));
    };
    iw.oninput = () => sync(iw); ih.oninput = () => sync(ih);
    mode.onchange = () => { if (mode.value === 'pct') { iw.value = ih.value = 100; } else { iw.value = w; ih.value = h; } };
    const body = el('div', {}, field(t('В чём'), mode), field(t('Ширина'), iw), field(t('Высота'), ih), el('label', { className: 'check' }, lock, t('Сохранять пропорции')));
    const r = await dialog(t('Размер картинки'), body, [[t('Применить'), () => ({ m: mode.value, w: +iw.value, h: +ih.value }), true], ['|'], [t('Отмена'), null]]);
    if (!r || !(r.w > 0) || !(r.h > 0)) return;
    const nw = Math.round(r.m === 'pct' ? w * r.w / 100 : r.w), nh = Math.round(r.m === 'pct' ? h * r.h / 100 : r.h);
    if (nw > 30000 || nh > 30000) return toast(t('Слишком большой размер'));
    if (nw !== w || nh !== h) op({ t: 'resize', w: Math.max(1, nw), h: Math.max(1, nh) });
  }

  // ---- out ----
  const onlyTurns = () => state.ops.every(o => o.t === 'rot' || o.t === 'flip');
  async function save() {
    if (cropping) applyCrop();
    const s = await saveDialog({
      kind: 'image', path, canReplace: ctx.file.k === 'image',
      fields: [
        { key: 'format', label: t('Формат'), def: own ?? 'png', options: () => FORMATS },
        { key: 'q', label: t('Качество'), def: 92, visible: s => ['jpg', 'webp', 'avif'].includes(s.format),
          options: () => [[100, '100'], [95, '95'], [92, '92'], [85, '85'], [75, '75'], [60, '60']] },
        { key: 'meta', label: t('Метаданные (EXIF)'), def: 'keep',
          options: () => [['keep', t('Сохранять')], ['nogps', t('Сохранять, но без геолокации')], ['strip', t('Убрать все')]] },
      ],
      ext: s => s.format,
      hint: s => s.format === 'jpg' && own === 'jpg' && onlyTurns() && s.meta === 'keep'
        ? t('Только поворот: пиксели не пересжимаются, меняется метка ориентации.')
        : s.format === 'ico' ? t('Иконка со всеми размерами от 16 до 256.') : '',
    });
    if (!s) return false;
    try {
      const r = await job(t('Сохраняю…'), () => call('imageSave', {
        p: path, ops: state.ops, format: s.format, q: s.q ?? 92, keepMeta: s.meta !== 'strip', stripGps: s.meta === 'nogps',
        dir: s.dir, name: s.name, replace: s.replace, overwrite: s.overwrite,
      }));
      if (!r) return false;
      history.markSaved();
      toast(r.note ?? t('Сохранено: {0}', r.path.split('\\').pop()));
      ctx.opened(r.path);
      return true;
    } catch (e) { showError(e, t('Не получилось сохранить')); return false; }
  }
  async function copy() {
    try { await call('imageCopy', { p: path, ops: state.ops }); toast(t('Картинка в буфере обмена')); }
    catch (e) { showError(e, t('Не получилось скопировать')); }
  }

  function keydown(e) {
    const ctrl = e.ctrlKey, k = e.code;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return 'native';
    if (ctrl && k === 'KeyZ' && !e.shiftKey) return history.undo(), true;
    if (ctrl && (k === 'KeyY' || (k === 'KeyZ' && e.shiftKey))) return history.redo(), true;
    if (ctrl && k === 'KeyC') return copy(), true;
    if (ctrl) return false;
    if (cropping) {
      if (k === 'Enter' || k === 'NumpadEnter') return applyCrop(), true;
      if (k === 'Escape') return endCrop(), true;
    }
    switch (k) {
      case 'BracketLeft': op({ t: 'rot', v: -90 }); return true;
      case 'BracketRight': op({ t: 'rot', v: 90 }); return true;
      case 'KeyC': startCrop(); return true;
    }
    return false;
  }

  changed();
  history.markSaved();
  return {
    keydown,
    dirty: () => history.dirty,
    save,
    close() { removeEventListener('resize', onResize); box.remove(); panel.remove(); img.hidden = false; },
  };
}
