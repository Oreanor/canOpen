// Video editor: cut, trim, split, copy and paste pieces, fades; saved by ffmpeg with or without re-encoding.
import { t } from '../t.js';
import { call, el, button, fmt, parseTime, History, saveDialog, job, showError, toast, capabilities } from './common.js';
import * as C from './clips.js';
import { Timeline } from './timeline.js';
import { audioSaveFields, audioExt, copyExt } from './audio.js';

let clipboard = null; // { clips, infos: Map(src → info) } shared by all video files of this window

const CODEC_NAMES = { h264: 'H.264', h265: 'H.265', vp9: 'VP9', av1: 'AV1', aac: 'AAC', mp3: 'MP3', opus: 'Opus', flac: 'FLAC' };
const ENCODER = { h264: ['libx264'], h265: ['libx265'], vp9: ['libvpx-vp9'], av1: ['libsvtav1', 'libaom-av1'], aac: ['aac'], mp3: ['libmp3lame'], opus: ['libopus'], flac: ['flac'] };
// What each container takes without complaint
const FITS = {
  mp4: { v: ['h264', 'hevc', 'av1', 'vp9', 'mpeg4'], a: ['aac', 'mp3', 'opus', 'flac', 'alac', 'ac3', 'eac3'] },
  mov: { v: ['h264', 'hevc', 'mpeg4', 'prores', 'mjpeg'], a: ['aac', 'mp3', 'alac', 'ac3', 'pcm_s16le', 'pcm_s24le'] },
  webm: { v: ['vp8', 'vp9', 'av1'], a: ['opus', 'vorbis'] },
  mkv: null,
};
const asCodec = { h264: 'h264', h265: 'hevc', vp9: 'vp9', av1: 'av1', aac: 'aac', mp3: 'mp3', opus: 'opus', flac: 'flac' };

