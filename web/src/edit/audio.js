// Sound editor: the file is decoded here for the picture and for listening; the edit is a list of pieces
// with volume envelopes, and ffmpeg makes the result from the original file.
import { t } from '../t.js';
import { call, el, button, fmt, parseTime, History, saveDialog, job, showError, toast, capabilities, dialog, field, ask } from './common.js';
import * as C from './clips.js';
import { Timeline } from './timeline.js';

const MAX_MINUTES = 30, BLOCK = 256, EDGE = 0.005;
let clipboard = null; // { clips, sources: Map(path → source) }

// ---- the save window for sound, shared with the video editor ----

const FORMAT_EXT = { mp3: 'mp3', m4a: 'm4a', opus: 'opus', ogg: 'ogg', flac: 'flac', wav: 'wav' };
export const audioExt = f => FORMAT_EXT[f] ?? 'mp3';
const COPY_EXT = { aac: 'm4a', mp3: 'mp3', opus: 'opus', vorbis: 'ogg', flac: 'flac', alac: 'm4a', ac3: 'ac3', eac3: 'eac3', mp2: 'mp2', pcm_s16le: 'wav', pcm_s24le: 'wav', pcm_f32le: 'wav' };
export const copyExt = codec => COPY_EXT[codec] ?? 'mka';
const QUALITY = {
  mp3: [[0, t('320 кбит/с')], [1, t('192 кбит/с')], [2, t('128 кбит/с')]],
  m4a: [[0, t('256 кбит/с')], [1, t('192 кбит/с')], [2, t('128 кбит/с')]],
  opus: [[0, t('192 кбит/с')], [1, t('128 кбит/с')], [2, t('96 кбит/с')]],
  ogg: [[0, t('Высокое (q8)')], [1, t('Обычное (q5)')], [2, t('Маленький файл (q3)')]],
  wav: [[0, t('32 бит, с плавающей точкой')], [1, t('24 бит')], [2, t('16 бит')]],
};
export function audioSaveFields({ copy = null, def = 'mp3' } = {}) {
  return [
    { key: 'format', label: t('Формат'), def,
      options: () => [
        ...(copy ? [['copy', t('Без перекодирования (.{0})', copy)]] : []),
        ['mp3', 'MP3'], ['m4a', 'M4A (AAC)'], ['opus', 'Opus'], ['ogg', 'OGG Vorbis'], ['flac', t('FLAC (без потерь)')], ['wav', 'WAV'],
      ] },
    { key: 'q', label: t('Качество'), def: 0, visible: s => !!QUALITY[s.format], options: s => QUALITY[s.format] },
    { key: 'rate', label: t('Частота'), def: 0, visible: s => s.format !== 'copy' && s.format !== 'opus',
      options: () => [[0, t('Как в исходнике')], [44100, t('44.1 кГц')], [48000, t('48 кГц')]] },
  ];
}
const defaultFormat = ext => ({ mp3: 'mp3', m4a: 'm4a', aac: 'm4a', m4b: 'm4a', opus: 'opus', ogg: 'ogg', oga: 'ogg', flac: 'flac', wav: 'wav' })[ext] ?? 'mp3';

// ---- the editor ----