export async function videoEditor(ctx) {
  const caps = await capabilities();
  if (!caps.ffmpeg) throw new Error(t('Для правки видео нужен ffmpeg.exe: положите его рядом с программой или в PATH'));
  const path = ctx.file.p;
  const infos = new Map();
  const info = await call('probe', { p: path });
  if (!info.video) throw new Error(t('В этом файле нет картинки, откройте его как звук'));
  if (!(info.duration > 0)) info.duration = ctx.video.duration || 0;
  infos.set(path, { ...info, url: ctx.url });
  const has = enc => ENCODER[enc]?.some(e => caps.enc.includes(e));

  let state = { clips: [{ src: path, in: 0, out: info.duration, audio: !!info.audio }], fades: { in: 0, out: 0 } };
  const history = new History(() => state, s => { state = s; changed(); }, () => ctx.dirty(history.dirty));
  const clips = () => state.clips;

  // ---- screen ----
  const pv = el('video', { className: 'edvideo', playsInline: true, preload: 'auto' });
  pv.volume = ctx.video.volume;
  pv.muted = ctx.video.muted;
  pv.src = ctx.url;
  ctx.video.pause();
  ctx.video.hidden = true;

  const canvas = el('canvas', { className: 'tl' });
  const time = el('span', { className: 'time' });
  const selA = el('input', { className: 't', title: t('Начало выделения') }), selB = el('input', { className: 't', title: t('Конец выделения') });
  const selLen = el('span', { className: 'dim' });
  const playBtn = button('▶', t('Играть / пауза (Пробел)'), () => toggle(), 'play');
  const fadeIn = button(t('Затемнение в начале'), t('Плавное появление из чёрного, 0.5 с'), () => setFade('in'));
  const fadeOut = button(t('в конце'), t('Плавный уход в чёрный, 0.5 с'), () => setFade('out'));
  const undoBtn = button('↶', t('Отменить (Ctrl+Z)'), () => history.undo()), redoBtn = button('↷', t('Вернуть (Ctrl+Y)'), () => history.redo());
  const tools = el('div', { className: 'tools' },
    playBtn, time,
    el('span', { className: 'sep' }),
    el('span', { className: 'dim', textContent: t('Выделение') }), selA, el('span', { textContent: '–' }), selB, selLen,
    el('span', { className: 'sep' }),
    button(t('Удалить'), t('Вырезать выделенное, хвост сдвинется (Del)'), () => removeSel()),
    button(t('Обрезать'), t('Оставить только выделенное (Ctrl+Del)'), () => keepSel()),
    button(t('Разрезать'), t('Разрезать в точке бегунка (S)'), () => splitHere()),
    button(t('Вырезать'), 'Ctrl+X', () => cut()), button(t('Копировать'), 'Ctrl+C', () => copySel()), button(t('Вставить'), t('Вставить в позицию бегунка (Ctrl+V)'), () => paste()),
    undoBtn, redoBtn,
    el('span', { className: 'sep' }),
    fadeIn, fadeOut,
    el('span', { className: 'grow' }),
    button(t('Кадр'), t('Сохранить текущий кадр как PNG (Ctrl+Shift+S)'), () => saveFrame()),
    button(t('Звук…'), t('Сохранить только звук'), () => saveAudio()),
    button(t('Выделение…'), t('Сохранить только выделенный кусок'), () => save(true)),
    button(t('Сохранить…'), 'Ctrl+S', () => save(), 'main'));
  const panel = el('div', { className: 'edpanel video' }, tools, canvas);
  ctx.stage.append(pv, panel);

  const tl = new Timeline(canvas, {
    length: () => C.total(clips()),
    draw,
    snaps: () => C.starts(clips()),
    marks: keyMarks,
    onSeek: t => seek(t),
    onSelect: () => showSel(),
  });

  // ---- what the strip shows: frames, sound, cuts ----
  function srcInfo(src) { return infos.get(src) ?? clipboard?.infos.get(src); }

  async function prepare(src) {
    const s = srcInfo(src);
    if (!s || s.prepared) return;
    s.prepared = true;
    call('keyframes', { p: src, start: s.start || 0 }).then(k => { s.keys = k; tl.redraw(); }, () => { });
    if (s.audio) call('peaks', { p: src, n: 4000, duration: s.duration }).then(p => { s.peaks = p; tl.redraw(); }, () => { });
    // A strip of small frames, made by a hidden player
    s.thumbs = [];
    const v = el('video', { muted: true, preload: 'auto', crossOrigin: 'anonymous' });
    v.src = s.url;
    await new Promise(r => { v.onloadedmetadata = r; v.onerror = r; });
    const n = Math.max(2, Math.min(90, Math.ceil(s.duration / 2)));
    for (let i = 0; i < n && !closed; i++) {
      const t = (i + 0.5) * s.duration / n;
      v.currentTime = t;
      const ok = await new Promise(r => { v.onseeked = () => r(true); v.onerror = () => r(false); setTimeout(() => r(false), 4000); });
      if (!ok) break;
      try { s.thumbs.push({ t, img: await createImageBitmap(v, { resizeHeight: 60, resizeQuality: 'medium' }) }); } catch { break; }
      if (i % 6 === 5 || i === n - 1) tl.redraw();
    }
    v.removeAttribute('src'); v.load();
  }

  function draw(g, w, h, xOf, tOf, from, to) {
    const film = Math.round(h * 0.62), waveTop = film + 2, waveH = h - waveTop;
    const s0 = srcInfo(path);
    const tileW = Math.max(40, Math.round(56 * (s0.width || 16) / (s0.height || 9)));
    // frames
    for (let x = -((xOf(0) % tileW + tileW) % tileW); x < w; x += tileW) {
      const t = tOf(x + tileW / 2);
      const p = C.at(clips(), Math.max(0, t));
      if (!p || t > C.total(clips())) break;
      const s = srcInfo(p.clip.src), th = s?.thumbs;
      if (th?.length) {
        let best = th[0];
        for (const f of th) if (Math.abs(f.t - p.source) < Math.abs(best.t - p.source)) best = f;
        const ih = film - 4, iw = ih * best.img.width / best.img.height;
        g.drawImage(best.img, x + (tileW - iw) / 2, 2, iw, ih);
      } else { g.fillStyle = theme.color('--tl-film'); g.fillRect(x + 1, 2, tileW - 2, film - 4); }
    }
    // sound
    g.fillStyle = theme.color('--tl-filmbg');
    g.fillRect(0, waveTop, w, waveH);
    g.fillStyle = theme.color('--tl-sound');
    const mid = waveTop + waveH / 2, len = C.total(clips());
    for (let x = 0; x < w; x++) {
      const t = tOf(x + 0.5);
      if (t < 0 || t > len) continue;
      const p = C.at(clips(), t);
      const s = srcInfo(p.clip.src);
      if (!p.clip.audio || !s?.peaks) continue;
      const k = Math.floor(p.source / s.duration * s.peaks.length);
      const v = s.peaks[Math.max(0, Math.min(s.peaks.length - 1, k))];
      const bar = Math.max(1, v * (waveH - 4));
      g.fillRect(x, mid - bar / 2, 1, bar);
    }
    // cuts between pieces
    g.fillStyle = theme.color('--accent');
    for (const t of C.starts(clips()).slice(1, -1)) g.fillRect(Math.round(xOf(t)) - 1, 0, 2, h);
    // fades
    const shade = (a, b, left) => {
      const xa = xOf(a), xb = xOf(b);
      const gr = g.createLinearGradient(xa, 0, xb, 0);
      gr.addColorStop(0, left ? '#000d' : '#0000'); gr.addColorStop(1, left ? '#0000' : '#000d');
      g.fillStyle = gr; g.fillRect(xa, 0, xb - xa, film);
    };
    if (state.fades.in) shade(0, state.fades.in, true);
    if (state.fades.out) shade(len - state.fades.out, len, false);
  }

  function keyMarks() {
    const out = [];
    let s = 0;
    for (const c of clips()) {
      for (const k of srcInfo(c.src)?.keys ?? []) if (k >= c.in && k <= c.out) out.push(s + k - c.in);
      s += C.dur(c);
    }
    return out;
  }

  // ---- playing the edit ----
  let playing = false, at = 0, loading = null, closed = false;

  async function load(src) {
    const s = srcInfo(src);
    if (pv.dataset.src === src) return;
    pv.dataset.src = src;
    pv.src = s.url;
    loading = new Promise(r => { pv.onloadedmetadata = r; pv.onerror = r; });
    await loading;
  }
  async function seek(t) {
    const len = C.total(clips());
    t = Math.max(0, Math.min(len, t));
    tl.playhead = t;
    const p = C.at(clips(), Math.min(t, len - 0.001));
    if (!p) return;
    at = p.i;
    await load(p.clip.src);
    pv.currentTime = p.source;
    tl.redraw();
    showTime();
  }
  async function play() {
    if (tl.playhead >= C.total(clips()) - 0.02) await seek(0); else await seek(tl.playhead);
    playing = true;
    playBtn.textContent = '⏸';
    pv.play().catch(() => { });
    requestAnimationFrame(tick);
  }
  function pause() {
    playing = false;
    playBtn.textContent = '▶';
    pv.pause();
  }
  const toggle = () => playing ? pause() : play();
  async function tick() {
    if (!playing || closed) return;
    const list = clips(), c = list[at];
    if (!c) return pause();
    const starts = C.starts(list);
    if (pv.currentTime >= c.out - 0.03 || pv.ended) {
      const next = list[at + 1];
      if (!next) { pause(); tl.playhead = C.total(list); tl.redraw(); showTime(); return; }
      at++;
      if (next.src !== c.src || Math.abs(next.in - pv.currentTime) > 0.06) {
        if (next.src !== c.src) { pv.pause(); await load(next.src); }
        pv.currentTime = next.in;
        if (playing) pv.play().catch(() => { });
      }
    } else {
      tl.playhead = starts[at] + Math.max(0, pv.currentTime - c.in);
      tl.follow();
      tl.redraw();
      showTime();
    }
    requestAnimationFrame(tick);
  }

  // ---- edits ----
  const len = () => C.total(clips());
  const sel = () => tl.sel;
  function edit(f) {
    pause();
    history.push();
    f(state.clips);
    C.tidy(state.clips);
    changed();
  }
  function changed() {
    tl.sel = tl.sel && tl.sel.b <= len() ? tl.sel : null;
    tl.playhead = Math.min(tl.playhead, len());
    tl.clampView();
    fadeIn.classList.toggle('on', !!state.fades.in);
    fadeOut.classList.toggle('on', !!state.fades.out);
    undoBtn.disabled = !history.back.length;
    redoBtn.disabled = !history.ahead.length;
    for (const c of state.clips) prepare(c.src);
    tl.redraw();
    showSel();
    seek(tl.playhead);
  }
  const need = () => { if (!sel()) toast(t('Сначала выделите кусок на ленте мышью')); return !!sel(); };
  function removeSel() {
    if (!need()) return;
    const { a, b } = sel();
    if (b - a >= len() - 1e-3) return toast(t('Нельзя удалить всё'));
    edit(list => C.remove(list, a, b));
    tl.setSel(null);
    seek(a);
  }
  function keepSel() {
    if (!need()) return;
    const { a, b } = sel();
    edit(list => C.keep(list, a, b));
    tl.setSel(null);
    seek(0);
    tl.fit();
  }
  function splitHere() {
    const at = tl.playhead;
    if (at <= 0 || at >= len()) return;
    edit(list => C.split(list, at));
    toast(t('Разрезано в {0}', fmt(at)));
  }
  function copySel() {
    if (!need()) return false;
    const { a, b } = sel();
    const pieces = C.copy(clips(), a, b);
    const map = new Map();
    for (const c of pieces) map.set(c.src, srcInfo(c.src));
    clipboard = { clips: pieces, infos: map };
    toast(t('Скопировано {0}', fmt(b - a)));
    return true;
  }
  function cut() { if (copySel()) removeSel(); }
  function paste() {
    if (!clipboard) return toast(t('Буфер пуст: сначала скопируйте кусок'));
    for (const [src, s] of clipboard.infos) if (!infos.has(src)) infos.set(src, s);
    const at = sel() ? sel().a : tl.playhead;
    const pieces = clipboard.clips;
    edit(list => {
      if (sel()) C.remove(list, sel().a, sel().b);
      C.insert(list, at, pieces);
    });
    tl.setSel(at, at + C.total(pieces));
  }
  function setFade(which) {
    history.push();
    state.fades = { ...state.fades, [which]: state.fades[which] ? 0 : Math.min(0.5, len() / 4) };
    changed();
  }

  // ---- numbers ----
  function showTime() { time.textContent = `${fmt(tl.playhead)} / ${fmt(len())}`; }
  function showSel() {
    const s = sel();
    if (document.activeElement !== selA) selA.value = s ? fmt(s.a) : '';
    if (document.activeElement !== selB) selB.value = s ? fmt(s.b) : '';
    selLen.textContent = s ? `(${fmt(s.b - s.a)})` : '';
  }
  for (const input of [selA, selB]) {
    input.addEventListener('change', () => {
      const a = parseTime(selA.value), b = parseTime(selB.value);
      if (isFinite(a) && isFinite(b)) tl.setSel(Math.max(0, Math.min(len(), a)), Math.max(0, Math.min(len(), b)));
      else if (isFinite(a)) tl.setSel(a, len());
      input.blur();
    });
    input.addEventListener('keydown', e => { e.stopPropagation(); if (e.code === 'Escape') { showSel(); input.blur(); } });
  }

  // ---- saving ----
  const sameFile = list => list.every(c => c.src === path);
  const fps = () => { const f = String(info.fps || '30').split('/'); return f.length === 2 ? +f[0] / +f[1] : +f[0] || 30; };

  /** Pieces start on key frames when nothing is re-encoded. Returns the largest shift. */
  function snapToKeys(list) {
    let shift = 0;
    const out = list.map(c => {
      const keys = srcInfo(c.src)?.keys;
      if (!keys?.length || c.in === 0) return { ...c };
      let best = keys[0];
      for (const k of keys) if (Math.abs(k - c.in) < Math.abs(best - c.in)) best = k;
      if (best >= c.out) return { ...c };
      shift = Math.max(shift, Math.abs(best - c.in));
      return { ...c, in: best };
    });
    return { list: out, shift };
  }

  async function save(onlySel = false) {
    if (onlySel && !need()) return false;
    pause();
    const list = onlySel ? C.copy(clips(), sel().a, sel().b) : clips().map(c => ({ ...c }));
    const fades = onlySel ? { in: 0, out: 0 } : state.fades;
    const copyBlock = !sameFile(list) ? t('есть куски из другого файла') : fades.in || fades.out ? t('есть затемнения') : '';
    const vcodec = info.vcodec, acodec = info.acodec;
    const fits = (container, kind, codec) => !FITS[container] || FITS[container][kind].includes(codec);
    const srcExt = path.split('.').pop().toLowerCase();
    const snapped = snapToKeys(list);
    const spec = {
      kind: 'video', path, title: onlySel ? t('Сохранить выделенный кусок') : t('Сохранить видео'),
      suffix: onlySel ? t(' (кусок)') : t(' (правка)'),
      fields: [
        { key: 'container', label: t('Формат'), def: ['mp4', 'mkv', 'webm', 'mov'].includes(srcExt) ? srcExt : 'mp4',
          options: () => [['mp4', 'MP4'], ['mkv', 'MKV'], ['webm', 'WebM'], ['mov', 'MOV']] },
        { key: 'video', label: t('Видео'), def: copyBlock ? 'h264' : 'copy',
          options: s => [
            ['copy', t('Без перекодирования (быстро)'), !!copyBlock || !fits(s.container, 'v', vcodec)],
            ...['h264', 'h265', 'vp9', 'av1'].map(v => [v, CODEC_NAMES[v] + (has(v) ? '' : t(' (нет в ffmpeg)')), !has(v) || !fits(s.container, 'v', asCodec[v])]),
          ] },
        { key: 'audio', label: t('Звук'), def: 'copy',
          options: s => [
            ['copy', t('Без перекодирования'), s.video !== 'copy' || !info.audio || !fits(s.container, 'a', acodec)],
            ...['aac', 'mp3', 'opus', 'flac'].map(a => [a, CODEC_NAMES[a], !has(a) || !fits(s.container, 'a', asCodec[a])]),
            ['none', t('Без звука')],
          ] },
        { key: 'q', label: t('Качество'), def: 1, visible: s => s.video !== 'copy' || !['copy', 'none', 'flac'].includes(s.audio),
          options: () => [[0, t('Высокое')], [1, t('Обычное')], [2, t('Маленький файл')]] },
      ],
      ext: s => s.container,
      check: s => s.video === 'copy' && !fits(s.container, 'v', vcodec) ? t('Видео {0} в {1} без перекодирования не положить, выберите MKV', vcodec, s.container.toUpperCase()) : '',
      hint: s => s.video === 'copy'
        ? (srcInfo(path).keys ? (snapped.shift > 0.04 ? t('Без перекодирования куски начинаются с ключевых кадров: границы сдвинутся до {0} с. Точно по кадру — выберите кодек.', snapped.shift.toFixed(2)) : t('Видео копируется как есть, без потерь.'))
          : t('Без перекодирования куски начнутся с ближайшего ключевого кадра (ffprobe не найден, точнее не скажу).'))
        : (s.audio === 'none' ? t('Видео будет перекодировано в {0}, без звука.', CODEC_NAMES[s.video]) : t('Видео будет перекодировано в {0}, звук в {1}.', CODEC_NAMES[s.video], CODEC_NAMES[s.audio] ?? '')) + (copyBlock ? ' ' + t('Без перекодирования нельзя: {0}.', copyBlock) : ''),
    };
    const s = await saveDialog(spec);
    if (!s) return false;
    const pieces = s.video === 'copy' ? snapped.list : list;
    const project = {
      clips: pieces.map(c => ({ src: c.src, in: c.in, out: c.out, audio: !!c.audio && !!srcInfo(c.src)?.audio })),
      w: info.width, h: info.height, fps: info.fps, fades, container: s.container, video: s.video, audio: s.audio, q: s.q ?? 1,
    };
    try {
      const out = await job(t('Сохраняю…'), progress => call('render', { ...s, kind: 'video', project }, progress));
      if (!out) return false;
      toast(t('Сохранено: {0}', out.split('\\').pop()));
      if (onlySel) return true; // the rest of the edit stays open
      history.markSaved();
      ctx.opened(out);
      return true;
    } catch (e) { showError(e, t('Не получилось сохранить')); return false; }
  }

  async function saveAudio() {
    pause();
    if (!clips().some(c => c.audio)) return toast(t('В видео нет звука'));
    const list = (sel() ? C.copy(clips(), sel().a, sel().b) : clips()).map(c => ({ ...c }));
    const copyOk = sameFile(list) && list.every(c => c.audio);
    const s = await saveDialog({
      kind: 'audio', path, title: sel() ? t('Сохранить звук выделенного куска') : t('Сохранить звук'), suffix: t(' (звук)'), canReplace: false,
      fields: audioSaveFields({ copy: copyOk ? copyExt(info.acodec) : null, def: copyOk ? 'copy' : 'mp3' }),
      ext: s => s.format === 'copy' ? copyExt(info.acodec) : audioExt(s.format),
      hint: s => s.format === 'copy' ? t('Звуковая дорожка копируется как есть, без потерь.') : '',
    });
    if (!s) return;
    const project = {
      partial: true, format: s.format, q: s.q ?? 0, rate: s.rate ?? 0, sourceRate: info.rate || 48000, channels: Math.min(2, info.channels || 2),
      clips: list.map(c => c.audio && srcInfo(c.src)?.audio ? { src: c.src, in: c.in, out: c.out } : { src: null, in: 0, out: C.dur(c) }),
    };
    try {
      const out = await job(t('Сохраняю звук…'), progress => call('render', { ...s, kind: 'audio', project }, progress));
      if (out) toast(t('Сохранено: {0}', out.split('\\').pop()));
    } catch (e) { showError(e, t('Не получилось сохранить звук')); }
  }

  async function saveFrame() {
    pause();
    const p = C.at(clips(), Math.min(tl.playhead, len() - 0.001));
    if (!p) return;
    try {
      const dst = await call('target', { p: p.clip.src, ext: 'png', suffix: t(' (кадр)') });
      const out = await call('render', { kind: 'frame', p: p.clip.src, at: p.source, dir: dst.dir, name: dst.name });
      toast(t('Кадр сохранён: {0}', out.split('\\').pop()));
    } catch (e) { showError(e, t('Не получилось сохранить кадр')); }
  }

  // ---- keys ----
  const step = d => seek(tl.playhead + d);
  function keydown(e) {
    const ctrl = e.ctrlKey, k = e.code;
    if (e.target.tagName === 'INPUT') return 'native';
    if (ctrl && k === 'KeyZ' && !e.shiftKey) return history.undo(), true;
    if (ctrl && (k === 'KeyY' || (k === 'KeyZ' && e.shiftKey))) return history.redo(), true;
    if (ctrl && k === 'KeyS' && e.shiftKey) return saveFrame(), true;
    if (ctrl && k === 'KeyA') return tl.setSel(0, len()), true;
    if (ctrl && k === 'KeyC') return copySel(), true;
    if (ctrl && k === 'KeyX') return cut(), true;
    if (ctrl && k === 'KeyV') return paste(), true;
    if (ctrl && k === 'Delete') return keepSel(), true;
    if (ctrl) return false;
    switch (k) {
      case 'Space': toggle(); return true;
      case 'ArrowLeft': step(e.shiftKey ? -1 : -1 / fps()); return true;
      case 'ArrowRight': step(e.shiftKey ? 1 : 1 / fps()); return true;
      case 'Home': seek(0); return true;
      case 'End': seek(len()); return true;
      case 'KeyI': tl.setSel(tl.playhead, sel() && sel().b > tl.playhead ? sel().b : len()); return true;
      case 'KeyO': tl.setSel(sel() && sel().a < tl.playhead ? sel().a : 0, tl.playhead); return true;
      case 'KeyS': splitHere(); return true;
      case 'Delete': case 'Backspace': removeSel(); return true;
      case 'Digit0': tl.fit(); return true;
      case 'Equal': case 'NumpadAdd': tl.zoom(0.5); return true;
      case 'Minus': case 'NumpadSubtract': tl.zoom(2); return true;
      case 'KeyM': pv.muted = !pv.muted; return true;
      case 'ArrowUp': pv.muted = false; pv.volume = Math.min(1, pv.volume + 0.1); return true;
      case 'ArrowDown': pv.volume = Math.max(0, pv.volume - 0.1); return true;
      case 'Escape': if (sel()) { tl.setSel(null); return true; } return false;
    }
    return false;
  }

  changed();
  history.markSaved();
  await seek(0);

  return {
    keydown,
    dirty: () => history.dirty,
    save: () => save(),
    close() {
      closed = true;
      pause();
      ctx.video.volume = pv.volume;
      ctx.video.muted = pv.muted;
      pv.removeAttribute('src'); pv.load();
      pv.remove(); panel.remove();
      // Frame strips go, unless the clipboard still needs them for a paste into another video
      const kept = new Set(clipboard?.infos.values());
      for (const s of infos.values()) if (!kept.has(s)) for (const f of s.thumbs ?? []) f.img.close();
      ctx.video.hidden = false;
    },
  };
}