export async function audioEditor(ctx) {
  const caps = await capabilities();
  const path = ctx.file.p;
  const info = caps.ffmpeg ? await call('probe', { p: path }).catch(() => ({})) : {};
  const duration = info.duration || ctx.video.duration;
  if (duration > MAX_MINUTES * 60) throw new Error(t('Файл длиннее {0} минут, такие пока не правятся', MAX_MINUTES));

  ctx.video.pause();
  const actx = new AudioContext();
  const master = actx.createGain();
  master.connect(actx.destination);
  const volume = () => { master.gain.value = ctx.video.muted ? 0 : ctx.video.volume; };
  volume();

  ctx.say(t('Читаю звук…'));
  const sources = new Map();
  let main;
  try { main = await decode(path, ctx.url); }
  catch (e) { actx.close(); throw e; } // a context left open keeps the sound device busy
  finally { ctx.say(null); }
  async function decode(p, url) {
    const data = await (await fetch(url)).arrayBuffer();
    const buffer = await actx.decodeAudioData(data);
    const s = { path: p, buffer, rate: buffer.sampleRate, ...blocks(buffer) };
    sources.set(p, s);
    return s;
  }
  function blocks(buffer) {
    const mins = [], maxs = [];
    for (let ch = 0; ch < Math.min(2, buffer.numberOfChannels); ch++) {
      const d = buffer.getChannelData(ch), n = Math.ceil(d.length / BLOCK);
      const mn = new Float32Array(n), mx = new Float32Array(n);
      for (let b = 0; b < n; b++) {
        let lo = 1, hi = -1;
        for (let i = b * BLOCK, end = Math.min(d.length, i + BLOCK); i < end; i++) { const v = d[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
        mn[b] = lo; mx[b] = hi;
      }
      mins.push(mn); maxs.push(mx);
    }
    return { mins, maxs };
  }

  let state = { clips: [{ src: path, in: 0, out: main.buffer.duration }] };
  const history = new History(() => state, s => { state = s; changed(); }, () => ctx.dirty(history.dirty));
  const clips = () => state.clips;
  const len = () => C.total(clips());
  let declick = localStorage.declick !== '0', loop = false;

  // ---- screen ----
  const canvas = el('canvas', { className: 'tl' });
  const time = el('span', { className: 'time' });
  const selA = el('input', { className: 't', title: t('Начало выделения') }), selB = el('input', { className: 't', title: t('Конец выделения') });
  const selLen = el('input', { className: 't', title: t('Длина выделения') });
  const playBtn = button('▶', t('Играть, а при выделении — играть выделенное (Пробел)'), () => toggle(), 'play');
  const loopBtn = button('⟳', t('Повторять выделенное по кругу (L)'), () => setLoop(!loop));
  const undoBtn = button('↶', t('Отменить (Ctrl+Z)'), () => history.undo()), redoBtn = button('↷', t('Вернуть (Ctrl+Y)'), () => history.redo());
  const clickBox = el('input', { type: 'checkbox', checked: declick, onchange: () => { declick = clickBox.checked; localStorage.declick = declick ? '1' : '0'; } });
  const saveBtn = button(t('Сохранить…'), caps.ffmpeg ? 'Ctrl+S' : t('Нужен ffmpeg.exe: положите его рядом с программой или в PATH'), () => save(), 'main');
  saveBtn.disabled = !caps.ffmpeg;
  const tools = el('div', { className: 'tools' },
    playBtn, loopBtn, time,
    el('span', { className: 'sep' }),
    el('span', { className: 'dim', textContent: t('Выделение') }), selA, el('span', { textContent: '–' }), selB, selLen,
    button('⤢', t('Выделение во всю ширину'), () => sel() ? tl.zoomTo(sel().a, sel().b) : tl.fit()),
    el('span', { className: 'sep' }),
    button(t('Вырезать'), 'Ctrl+X', () => cut()), button(t('Копировать'), 'Ctrl+C', () => copySel()), button(t('Вставить'), t('В позицию бегунка или вместо выделения (Ctrl+V)'), () => paste()),
    button(t('Удалить'), 'Del', () => removeSel()), button(t('Обрезать'), t('Оставить только выделенное (Ctrl+Del)'), () => keepSel()),
    undoBtn, redoBtn,
    el('span', { className: 'grow' }),
    button(t('Сохранить выделение…'), t('Только выделенный кусок, в отдельный файл'), () => save(true)),
    saveBtn);
  const effects = el('div', { className: 'tools' },
    button(t('Появление'), t('Плавное нарастание громкости на выделении (или на всём файле)'), () => fade(true)),
    button(t('Затухание'), t('Плавное затухание громкости на выделении (или на всём файле)'), () => fade(false)),
    button(t('Громкость…'), t('Изменить громкость выделенного'), () => gainDialog()),
    button(t('−3 дБ'), t('Тише на 3 дБ'), () => gain(-3)), button(t('+3 дБ'), t('Громче на 3 дБ'), () => gain(3)),
    button(t('Нормализовать…'), t('Поднять громкость до заданного пика'), () => normalizeDialog()),
    button(t('Заглушить'), t('Тишина вместо выделенного (Ctrl+M)'), () => silenceSel()),
    button(t('Вставить тишину…'), t('Тишина в позиции бегунка'), () => insertSilence()),
    button(t('Перевернуть'), t('Задом наперёд'), () => reverse()),
    el('span', { className: 'grow' }),
    el('label', { className: 'check', title: t('Несколько миллисекунд плавного перехода на каждом стыке, чтобы не щёлкало') }, clickBox, t('Без щелчков на стыках')));
  const panel = el('div', { className: 'edpanel audio' }, tools, effects, canvas);
  ctx.stage.append(panel);

  const tl = new Timeline(canvas, {
    length: len, draw, snaps: () => C.starts(clips()),
    onSeek: t => { const was = playing; stop(); tl.playhead = t; showTime(); if (was) play(t, len()); },
    onSelect: () => showSel(),
  });

  // ---- picture ----
  function draw(g, w, h, xOf, tOf) {
    const list = clips(), starts = C.starts(list), lanes = Math.min(2, main.buffer.numberOfChannels);
    const laneH = h / lanes;
    for (let ln = 0; ln < lanes; ln++) {
      const mid = ln * laneH + laneH / 2;
      g.fillStyle = theme.color('--tl-faint');
      g.fillRect(0, Math.round(mid), w, 1);
      if (ln) { g.fillStyle = theme.color('--tl-line'); g.fillRect(0, Math.round(ln * laneH), w, 1); }
    }
    const wave = theme.color('--accent');
    let k = 0;
    for (let x = 0; x < w; x++) {
      const t0 = tOf(x), t1 = tOf(x + 1);
      if (t1 < 0) continue;
      if (t0 > starts.at(-1)) break;
      while (k > 0 && starts[k] > t0) k--;
      while (k < list.length - 1 && starts[k + 1] <= t0) k++;
      for (let i = k; i < list.length && starts[i] < t1; i++) {
        const c = list[i], s = c.src && sources.get(c.src);
        if (!s) continue;
        const a = Math.max(t0, starts[i]) - starts[i], b = Math.min(t1, starts[i + 1]) - starts[i];
        if (b <= a) continue;
        const sa = c.rev ? c.out - b : c.in + a, sb = c.rev ? c.out - a : c.in + b;
        const gn = C.gainAt(c, (a + b) / 2);
        for (let ln = 0; ln < lanes; ln++) {
          const ch = Math.min(ln, s.mins.length - 1);
          let lo, hi;
          const i0 = Math.floor(sa * s.rate), i1 = Math.max(i0 + 1, Math.ceil(sb * s.rate));
          if (i1 - i0 > BLOCK * 2) {
            lo = 1; hi = -1;
            const mn = s.mins[ch], mx = s.maxs[ch];
            for (let bl = Math.floor(i0 / BLOCK), end = Math.min(mn.length, Math.ceil(i1 / BLOCK)); bl < end; bl++) { if (mn[bl] < lo) lo = mn[bl]; if (mx[bl] > hi) hi = mx[bl]; }
          } else {
            const d = s.buffer.getChannelData(ch);
            lo = 1; hi = -1;
            for (let j = Math.max(0, i0); j < Math.min(d.length, i1); j++) { const v = d[j]; if (v < lo) lo = v; if (v > hi) hi = v; }
          }
          if (hi < lo) continue;
          const mid = ln * laneH + laneH / 2, amp = laneH / 2 - 2;
          const top = mid - Math.min(1, hi * gn) * amp, bot = mid - Math.max(-1, lo * gn) * amp;
          g.fillStyle = gn > 1.0001 && Math.max(Math.abs(hi), Math.abs(lo)) * gn > 1 ? '#e05a4f' : wave;
          g.fillRect(x, top, 1, Math.max(1, bot - top));
        }
      }
    }
    g.fillStyle = theme.color('--tl-strong');
    for (const t of starts.slice(1, -1)) g.fillRect(Math.round(xOf(t)), 0, 1, h);
    // Silence pieces are marked so that they are not mistaken for a broken picture
    starts.slice(0, -1).forEach((t, i) => { if (!list[i].src) { g.fillStyle = theme.color('--tl-gap'); g.fillRect(xOf(t), 0, xOf(starts[i + 1]) - xOf(t), h); } });
  }

  // ---- listening ----
  let playing = false, nodes = [], started = 0, range = null;
  const reversed = new Map();
  function reversedBuffer(c) {
    const key = `${c.src}|${c.in}|${c.out}`;
    if (reversed.has(key)) return reversed.get(key);
    const s = sources.get(c.src), from = Math.floor(c.in * s.rate), n = Math.max(1, Math.floor(C.dur(c) * s.rate));
    const b = new AudioBuffer({ length: n, numberOfChannels: s.buffer.numberOfChannels, sampleRate: s.rate });
    for (let ch = 0; ch < s.buffer.numberOfChannels; ch++) {
      const src = s.buffer.getChannelData(ch), dst = b.getChannelData(ch);
      for (let i = 0; i < n; i++) dst[i] = src[Math.min(src.length - 1, from + n - 1 - i)] ?? 0;
    }
    if (reversed.size > 20) reversed.clear();
    reversed.set(key, b);
    return b;
  }
  function play(from, to) {
    stop();
    volume();
    actx.resume();
    const list = clips(), starts = C.starts(list), edges = C.joins(list);
    const when = actx.currentTime + 0.04;
    for (let i = 0; i < list.length; i++) {
      const c = list[i], cs = Math.max(from, starts[i]), ce = Math.min(to, starts[i + 1]);
      if (ce <= cs || !c.src) continue;
      const s = sources.get(c.src);
      if (!s) continue;
      const node = actx.createBufferSource();
      node.buffer = c.rev ? reversedBuffer(c) : s.buffer;
      const offset = c.rev ? cs - starts[i] : c.in + cs - starts[i];
      const g = actx.createGain(), e = actx.createGain();
      const at = when + cs - from, until = when + ce - from;
      g.gain.setValueAtTime(C.gainAt(c, cs - starts[i]), at);
      g.gain.linearRampToValueAtTime(C.gainAt(c, ce - starts[i]), until);
      if (declick && edges[i].edgeIn && cs === starts[i]) { e.gain.setValueAtTime(0, at); e.gain.linearRampToValueAtTime(1, at + EDGE); }
      if (declick && edges[i].edgeOut && ce === starts[i + 1]) { e.gain.setValueAtTime(1, until - EDGE); e.gain.linearRampToValueAtTime(0, until); }
      node.connect(g).connect(e).connect(master);
      node.start(at, offset, ce - cs);
      nodes.push(node);
    }
    range = { from, to };
    started = when;
    playing = true;
    playBtn.textContent = '⏸';
    requestAnimationFrame(tick);
  }
  function stop() {
    for (const n of nodes) try { n.stop(); n.disconnect(); } catch { }
    nodes = [];
    if (playing) { playing = false; playBtn.textContent = '▶'; }
  }
  function tick() {
    if (!playing) return;
    const t = range.from + Math.max(0, actx.currentTime - started);
    if (t >= range.to) {
      if (loop && sel()) return play(sel().a, sel().b);
      stop();
      tl.playhead = sel() ? range.from : range.to;
    } else {
      tl.playhead = t;
      tl.follow();
    }
    tl.redraw();
    showTime();
    if (playing) requestAnimationFrame(tick);
  }
  function toggle() {
    if (playing) { stop(); return; }
    if (sel()) play(sel().a, sel().b);
    else play(tl.playhead >= len() - 0.01 ? 0 : tl.playhead, len());
  }
  function setLoop(on) { loop = on; loopBtn.classList.toggle('on', on); }

  // ---- edits ----
  const sel = () => tl.sel;
  const area = () => sel() ?? { a: 0, b: len() };
  function edit(f) {
    stop();
    history.push();
    f(state.clips);
    C.tidy(state.clips);
    changed();
  }
  function changed() {
    if (tl.sel && tl.sel.b > len() + 1e-6) tl.sel = null;
    tl.playhead = Math.min(tl.playhead, len());
    tl.clampView();
    undoBtn.disabled = !history.back.length;
    redoBtn.disabled = !history.ahead.length;
    tl.redraw();
    showSel();
    showTime();
  }
  /** Changes every piece inside a…b; f(clip, start, end, a, b). */
  function each(f) {
    const { a, b } = area();
    edit(list => {
      const [i, j] = C.range(list, a, b);
      let s = C.starts(list)[i];
      for (let k = i; k < j; k++) { const d = C.dur(list[k]); f(list[k], s, s + d, a, b); s += d; }
    });
  }
  const need = () => { if (!sel()) toast(t('Сначала выделите кусок мышью')); return !!sel(); };
  function removeSel() {
    if (!need()) return;
    const { a, b } = sel();
    if (b - a >= len() - 1e-4) return toast(t('Нельзя удалить всё'));
    edit(list => C.remove(list, a, b));
    tl.setSel(null);
    tl.playhead = a;
    showTime();
  }
  function keepSel() {
    if (!need()) return;
    const { a, b } = sel();
    edit(list => C.keep(list, a, b));
    tl.setSel(null);
    tl.playhead = 0;
    tl.fit();
  }
  function copySel() {
    if (!need()) return false;
    const pieces = C.copy(clips(), sel().a, sel().b);
    clipboard = { clips: pieces, sources: new Map(pieces.filter(c => c.src).map(c => [c.src, sources.get(c.src)])) };
    toast(t('Скопировано {0}', fmt(sel().b - sel().a)));
    return true;
  }
  function cut() { if (copySel()) removeSel(); }
  function paste() {
    if (!clipboard) return toast(t('Буфер пуст: сначала скопируйте кусок'));
    for (const [p, s] of clipboard.sources) if (!sources.has(p)) sources.set(p, s);
    const at = sel() ? sel().a : tl.playhead, pieces = clipboard.clips;
    edit(list => { if (sel()) C.remove(list, sel().a, sel().b); C.insert(list, at, pieces); });
    tl.setSel(at, at + C.total(pieces));
  }
  function silenceSel() {
    if (!need()) return;
    const { a, b } = sel();
    edit(list => { C.remove(list, a, b); C.insert(list, a, [{ src: null, in: 0, out: b - a }]); });
  }
  async function insertSilence() {
    const input = el('input', { type: 'text', value: '1' });
    const v = await dialog(t('Вставить тишину'), field(t('Длительность, секунд'), input), [[t('Вставить'), () => parseTime(input.value), true], ['|'], [t('Отмена'), null]]);
    if (!(v > 0)) return;
    const at = tl.playhead;
    edit(list => C.insert(list, at, [{ src: null, in: 0, out: Math.min(v, 3600) }]));
    tl.setSel(at, at + v);
  }
  function fade(up) {
    each((c, s, e, a, b) => {
      const k = t => up ? (t - a) / (b - a) : (b - t) / (b - a);
      c.g0 = (c.g0 ?? 1) * k(s);
      c.g1 = (c.g1 ?? 1) * k(e);
    });
  }
  const gain = db => each(c => { c.gain = Math.min(16, (c.gain ?? 1) * Math.pow(10, db / 20)); });
  async function gainDialog() {
    const range = el('input', { type: 'range', min: -40, max: 12, step: 0.5, value: 0 });
    const num = el('input', { type: 'number', min: -60, max: 12, step: 0.5, value: 0 });
    range.oninput = () => { num.value = range.value; };
    num.oninput = () => { range.value = num.value; };
    const quick = el('div', { className: 'row' }, ...[-6, -3, 3, 6].map(d => el('button', { textContent: t('{0} дБ', (d > 0 ? '+' : '') + d), onclick: () => { num.value = range.value = +num.value + d; } })));
    const v = await dialog(sel() ? t('Громкость выделенного') : t('Громкость всего файла'), el('div', {}, field(t('Изменить на, дБ'), range, num), quick),
      [[t('Применить'), () => +num.value, true], ['|'], [t('Отмена'), null]]);
    if (v != null && v !== 0) gain(v);
  }
  function peak({ a, b }) {
    const list = clips(), starts = C.starts(list);
    let top = 0;
    list.forEach((c, i) => {
      const cs = Math.max(a, starts[i]), ce = Math.min(b, starts[i + 1]);
      if (ce <= cs || !c.src) return;
      const s = sources.get(c.src);
      for (let ch = 0; ch < s.buffer.numberOfChannels; ch++) {
        const d = s.buffer.getChannelData(ch);
        const oa = cs - starts[i], ob = ce - starts[i];
        const ia = Math.floor((c.rev ? c.out - ob : c.in + oa) * s.rate), ib = Math.ceil((c.rev ? c.out - oa : c.in + ob) * s.rate);
        for (let j = Math.max(0, ia); j < Math.min(d.length, ib); j++) {
          const v = Math.abs(d[j]);
          if (v * 16 < top) continue; // cannot win even at full volume
          const o = c.rev ? c.out - j / s.rate : j / s.rate - c.in;
          const x = v * C.gainAt(c, o);
          if (x > top) top = x;
        }
      }
    });
    return top;
  }
  async function normalizeDialog() {
    const num = el('input', { type: 'number', min: -20, max: 0, step: 0.1, value: localStorage.normalize ?? -1 });
    const target = await dialog(sel() ? t('Нормализовать выделенное') : t('Нормализовать весь файл'), field(t('Пик, дБ'), num), [[t('Применить'), () => +num.value, true], ['|'], [t('Отмена'), null]]);
    if (target == null) return;
    localStorage.normalize = target;
    const p = peak(area());
    if (!(p > 1e-5)) return toast(t('Там тишина'));
    const db = 20 * Math.log10(Math.pow(10, target / 20) / p);
    gain(db);
    toast(t('Громкость {0} дБ', (db >= 0 ? '+' : '') + db.toFixed(1)));
  }
  function reverse() {
    const { a, b } = area();
    edit(list => {
      const [i, j] = C.range(list, a, b);
      const part = list.slice(i, j).reverse().map(c => ({ ...c, rev: !c.rev, g0: c.g1, g1: c.g0 }));
      list.splice(i, j - i, ...part);
    });
  }

  // ---- numbers ----
  function showTime() { time.textContent = `${fmt(tl.playhead)} / ${fmt(len())}`; }
  function showSel() {
    const s = sel();
    if (document.activeElement !== selA) selA.value = s ? fmt(s.a) : '';
    if (document.activeElement !== selB) selB.value = s ? fmt(s.b) : '';
    if (document.activeElement !== selLen) selLen.value = s ? fmt(s.b - s.a) : '';
  }
  for (const input of [selA, selB, selLen]) {
    input.addEventListener('change', () => {
      let a = parseTime(selA.value), b = parseTime(selB.value);
      if (input === selLen && isFinite(a)) b = a + parseTime(selLen.value);
      if (!isFinite(a)) a = 0;
      if (!isFinite(b)) b = len();
      tl.setSel(Math.max(0, Math.min(len(), a)), Math.max(0, Math.min(len(), b)));
      input.blur();
    });
    input.addEventListener('keydown', e => { e.stopPropagation(); if (e.code === 'Escape') { showSel(); input.blur(); } });
  }

  // ---- saving ----
  async function save(onlySel = false) {
    if (onlySel && !need()) return false;
    if (!caps.ffmpeg) { toast(t('Для сохранения нужен ffmpeg.exe рядом с программой или в PATH')); return false; }
    stop();
    const list = onlySel ? C.copy(clips(), sel().a, sel().b) : clips().map(c => ({ ...c }));
    const ext = path.split('.').pop().toLowerCase();
    const s = await saveDialog({
      kind: 'audio', path, title: onlySel ? t('Сохранить выделенный кусок') : t('Сохранить звук'), suffix: onlySel ? t(' (кусок)') : t(' (правка)'),
      fields: audioSaveFields({ def: defaultFormat(ext) }),
      ext: s => audioExt(s.format),
      hint: s => s.format === 'flac' || s.format === 'wav' ? t('Без потерь качества. Теги и обложка переносятся, где формат их держит.') : t('Теги и обложка переносятся, где формат их держит.'),
    });
    if (!s) return false;
    const edges = C.joins(list);
    const project = {
      format: s.format, q: s.q ?? 0, rate: s.rate ?? 0, sourceRate: info.rate || main.rate, channels: Math.min(2, info.channels || main.buffer.numberOfChannels),
      clips: list.map((c, i) => ({ src: c.src, in: c.in, out: c.out, gain: c.gain ?? 1, g0: c.g0 ?? 1, g1: c.g1 ?? 1, rev: !!c.rev,
        edgeIn: declick && edges[i].edgeIn, edgeOut: declick && edges[i].edgeOut })),
    };
    try {
      const out = await job(t('Сохраняю…'), progress => call('render', { ...s, kind: 'audio', project }, progress));
      if (!out) return false;
      toast(t('Сохранено: {0}', out.split('\\').pop()));
      if (onlySel) return true;
      history.markSaved();
      ctx.opened(out);
      return true;
    } catch (e) { showError(e, t('Не получилось сохранить')); return false; }
  }

  // ---- keys ----
  const seekBy = d => { const was = playing; stop(); tl.playhead = Math.max(0, Math.min(len(), tl.playhead + d)); tl.follow(); tl.redraw(); showTime(); if (was) play(tl.playhead, len()); };
  function keydown(e) {
    const ctrl = e.ctrlKey, k = e.code;
    if (e.target.tagName === 'INPUT') return 'native';
    if (ctrl && k === 'KeyZ' && !e.shiftKey) return history.undo(), true;
    if (ctrl && (k === 'KeyY' || (k === 'KeyZ' && e.shiftKey))) return history.redo(), true;
    if (ctrl && k === 'KeyA') return tl.setSel(0, len()), true;
    if (ctrl && k === 'KeyC') return copySel(), true;
    if (ctrl && k === 'KeyX') return cut(), true;
    if (ctrl && k === 'KeyV') return paste(), true;
    if (ctrl && k === 'KeyM') return silenceSel(), true;
    if (ctrl && k === 'Delete') return keepSel(), true;
    if (ctrl && k === 'ArrowLeft') return seekBy(-0.1), true;
    if (ctrl && k === 'ArrowRight') return seekBy(0.1), true;
    if (ctrl) return false;
    switch (k) {
      case 'Space': toggle(); return true;
      case 'KeyL': setLoop(!loop); return true;
      case 'ArrowLeft': seekBy(e.shiftKey ? -5 : -1); return true;
      case 'ArrowRight': seekBy(e.shiftKey ? 5 : 1); return true;
      case 'Home': seekBy(-1e9); return true;
      case 'End': seekBy(1e9); return true;
      case 'Delete': case 'Backspace': removeSel(); return true;
      case 'Digit0': tl.fit(); return true;
      case 'Equal': case 'NumpadAdd': tl.zoom(0.5); return true;
      case 'Minus': case 'NumpadSubtract': tl.zoom(2); return true;
      case 'KeyM': ctx.video.muted = !ctx.video.muted; volume(); return true;
      case 'ArrowUp': ctx.video.muted = false; ctx.video.volume = Math.min(1, ctx.video.volume + 0.1); volume(); return true;
      case 'ArrowDown': ctx.video.volume = Math.max(0, ctx.video.volume - 0.1); volume(); return true;
      case 'Escape': if (sel()) { tl.setSel(null); return true; } return false;
    }
    return false;
  }

  changed();
  history.markSaved();
  return {
    keydown,
    dirty: () => history.dirty,
    save: () => save(),
    close() { stop(); actx.close(); panel.remove(); },
  };
}
