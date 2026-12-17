import { t, tn, lang, autoLang, LANGS, chosen, setLang } from './i18n.js';
import { icon, label, decorate } from './ui.js';

const $ = id => document.getElementById(id);
const tag = (name, props = {}, ...kids) => { const e = Object.assign(document.createElement(name), props); e.append(...kids); return e; };
const host = chrome.webview;
const post = m => host.postMessage(m);
const { body } = document;
const image = $('image'), video = $('video'), model = $('model'), message = $('message'), audio = $('audio'), doc = $('doc'), grid = $('grid'), tiles = $('tiles');

let list = { dir: '', base: '', folders: [], files: [], parent: null };
let cur = null;        // file on the stage
let token = 0;         // grows with every show(), stale loads compare against it
let seq = [];          // files one can leaf through: everything but archives and unknown ones
let shown = [];        // files of the folder that pass the filter
const filters = [
  [t('Все'), null], [t('Видео'), ['video']], [t('Аудио'), ['audio']], [t('Картинки'), ['image', 'decoded']],
  ['3D', ['model']], [t('Документы'), ['pdf', 'doc', 'sheet', 'text']], [t('Архивы'), ['archive']],
];
let only = 0;          // chosen filter; it also narrows what the arrows leaf through
let sort = localStorage.sort || 'date', reverse = localStorage.reverse === '1';
let view = localStorage.view || 'tiles';
let viewer = null;     // 3D part, loaded on first use: pictures should not wait for it
const load3d = () => viewer ??= import('./build/viewer3d.js').then(m => m.createViewer(model));
let edit = null;       // edit mode, loaded on first use
const loadEdit = () => edit ??= import('./build/edit.js');
let editor = null, starting = false, leaving = false;
let want = null, pendingRename = null, pendingEdit = null; // what to select, rename or edit once the folder shows it
const canEdit = f => ['video', 'audio', 'image', 'decoded', 'model', 'text'].includes(f?.k);

const version = f => f.m + '-' + f.s;
const fileUrl = f => list.base + encodeURIComponent(f.n) + '?v=' + version(f);
const mediaUrl = (what, f) => `https://media.example/${what}?p=${encodeURIComponent(f.p)}&v=${version(f)}`;
const imageUrl = f => f.k === 'decoded' ? mediaUrl('full', f) : fileUrl(f);
const ext = f => f.n.slice(f.n.lastIndexOf('.') + 1);
const size = b => b < 1048576 ? t('{0} КБ', Math.max(1, Math.round(b / 1024))) : t('{0} МБ', (b / 1048576).toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const dates = new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'short' });
const index = () => cur ? seq.findIndex(f => f.p === cur.p) : -1;

// ---- host messages ----

host.addEventListener('message', ({ data: m }) => {
  if (m.t === 'list') onList(m);
  else if (m.t === 'error') toast(m.v);
  else if (m.t === 'info') toast(m.v);
  else if (m.t === 'busy') toast(m.v, true);
  else if (m.t === 'idle') { if (busyToast) $('toast').hidden = true; }
  else if (m.t === 'converted') onConverted(m);
  else if (m.t === 'assoc') openAssoc(m);
  else if (m.t === 'closeAsk') onCloseAsk();
});
addEventListener('glb-toast', e => toast(e.detail));

async function onList(m) {
  if (!m.refresh && editor && !(await stopEdit())) return; // stay with the unsaved edit
  const oldIndex = index();
  if (busyToast) $('toast').hidden = true;
  const from = list.self;
  list = m;
  // The file that was asked for must not be hidden by a filter left from before
  const asked = m.open && m.files.find(f => f.n.toLowerCase() === m.open.toLowerCase());
  if (asked && !passes(asked, only)) only = 0;
  sortFiles();
  body.classList.remove('empty');
  if (m.refresh) {
    // The folder changed on disk: stay on the same file, or on its neighbour if it is gone.
    if (cur && !grid.hidden && !editor && !starting) {
      // The folder is on screen: stay there, only forget a file that is gone or changed
      const now = seq.find(f => f.p === cur.p);
      if (!now || version(now) !== version(cur)) { clearStage(); cur = null; }
    } else if (cur && oldIndex >= 0) {
      const now = seq.find(f => f.p === cur.p) ?? seq[Math.min(oldIndex, seq.length - 1)];
      if (!now) { clearStage(); cur = null; openGrid(); return; }
      if ((editor || starting) && now.p === cur.p) { cur.m = now.m; cur.s = now.s; updateBar(); } // saved by the editor itself
      else if (now.p !== cur.p || version(now) !== version(cur)) show(now);
      else updateBar();
    }
    if (!grid.hidden) renderGrid();
  } else if (m.open) {
    show(seq.find(f => f.n.toLowerCase() === m.open.toLowerCase()) ?? seq[0]);
  } else openGrid(from);
}

const passes = (f, i) => !filters[i][1] || filters[i][1].includes(f.k);
function applyFilter() {
  shown = list.files.filter(f => passes(f, only));
  seq = shown.filter(f => f.k !== 'archive' && f.k !== 'other');
}
function setFilter(i) {
  if (!list.dir || (i && !list.files.some(f => passes(f, i)))) return;
  only = i;
  applyFilter();
  renderGrid(true);
}
function showFilters() {
  $('filters').hidden = !list.dir;
  $('filters').replaceChildren(...filters.map(([name], i) => {
    const n = list.files.filter(f => passes(f, i)).length;
    const b = Object.assign(document.createElement('button'), { textContent: name, tabIndex: -1, disabled: !n && i > 0 && i !== only, onclick: () => setFilter(i) });
    b.title = `${name} (${i + 1})`;
    b.classList.toggle('on', i === only);
    b.append(Object.assign(document.createElement('small'), { textContent: n }));
    return b;
  }));
}

function sortFiles() {
  const names = new Intl.Collator(lang, { numeric: true });
  const byName = (a, b) => names.compare(a.n, b.n);
  const order = { date: (a, b) => b.m - a.m || byName(a, b), size: (a, b) => b.s - a.s || byName(a, b), name: byName }[sort];
  const side = reverse ? -1 : 1;
  list.folders.sort((a, b) => sort === 'name' ? side * byName(a, b) : byName(a, b));
  list.files.sort((a, b) => side * order(a, b));
  applyFilter();
  label($('sort'), 'sort', { date: [t('Сначала новые'), t('Сначала старые')], size: [t('Сначала большие'), t('Сначала маленькие')], name: [t('По имени'), t('По имени с конца')] }[sort][+reverse]);
  const heads = { name: t('Имя'), size: t('Размер'), date: t('Изменён') };
  for (const b of $('columns').children) {
    b.classList.toggle('on', b.dataset.sort === sort);
    b.textContent = heads[b.dataset.sort] + (b.dataset.sort !== sort ? '' : (sort === 'name') !== reverse ? ' ↑' : ' ↓');
  }
}

// ---- stage ----

function clearStage() {
  closeEditor(false);
  token++;
  if (cur?.converting) post({ t: 'stopConvert' });
  image.hidden = video.hidden = model.hidden = message.hidden = audio.hidden = doc.hidden = true;
  doc.replaceChildren();
  reader?.close?.();
  reader = null;
  body.classList.remove('reading');
  image.removeAttribute('src');
  if (video.hasAttribute('src')) { video.pause(); video.removeAttribute('src'); video.load(); }
  if (viewer) viewer.then(v => v.clear());
}

function show(f) {
  if (!f) return openGrid();
  clearStage();
  closeGrid();
  cur = { ...f, info: '' };
  post({ t: 'title', v: f.n });
  updateBar();
  if (f.k === 'model') showModel(); else if (f.k === 'video') showVideo(fileUrl(f)); else if (f.k === 'audio') showAudio(fileUrl(f));
  else if (f.k === 'image' || f.k === 'decoded') showImage(); else showDoc();
}

async function step(d) {
  if (editor && !(await stopEdit())) return;
  const n = seq.length, i = index();
  if (n && cur) show(seq[i < 0 ? 0 : (i + d + n) % n]);
}

function updateBar() {
  if (!cur) return;
  const i = index();
  $('name').textContent = (editor?.dirty() ? '• ' : '') + cur.n;
  $('info').textContent = [i >= 0 && t('{0} из {1}', i + 1, seq.length), cur.info, size(cur.s)].filter(Boolean).join('  ·  ');
  $('prev').hidden = $('next').hidden = seq.length < 2;
  $('texBox').hidden = cur.k !== 'model' || !!editor;
  $('toEdit').hidden = !canEdit(cur);
  label($('toEdit'), editor ? 'done' : 'edit', editor ? t('Готово') : t('Правка'));
  $('toEdit').title = editor ? t('Закончить правку (Ctrl+E или Esc)') : t('Правка (Ctrl+E)');
  $('toEdit').classList.toggle('on', !!editor);
  $('tex').checked = localStorage.plain !== '1';
}

function setTextures(on) {
  $('tex').checked = on;
  localStorage.plain = on ? '0' : '1';
  viewer?.then(v => v.setTextures(on));
}

function say(text, button, action) {
  message.hidden = false;
  message.textContent = text;
  if (!button) return;
  const b = document.createElement('button');
  b.textContent = button;
  b.onclick = action;
  message.append(b);
}
const sayLater = (text, my) => setTimeout(() => my === token && message.hidden && cur && !cur.loaded && say(text), 250);
const fail = text => say(text, t('Открыть в другой программе'), () => post({ t: 'external', p: cur.p }));

// pictures
let z = 1, x = 0, y = 0, fitted = true;

async function showImage() {
  const my = token, file = cur;
  sayLater(t('Загружаю…'), my);
  const next = new Image();
  const attempt = url => { next.src = url; return next.decode(); };
  try {
    // A wrong extension or an odd flavour: let the host's decoder have a go.
    await attempt(imageUrl(file)).catch(e => my === token && file.k === 'image' ? attempt(mediaUrl('full', file)) : Promise.reject(e));
  } catch {
    if (my === token) { message.hidden = true; cur.loaded = true; fail(t('Не получилось прочитать картинку')); }
    return;
  }
  if (my !== token) return;
  cur.loaded = true;
  message.hidden = true;
  image.src = next.src;
  // An SVG without its own size reports nothing useful
  cur.w = next.naturalWidth || 1024;
  cur.h = next.naturalHeight || 1024;
  image.style.width = cur.w + 'px';
  image.style.height = cur.h + 'px';
  image.classList.toggle('opaque', /^(jpe?g|jpe|jfif|bmp|heic|heif)$/i.test(ext(cur)));
  cur.info = `${cur.w}×${cur.h}`;
  fit();
  image.hidden = false;
  updateBar();
  preload();
}

let warm = [];
function preload() {
  const n = seq.length, i = index();
  if (i < 0 || n < 2) return;
  warm = [1, -1].map(d => seq[(i + d + n) % n]).filter(f => (f.k === 'image' || f.k === 'decoded') && f.s < 6e7)
    .map(f => Object.assign(new Image(), { src: imageUrl(f) }));
}

const fitScale = () => Math.min(1 / devicePixelRatio, innerWidth / cur.w, innerHeight / cur.h);
function place() {
  // Keep the picture centred while it fits, and never let it leave the window when it does not.
  const clamp = (v, room) => room >= 0 ? room / 2 : Math.min(0, Math.max(room, v));
  x = clamp(x, innerWidth - cur.w * z);
  y = clamp(y, innerHeight - cur.h * z);
  image.style.transform = `translate(${x}px, ${y}px) scale(${z})`;
  image.style.imageRendering = z * devicePixelRatio >= 3 ? 'pixelated' : '';
}
function fit() { z = fitScale(); fitted = true; place(); }
function zoom(to, cx = innerWidth / 2, cy = innerHeight / 2) {
  to = Math.min(40, Math.max(Math.min(fitScale(), 0.05), to));
  x = cx - (cx - x) * to / z;
  y = cy - (cy - y) * to / z;
  z = to;
  fitted = false;
  place();
  cur.info = `${cur.w}×${cur.h}  ·  ${Math.round(z * devicePixelRatio * 100)}%`;
  updateBar();
}
image.addEventListener('wheel', e => { e.preventDefault(); zoom(z * Math.exp(-e.deltaY * 0.002), e.clientX, e.clientY); }, { passive: false });
image.addEventListener('pointerdown', e => { if (e.button === 0) { image.setPointerCapture(e.pointerId); image.classList.add('drag'); } });
image.addEventListener('pointermove', e => { if (image.classList.contains('drag')) { x += e.movementX; y += e.movementY; place(); } });
image.addEventListener('lostpointercapture', () => image.classList.remove('drag'));
image.addEventListener('dblclick', e => fitted ? zoom(1 / devicePixelRatio === z ? 2 * z : 1 / devicePixelRatio, e.clientX, e.clientY) : fit());
addEventListener('resize', () => { if (!image.hidden && cur?.w) fitted ? fit() : place(); });

// video
video.volume = +(localStorage.volume ?? 1);
video.muted = localStorage.muted === '1';
video.addEventListener('volumechange', () => { localStorage.volume = video.volume; localStorage.muted = video.muted ? '1' : '0'; });

const plays = () => cur?.k === 'video' || cur?.k === 'audio';

function showVideo(url, sound = false) {
  video.classList.toggle('sound', sound);
  video.loop = !sound;
  video.src = url;
  video.hidden = false;
  video.play().catch(() => { }); // failures arrive through the error event
}
video.addEventListener('loadedmetadata', () => {
  if (!cur || video.hidden) return;
  const sound = video.classList.contains('sound');
  if (!sound && !video.videoWidth) { // the picture's codec is unknown to Chromium, or there is no picture
    cur.soundOnly = true;
    return convert();
  }
  cur.loaded = true;
  cur.info = sound ? clock(video.duration) : `${video.videoWidth}×${video.videoHeight}`;
  updateBar();
});
video.addEventListener('error', () => { if (plays() && video.hasAttribute('src')) convert(); });
// A click on the picture pauses or plays; the control bar at the bottom keeps its own clicks.
video.addEventListener('click', e => {
  if (video.classList.contains('sound') || e.offsetY > video.clientHeight - 70) return;
  e.preventDefault();
  video.paused ? video.play() : video.pause();
});

function convert() {
  video.pause();
  video.removeAttribute('src');
  video.load();
  video.hidden = audio.hidden = true;
  if (cur.converted) return fail(t('Не получилось воспроизвести файл'));
  cur.converting = cur.converted = true;
  say(t('Формат старый или редкий, перекодирую через ffmpeg…'), t('Открыть в другой программе'), () => post({ t: 'external', p: cur.p }));
  post({ t: 'convert', p: cur.p });
}
function onConverted(m) {
  if (cur?.p !== m.p || !cur.converting) return;
  cur.converting = false;
  message.hidden = true;
  if (m.url) cur.k === 'audio' ? showAudio(m.url) : showVideo(m.url);
  else if (cur.soundOnly) showAudio(fileUrl(cur));
  else fail(t('Не получилось воспроизвести файл: {0}', m.why));
}

// sound
const wave = $('wave'), cover = $('cover');
let peaks = null;
const clock = s => isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '';

async function showAudio(url) {
  const my = token;
  peaks = null;
  cover.hidden = true;
  if (cur.k === 'audio') cover.src = mediaUrl('cover', cur);
  audio.hidden = false;
  drawWave();
  showVideo(url, true);
  try {
    const p = cur.s < 8e7 ? await readPeaks(url, 300) : null; // an audiobook can do without the picture
    if (my === token) { peaks = p; drawWave(); }
  } catch { } // playback has its own error handling
}
cover.addEventListener('load', () => cover.hidden = false);

/** Loudest sample in each of n equal slices. 8 kHz mono is plenty for a picture and light on memory. */
async function readPeaks(url, n) {
  const data = await (await fetch(url)).arrayBuffer();
  const ch = (await new OfflineAudioContext(1, 1, 8000).decodeAudioData(data)).getChannelData(0);
  const res = new Float32Array(n);
  for (let i = 0; i < ch.length; i++) {
    const k = Math.floor(i * n / ch.length), v = Math.abs(ch[i]);
    if (v > res[k]) res[k] = v;
  }
  const max = Math.max(...res) || 1;
  return res.map(v => v / max);
}
function paintPeaks(ctx, w, h, data, played) {
  const step = w / data.length, accent = theme.color('--accent'), rest = theme.color('--wave-rest');
  data.forEach((v, i) => {
    const bar = Math.max(2, v * h);
    ctx.fillStyle = i / data.length < played ? accent : rest;
    ctx.fillRect(i * step, (h - bar) / 2, Math.max(1, step * 0.6), bar);
  });
}
function drawWave() {
  if (audio.hidden) return;
  const w = wave.width = wave.clientWidth * devicePixelRatio, h = wave.height = wave.clientHeight * devicePixelRatio;
  paintPeaks(wave.getContext('2d'), w, h, peaks ?? new Float32Array(300), video.duration ? video.currentTime / video.duration : 0);
  if (!video.paused) requestAnimationFrame(drawWaveOnce);
}
let waveFrame = -1;
function drawWaveOnce(now) { if (now !== waveFrame) { waveFrame = now; drawWave(); } } // several wake-ups, one redraw
for (const e of ['play', 'pause', 'seeked']) video.addEventListener(e, drawWave);
addEventListener('resize', drawWave);
addEventListener('themechange', drawWave);
const seekWave = e => { if (video.duration) video.currentTime = Math.max(0, Math.min(0.999, e.offsetX / wave.clientWidth)) * video.duration; };
wave.addEventListener('pointerdown', e => { if (e.button === 0) { wave.setPointerCapture(e.pointerId); seekWave(e); } });
wave.addEventListener('pointermove', e => { if (e.buttons & 1) seekWave(e); });

// models
async function showModel() {
  const my = token, file = cur;
  model.hidden = false;
  sayLater(t('Загружаю…'), my);
  try {
    const v = await load3d();
    if (my !== token) return;
    const info = await v.load(fileUrl(file));
    if (my !== token) return;
    file.loaded = true;
    message.hidden = true;
    file.info = info;
    updateBar();
  } catch (e) {
    if (my !== token) return;
    console.error(e);
    file.loaded = true;
    model.hidden = true;
    fail(t('Не получилось открыть модель: {0}', e.message));
  }
}

// documents: PDF, docx, tables, text
let reader = null;
const isDoc = f => ['pdf', 'doc', 'sheet', 'text'].includes(f?.k);

async function showDoc() {
  const my = token, file = cur;
  sayLater(t('Загружаю…'), my);
  try {
    const docs = await import('./build/docs.js');
    if (my !== token) return;
    doc.hidden = false;
    doc.scrollTop = doc.scrollLeft = 0;
    doc.style.fontSize = (localStorage.docSize ?? 14) + 'px';
    body.classList.add('reading');
    const opened = await docs.open(file.k, fileUrl(file), ext(file).toLowerCase(), doc, info => {
      if (my === token) { file.info = info; updateBar(); }
    }, () => my !== token);
    if (my !== token) return opened?.close?.();
    reader = opened;
    file.loaded = true;
    message.hidden = true;
    doc.focus({ preventScroll: true });
    if (pendingEdit === file.p) { pendingEdit = null; startEdit(); }
  } catch (e) {
    if (my !== token) return;
    console.error(e);
    file.loaded = true;
    doc.hidden = true;
    body.classList.remove('reading');
    fail(e.name === 'PasswordException' || /password|encrypt/i.test(e.message) ? t('Файл под паролем, такие не открываю') : t('Не получилось открыть файл: {0}', e.message));
  }
}
function zoomDoc(k) {
  if (reader?.zoom) return reader.zoom(k);
  const size = k ? Math.max(8, Math.min(40, parseFloat(doc.style.fontSize) * k)) : 14;
  doc.style.fontSize = size + 'px';
  localStorage.docSize = size;
}
doc.addEventListener('wheel', e => { if (e.ctrlKey) { e.preventDefault(); zoomDoc(Math.exp(-e.deltaY * 0.001)); } }, { passive: false });
const scrollDoc = y => doc.scrollBy({ top: y, behavior: Math.abs(y) > 100 ? 'smooth' : 'auto' });

// ---- folder grid ----

let sel = 0, observer;
const items = () => tiles.querySelectorAll('.tile');

function openGrid(from) {
  video.pause();
  grid.hidden = false;
  renderGrid(true, typeof from === 'string' ? from : null);
}
function closeGrid() { grid.hidden = true; tiles.replaceChildren(); observer?.disconnect(); thumbQueue.length = 0; }

function renderGrid(reset, from) {
  let selected = reset ? cur?.p : items()[sel]?.dataset.p;
  if (from && [...list.folders, ...list.files].some(f => f.p === from)) selected = from;
  if (want && [...list.folders, ...list.files].some(f => f.p.toLowerCase() === want.toLowerCase())) {
    selected = [...list.folders, ...list.files].find(f => f.p.toLowerCase() === want.toLowerCase()).p;
    want = null;
  }
  const scroll = tiles.scrollTop;
  observer?.disconnect();
  thumbQueue.length = 0;
  observer = new IntersectionObserver(es => es.forEach(e => {
    if (!e.isIntersecting) return;
    observer.unobserve(e.target);
    loadThumb(e.target.firstChild, e.target.file);
  }), { root: tiles, rootMargin: '300px' });

  $('path').textContent = '\u200e' + (list.title || t('Этот компьютер')) + '\u200e';
  $('path').title = list.title;
  $('up').disabled = list.parent == null;
  showFilters();
  if (reset) post({ t: 'title', v: list.title || 'canOpen' });

  const rows = view === 'list';
  tiles.classList.toggle('list', rows);
  $('columns').hidden = !rows;
  $('sort').hidden = rows; // the columns do it there
  label($('view'), rows ? 'tiles' : 'list', rows ? t('Превьюшки') : t('Списком'));

  const make = (cls, o) => {
    const b = document.createElement('button');
    b.className = 'tile ' + cls;
    b.dataset.p = o.p;
    b.title = o.n;
    b.tabIndex = -1;
    const s = document.createElement('span');
    s.textContent = o.n;
    const cell = text => Object.assign(document.createElement('em'), { textContent: text });
    b.append(s, cell(o.s == null ? '' : size(o.s)), cell(o.m ? dates.format(o.m) : ''));
    if (cls === 'folder') b.prepend(document.createElement('u'));
    return b;
  };
  const out = list.folders.map(f => make('folder', f));
  if (out.length) out.push(Object.assign(document.createElement('div'), { className: 'break' }));
  for (const f of shown) {
    const b = make('file ' + f.k, f), pic = document.createElement('div'), label = document.createElement('i');
    pic.className = 'pic';
    label.textContent = f.n.includes('.') ? ext(f) : t('файл');
    pic.append(label);
    b.prepend(pic);
    b.file = f;
    out.push(b);
    if (f.k !== 'archive' && f.k !== 'other') observer.observe(b);
  }
  if (!shown.length && list.dir)
    out.push(Object.assign(document.createElement('div'), { className: 'none', textContent: only ? t('Таких файлов здесь нет') : t('Здесь нечего показать') }));
  tiles.replaceChildren(...out);

  const all = [...items()];
  const found = all.findIndex(b => b.dataset.p === selected);
  const firstFile = shown.length ? list.folders.length : 0;
  const alive = new Set(all.map(b => b.dataset.p));
  for (const p of marks) if (!alive.has(p)) marks.delete(p);
  showMarks();
  select(found >= 0 ? found : firstFile, found >= 0 && reset ? 'center' : null);
  if (!reset) tiles.scrollTop = scroll;
  else if (found < 0) tiles.scrollTop = 0;
  if (found >= 0 && !reset) all[found].scrollIntoView({ block: 'nearest' });
  if (pendingRename && all[found]?.dataset.p === pendingRename) { pendingRename = null; rename(); }
  $('unpack').hidden = !list.archive || !items().length;
  $('files').hidden = !list.dir || !!list.archive;
}

function select(i, block = 'nearest') {
  const all = items();
  all[sel]?.classList.remove('sel');
  sel = Math.max(0, Math.min(all.length - 1, i));
  all[sel]?.classList.add('sel');
  if (block) all[sel]?.scrollIntoView({ block });
}
function activate(b) {
  if (!b) return;
  if (b.file?.k === 'other') toast(t('Не умею открывать {0}', b.file.n));
  else if (b.file && b.file.k !== 'archive') show(b.file);
  else post({ t: 'open', p: b.dataset.p });
}

// Marked tiles: what Ctrl+C, dragging and saving work with
const marks = new Set();
let anchor = 0;
function showMarks() {
  for (const b of items()) b.classList.toggle('mark', marks.has(b.dataset.p));
  $('copy').hidden = !marks.size;
  $('save').hidden = !marks.size && (!list.archive || !items().length);
  label($('save'), 'save', marks.size ? t('Сохранить в… ({0})', marks.size) : only ? t('Извлечь показанное…') : t('Извлечь всё…'));
}
function markRange(to) {
  const all = [...items()];
  marks.clear();
  for (let i = Math.min(anchor, to); i <= Math.max(anchor, to); i++) if (all[i]) marks.add(all[i].dataset.p);
  showMarks();
}
const unmark = () => { marks.clear(); showMarks(); };
const marked = () => marks.size ? [...marks] : [items()[sel]?.dataset.p].filter(Boolean);
const copyFiles = ps => ps.length && post({ t: 'copy', ps });
function saveFiles() {
  if (marks.size) post({ t: 'save', ps: [...marks] });
  else post({ t: 'save', ps: [...items()].map(b => b.dataset.p), into: list.archive });
}

let grab = null, dragged = false;
tiles.addEventListener('pointerdown', e => {
  const b = e.button === 0 && e.target.closest('.tile');
  dragged = false;
  grab = b ? { b, x: e.clientX, y: e.clientY } : null;
});
tiles.addEventListener('pointermove', e => {
  if (!grab || !(e.buttons & 1) || Math.hypot(e.clientX - grab.x, e.clientY - grab.y) < 8) return;
  const p = grab.b.dataset.p;
  grab = null;
  dragged = true;
  if (list.dir) post({ t: 'drag', ps: marks.has(p) ? [...marks] : [p] });
});
tiles.addEventListener('click', e => {
  const b = e.target.closest('.tile');
  if (dragged) { dragged = false; return; }
  if (!b) return unmark();
  const i = [...items()].indexOf(b);
  if (e.shiftKey) { select(i, null); markRange(i); }
  else if (e.ctrlKey) {
    marks.has(b.dataset.p) ? marks.delete(b.dataset.p) : marks.add(b.dataset.p);
    select(i, null);
    anchor = i;
    showMarks();
  } else activate(b);
});

/** Up and down go by what is on screen, since folders and files have rows of different length. */
function moveVertical(d) {
  const all = [...items()], a = all[sel];
  if (!a) return;
  const mid = a.offsetLeft + a.offsetWidth / 2;
  let row = null, best = null;
  for (let i = sel + d; i >= 0 && i < all.length; i += d) {
    const b = all[i];
    if (b.offsetTop === a.offsetTop) continue;
    row ??= b.offsetTop;
    if (b.offsetTop !== row) break;
    const dist = Math.abs(b.offsetLeft + b.offsetWidth / 2 - mid);
    if (!best || dist < best.dist) best = { i, dist };
  }
  if (best) select(best.i);
}

const drawable = f => f.k === 'model' || f.k === 'video' || (f.k === 'audio' && f.s < 3e7) || f.k === 'text' || (f.k === 'pdf' && f.s < 1e8);
function loadThumb(pic, f) {
  const img = new Image();
  img.onload = () => putThumb(pic, f, img);
  img.onerror = () => { if (drawable(f)) { thumbQueue.push({ pic, f }); pumpThumbs(); } };
  img.src = mediaUrl('thumb', f);
}
function putThumb(pic, f, img) {
  pic.replaceChildren(img);
  if (f.k === 'image') return;
  pic.append(Object.assign(document.createElement('b'), { textContent: ext(f) }));
}

// No thumbnail from Windows (all models, some video): draw it here, one at a time; the host keeps it on disk.
const thumbQueue = [];
let pumping = false;
async function pumpThumbs() {
  if (pumping) return;
  pumping = true;
  while (thumbQueue.length) {
    const { pic, f } = thumbQueue.shift();
    try {
      const d = await (f.k === 'video' ? videoThumb(fileUrl(f)) : f.k === 'audio' ? audioThumb(fileUrl(f))
        : f.k === 'pdf' || f.k === 'text' ? import('./build/docs.js').then(m => m.thumb(f.k, fileUrl(f))).then(toDataUrl) : import('./build/viewer3d.js').then(m => m.renderThumb(fileUrl(f))));
      post({ t: 'thumb', p: f.p, v: version(f), d });
      putThumb(pic, f, Object.assign(new Image(), { src: d }));
    } catch (e) { console.warn(f.n, e); } // the tile keeps its label
  }
  pumping = false;
}

const toDataUrl = async canvas => {
  const b = await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 });
  return new Promise(done => { const r = new FileReader(); r.onload = () => done(r.result); r.readAsDataURL(b); });
};
async function audioThumb(url) {
  const c = new OffscreenCanvas(320, 180);
  paintPeaks(c.getContext('2d'), 320, 180, await readPeaks(url, 50), 1);
  return toDataUrl(c);
}
function videoThumb(url) {
  return new Promise((done, failed) => {
    const v = document.createElement('video');
    const stop = () => { clearTimeout(timer); v.removeAttribute('src'); v.load(); };
    const timer = setTimeout(() => { stop(); failed(Error('timeout')); }, 8000);
    v.crossOrigin = 'anonymous';
    v.muted = true;
    v.onerror = () => { if (v.hasAttribute('src')) { stop(); failed(Error('not playable')); } };
    v.onloadedmetadata = () => { v.currentTime = Math.min(1, v.duration / 3) || 0; };
    v.onseeked = () => {
      const k = Math.min(1, 320 / Math.max(v.videoWidth, v.videoHeight));
      const c = new OffscreenCanvas(Math.round(v.videoWidth * k) || 1, Math.round(v.videoHeight * k) || 1);
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      stop();
      toDataUrl(c).then(done, failed);
    };
    v.src = url;
  });
}

// ---- input ----

const toggleGrid = () => grid.hidden ? openGrid() : activate(items()[sel]);
const up = () => { if (list.parent != null) post({ t: 'open', p: list.parent }); };
const full = () => post({ t: 'fullscreen' });
function escape() {
  if (!grid.hidden && marks.size) return unmark();
  if (grid.hidden || !cur) return post({ t: 'escape' });
  if (index() >= 0) show(seq[index()]); else post({ t: 'open', p: cur.p }); // we wandered off to another folder
}
function pause() {
  if (plays()) video.paused ? video.play() : video.pause();
  else if (cur?.k === 'model') viewer?.then(v => v.togglePause());
  else if (isDoc(cur)) scrollDoc(doc.clientHeight * 0.9);
  else step(1);
}
const seek = d => { if (video.duration) video.currentTime = Math.max(0, Math.min(video.duration - 0.05, video.currentTime + d)); };
const volume = d => { video.muted = false; video.volume = Math.max(0, Math.min(1, video.volume + d)); };
const zoomBy = k => { if (!image.hidden) zoom(z * k); else if (isDoc(cur)) zoomDoc(k); };
const page = d => isDoc(cur) ? scrollDoc(d * doc.clientHeight * 0.9) : step(d);

const stageKeys = {
  ArrowRight: e => e.shiftKey && plays() ? seek(5) : step(1),
  ArrowLeft: e => e.shiftKey && plays() ? seek(-5) : step(-1),
  PageDown: () => page(1), PageUp: () => page(-1),
  ArrowUp: () => isDoc(cur) ? scrollDoc(-60) : plays() ? volume(0.1) : zoomBy(1.25),
  ArrowDown: () => isDoc(cur) ? scrollDoc(60) : plays() ? volume(-0.1) : zoomBy(0.8),
  Home: () => isDoc(cur) ? scrollDoc(-1e9) : show(seq[0]), End: () => isDoc(cur) ? scrollDoc(1e9) : show(seq.at(-1)),
  Space: pause, KeyM: () => { video.muted = !video.muted; },
  Equal: () => zoomBy(1.25), NumpadAdd: () => zoomBy(1.25), Minus: () => zoomBy(0.8), NumpadSubtract: () => zoomBy(0.8),
  Digit0: () => { if (!image.hidden) fit(); else if (isDoc(cur)) zoomDoc(0); else viewer?.then(v => v.frame()); },
  Digit1: () => { if (!image.hidden) zoom(1 / devicePixelRatio); },
  KeyW: () => { if (cur?.k === 'model') viewer?.then(v => v.toggleWireframe()); },
  KeyR: () => { if (cur?.k === 'model') viewer?.then(v => v.toggleSpin()); },
  KeyT: () => { if (cur?.k === 'model') setTextures(!$('tex').checked); },
  KeyE: () => cur && post({ t: 'reveal', p: cur.p }),
  Backspace: openGrid,
};
// Arrows move; with Shift they also mark everything on the way
const move = go => e => {
  if (!e.shiftKey) { go(); anchor = sel; return; }
  if (!marks.size) anchor = sel;
  go();
  markRange(sel);
};
const gridKeys = {
  ArrowRight: move(() => select(sel + 1)), ArrowLeft: move(() => select(sel - 1)),
  ArrowDown: move(() => moveVertical(1)), ArrowUp: move(() => moveVertical(-1)),
  PageDown: () => { for (let i = 0; i < 3; i++) moveVertical(1); }, PageUp: () => { for (let i = 0; i < 3; i++) moveVertical(-1); },
  Home: () => select(0), End: () => select(Infinity),
  Space: toggleGrid, Backspace: up, KeyV: () => toggleView(),
  ...Object.fromEntries(filters.map((_, i) => ['Digit' + (i + 1), () => setFilter(i)])),
  KeyE: () => { const b = items()[sel]; if (b) post({ t: 'reveal', p: b.dataset.p }); },
  F2: () => rename(),
  Delete: () => recycle(),
};
// Capture phase: the video's own controls must not eat arrows and space.
addEventListener('keydown', e => {
  if (!assoc.hidden) { // the window has the keyboard to itself
    if (e.code === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAssoc(); }
    return;
  }
  if (document.querySelector('.modal') || e.target.closest?.('.rename')) return; // a dialog or a name being typed
  if (editor || starting) return editKey(e);
  const common = { Escape: escape, F11: full, KeyF: full, KeyO: () => post({ t: 'dialog' }) };
  const empty = body.classList.contains('empty');
  if (e.altKey) return;
  if (e.ctrlKey && e.code !== 'KeyO') {
    if (e.code === 'KeyC' && !getSelection().isCollapsed && grid.hidden) return; // text in a document
    const folderKeys = !grid.hidden && list.dir && !list.archive && {
      KeyN: () => e.shiftKey ? newFolder() : newText(), KeyV: () => pasteImage(),
    };
    const own = e.code === 'KeyE' && grid.hidden && cur ? startEdit : folderKeys?.[e.code];
    if (own && !empty) { e.preventDefault(); own(); return; }
    if (empty || (e.code !== 'KeyC' && e.code !== 'KeyA')) return;
    if (e.code === 'KeyC') copyFiles(grid.hidden ? [cur.p] : marked());
    else if (!grid.hidden) { for (const b of items()) marks.add(b.dataset.p); showMarks(); }
    else if (isDoc(cur)) getSelection().selectAllChildren(doc);
    e.preventDefault();
    return;
  }
  const onButton = e.target.closest?.('button');
  if (empty && onButton && (e.code === 'Enter' || e.code === 'Space')) return;
  const keys = empty ? { Enter: () => post({ t: 'dialog' }) }
    : { Enter: toggleGrid, NumpadEnter: toggleGrid, ...(grid.hidden ? stageKeys : gridKeys) };
  const action = common[e.code] ?? keys[e.code];
  if (!action) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat && !/^(Arrow|Page)|Equal|Minus|Numpad[AS]/.test(e.code)) return;
  action(e);
}, true);
// Mouse back and forward buttons
addEventListener('mouseup', e => { if (e.button > 2) { e.preventDefault(); grid.hidden ? step(e.button === 4 ? 1 : -1) : e.button === 3 && up(); } });

// ---- edit mode ----

const editClass = { video: 'ed-video', audio: 'ed-audio', image: 'ed-image', decoded: 'ed-image', model: 'ed-model', text: 'ed-text' };
async function startEdit() {
  if (editor || starting || !cur || !grid.hidden) return;
  if (!canEdit(cur)) return toast(t('Этот файл пока не правится'));
  if (!cur.loaded) return toast(t('Подождите, файл ещё открывается'));
  starting = true;
  const my = token, file = cur;
  try {
    const m = await loadEdit();
    const ctx = {
      file, url: plays() ? video.currentSrc || fileUrl(file) : fileUrl(file),
      stage: $('stage'), video, image, model, doc,
      viewer: file.k === 'model' ? await load3d() : null,
      dirty: d => { post({ t: 'dirty', v: d }); updateBar(); },
      opened: p => { if (my !== token || leaving) return; closeEditor(false); post({ t: 'open', p }); },
      say: text => { if (text) say(text); else message.hidden = true; },
      info: text => { file.info = text; updateBar(); },
      setTextures, texturesChanged: () => viewer?.then(v => { $('tex').checked = v.textures; }),
    };
    if (file.k === 'audio') { video.pause(); audio.hidden = true; video.hidden = true; }
    body.classList.add('editing', editClass[file.k]);
    const e = await m.start(ctx);
    if (my !== token) { e.close(); return; }
    editor = e;
  } catch (err) {
    console.error(err);
    if (my === token) { message.hidden = true; restoreStage(); toast(err.message); }
  } finally {
    starting = false;
    if (my === token && !editor) body.classList.remove('editing', ...Object.values(editClass));
    updateBar();
  }
}
/** Shows again what the editor hid, when the file stays on the stage. */
function restoreStage() {
  if (cur?.k === 'audio') { audio.hidden = false; video.hidden = false; drawWave(); }
}
function closeEditor(restore = true) {
  if (!editor) return;
  const e = editor;
  editor = null;
  e.close();
  body.classList.remove('editing', ...Object.values(editClass));
  post({ t: 'dirty', v: false });
  if (restore) restoreStage();
  updateBar();
}
/** Asks about unsaved edits and saves them if told to. False if the user wants to stay. */
async function mayLeave() {
  if (!editor?.dirty()) return true;
  const a = await (await loadEdit()).askUnsaved(cur.n);
  if (a !== 'save') return a !== null;
  leaving = true;
  try { return !!(await editor.save()); } finally { leaving = false; }
}
/** Leaves edit mode, asking about unsaved edits first. False if the user wants to stay. */
async function stopEdit() {
  if (!editor) return true;
  if (!(await mayLeave())) return false;
  closeEditor();
  return true;
}
async function onCloseAsk() { if (await mayLeave()) post({ t: 'closeNow' }); }
function editKey(e) {
  const stop = () => { e.preventDefault(); e.stopPropagation(); };
  if (starting) return stop();
  const ctrl = e.ctrlKey;
  if (ctrl && e.code === 'KeyE') { stop(); stopEdit(); return; }
  if (ctrl && e.code === 'KeyS' && !e.shiftKey) { stop(); editor.save(); return; }
  if (ctrl && (e.code === 'PageUp' || e.code === 'PageDown')) { stop(); step(e.code === 'PageDown' ? 1 : -1); return; }
  if (e.code === 'F11') { stop(); full(); return; }
  const r = editor.keydown(e);
  if (r === 'native') return;
  if (r) return stop();
  if (e.code === 'Escape') { stop(); stopEdit(); return; }
  if (e.code === 'KeyF' && !ctrl && !e.altKey) { stop(); full(); return; }
  if (!e.target.closest?.('input, select, textarea, .cm-editor')) e.preventDefault(); // nothing leaks to the viewer's own keys
}

// ---- files in the folder ----

const call = async (fn, a) => (await loadEdit()).call(fn, a);
const failed = async (e, what) => (await loadEdit()).showError(e, what);
const inFolder = () => list.dir && !list.archive;
/** Selects a file or folder just made: now if the folder already shows it, else once it does. */
function reveal(p, andRename = false) {
  const i = [...items()].findIndex(b => b.dataset.p.toLowerCase() === p.toLowerCase());
  if (i >= 0 && !grid.hidden) { select(i); if (andRename) rename(); return; }
  want = p;
  if (andRename) pendingRename = p;
}

function rename() {
  const b = items()[sel];
  if (!b || !inFolder()) return;
  const span = b.querySelector('span'), old = span.textContent;
  const input = Object.assign(document.createElement('input'), { className: 'rename', value: old, spellcheck: false });
  span.replaceWith(input);
  input.focus();
  const dot = b.classList.contains('folder') ? -1 : old.lastIndexOf('.');
  input.setSelectionRange(0, dot > 0 ? dot : old.length);
  let done = false;
  const finish = async ok => {
    if (done) return;
    done = true;
    input.replaceWith(span);
    const name = input.value.trim();
    if (!ok || !name || name === old) return;
    try { reveal(await call('rename', { p: b.dataset.p, name })); span.textContent = name; }
    catch (e) { failed(e, t('Не получилось переименовать')); }
  };
  input.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.code === 'Enter' || e.code === 'NumpadEnter') { e.preventDefault(); finish(true); }
    else if (e.code === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('pointerdown', e => e.stopPropagation());
  input.addEventListener('click', e => e.stopPropagation());
}
async function recycle() {
  const ps = marked();
  if (!ps.length || !inFolder()) return;
  if (ps.length > 1) {
    const m = await loadEdit();
    if (!(await m.ask(t('В Корзину'), tn('Убрать в Корзину {0} файл?|Убрать в Корзину {0} файла?|Убрать в Корзину {0} файлов?', ps.length), [[t('В Корзину'), true, true], ['|'], [t('Отмена'), false]]))) return;
  }
  const i = sel;
  try { await call('recycle', { ps }); unmark(); select(i); }
  catch (e) { failed(e, t('Не получилось удалить')); }
}
async function transfer(move) {
  const ps = marked();
  if (!ps.length) return;
  try { const to = await call('transfer', { ps, move }); if (to) toast(move ? t('Перемещено в {0}', to) : t('Скопировано в {0}', to)); }
  catch (e) { failed(e, move ? t('Не получилось переместить') : t('Не получилось скопировать')); }
}
async function newFolder() {
  if (!inFolder()) return;
  try { reveal(await call('mkdir', { dir: list.dir }), true); }
  catch (e) { failed(e, t('Не получилось создать папку')); }
}
async function newText() {
  if (!inFolder()) return;
  try { pendingEdit = await call('newText', { dir: list.dir }); post({ t: 'open', p: pendingEdit }); }
  catch (e) { failed(e, t('Не получилось создать файл')); }
}
async function pasteImage() {
  if (!inFolder()) return;
  try {
    const p = await call('pasteImage', { dir: list.dir });
    if (!p) return toast(t('В буфере обмена нет картинки'));
    reveal(p);
    toast(t('Сохранено: {0}', p.split('\\').pop()));
  } catch (e) { failed(e, t('Не получилось вставить')); }
}
async function pack() {
  const ps = marked();
  if (!ps.length || !inFolder()) return;
  const m = await loadEdit();
  const first = ps[0].split('\\').pop();
  const name = m.el('input', { type: 'text', value: ps.length === 1 ? first.replace(/\.[^.]+$/, '') : list.dir.split('\\').pop() || t('Архив'), spellcheck: false });
  const format = m.select([['zip', 'ZIP'], ['tgz', 'TAR.GZ']], localStorage.packFormat ?? 'zip');
  const level = m.select([[0, t('Быстро')], [1, t('Обычно')], [2, t('Максимум')]], localStorage.packLevel ?? 1);
  const body = m.el('div', {}, m.field(t('Имя'), name), m.field(t('Формат'), format), m.field(t('Сжатие'), level),
    m.el('p', { className: 'hint', textContent: ps.length === 1 ? first : t('Файлов и папок: {0}', ps.length) }));
  const go = await m.dialog(t('Упаковать в архив'), body, [[t('Упаковать'), true, true], ['|'], [t('Отмена'), false]]);
  if (!go) return;
  localStorage.packFormat = format.value;
  localStorage.packLevel = level.value;
  try {
    const out = await m.job(t('Упаковываю…'), progress => m.call('zip', { ps, dir: list.dir, name: name.value, format: format.value, level: +level.value }, progress));
    if (out) { reveal(out); toast(t('Готово: {0}', out.split('\\').pop())); }
  } catch (e) { failed(e, t('Не получилось упаковать')); }
}
async function unpackHere() {
  try {
    const to = await call('extractHere', { ps: [...items()].map(b => b.dataset.p) });
    toast(t('Распаковано в {0}', to));
  } catch (e) { failed(e, t('Не получилось распаковать')); }
}

const menu = $('filesMenu');
const menuItems = [
  [t('Переименовать'), 'F2', rename, () => !!items()[sel], 'rename'],
  [t('В Корзину'), 'Del', recycle, () => !!items()[sel], 'trash'],
  [t('Копировать в…'), '', () => transfer(false), () => !!items()[sel], 'copy'],
  [t('Переместить в…'), '', () => transfer(true), () => !!items()[sel], 'move'],
  [t('Упаковать в архив…'), '', pack, () => !!items()[sel], 'pack'],
  null,
  [t('Новая папка'), 'Ctrl+Shift+N', newFolder, () => true, 'newFolder'],
  [t('Новый текстовый файл'), 'Ctrl+N', newText, () => true, 'newText'],
  [t('Вставить картинку из буфера'), 'Ctrl+V', pasteImage, () => true, 'image'],
];
function openMenu() {
  menu.replaceChildren(...menuItems.map(it => it ? tag('button', { disabled: !it[3](), onclick: () => { menu.hidden = true; it[2](); } },
    icon(it[4]), tag('span', { textContent: it[0] }), tag('small', { textContent: it[1] })) : document.createElement('hr')));
  popUnder(menu, $('files'));
}
/** Shows a menu under its button, right edges together. */
function popUnder(m, b) {
  const r = b.getBoundingClientRect();
  m.style.top = r.bottom + 4 + 'px';
  m.style.right = innerWidth - r.right + 'px';
  m.hidden = false;
}
addEventListener('pointerdown', e => {
  if (!menu.hidden && !e.target.closest('#filesMenu, #files')) menu.hidden = true;
  if (!prefsMenu.hidden && !e.target.closest('#prefsMenu, #settings')) prefsMenu.hidden = true;
}, true);

// ---- language and theme ----
const prefsMenu = $('prefsMenu');
const where = () => (grid.hidden && cur ? cur.p : list.dir) || '';
function langSelect() {
  const s = tag('select', { onchange: () => setLang(s.value, where()) },
    tag('option', { value: 'auto', textContent: t('Как в системе') + ' (' + LANGS[autoLang] + ')' }),
    ...Object.entries(LANGS).map(([k, v]) => tag('option', { value: k, textContent: v })));
  s.value = chosen();
  return s;
}
function themeSelect() {
  const s = tag('select', { className: 'themePick', onchange: () => { theme.set(s.value); for (const x of document.querySelectorAll('.themePick')) x.value = s.value; } },
    ...[['auto', t('Как в системе')], ['light', t('Светлая')], ['dark', t('Тёмная')]].map(([v, l]) => tag('option', { value: v, textContent: l })));
  s.value = theme.mode();
  return s;
}
function openPrefs() {
  prefsMenu.replaceChildren(
    tag('label', {}, icon('globe'), tag('span', { textContent: t('Язык') }), langSelect()),
    tag('label', {}, icon('theme'), tag('span', { textContent: t('Тема') }), themeSelect()),
    document.createElement('hr'),
    tag('button', { onclick: () => { prefsMenu.hidden = true; post({ t: 'assoc' }); } }, icon('link'), tag('span', { textContent: t('Какие файлы открывать здесь') })));
  popUnder(prefsMenu, $('settings'));
}
$('langPick').replaceWith(Object.assign(langSelect(), { id: 'langPick', title: t('Язык') }));
$('themePick').replaceWith(Object.assign(themeSelect(), { id: 'themePick', title: t('Тема') }));

const click = (id, f) => $(id).addEventListener('click', () => { f(); $(id).blur(); });
click('prev', () => step(-1));
click('next', () => step(1));
click('toGrid', async () => { if (await stopEdit()) openGrid(); });
click('toEdit', () => editor ? stopEdit() : startEdit());
click('files', () => menu.hidden ? openMenu() : (menu.hidden = true));
click('unpack', unpackHere);
click('toFull', full);
click('up', up);
click('copy', () => copyFiles([...marks]));
click('save', saveFiles);
function sortBy(s, back) {
  localStorage.sort = sort = s;
  localStorage.reverse = (reverse = back) ? '1' : '0';
  sortFiles();
  renderGrid(false);
}
function toggleView() {
  localStorage.view = view = view === 'list' ? 'tiles' : 'list';
  renderGrid(false);
  select(sel, 'center');
}
click('sort', () => sortBy({ date: 'name', name: 'size', size: 'date' }[sort], false));
click('view', toggleView);
$('columns').addEventListener('click', e => {
  const s = e.target.dataset.sort;
  if (s) { sortBy(s, s === sort && !reverse); e.target.blur(); }
});
click('dialog', () => post({ t: 'dialog' }));
$('tex').addEventListener('change', e => { setTextures(e.target.checked); e.target.blur(); });
click('register', () => post({ t: 'assoc' }));
click('settings', () => prefsMenu.hidden ? openPrefs() : (prefsMenu.hidden = true));

// ---- which files open here ----
const assoc = $('assoc');
const picked = new Set();
const openGroups = new Set(); // groups whose single types are shown
let assocState = null; // { groups, first, done }

const types = n => tn('{0} тип|{0} типа|{0} типов', n);

function openAssoc(m) {
  const reopened = assoc.hidden;
  assocState = { groups: m.groups, first: m.first ?? (!reopened && assocState?.first), done: !!m.applied, policy: m.policy, forced: m.forced };
  if (!m.applied) {
    picked.clear();
    for (const g of m.groups) for (const x of g.exts) if (m.first || x.on) picked.add(x.e);
  }
  renderAssoc();
  if (m.applied && m.forced == null && !waiting().length) {
    closeAssoc();
    toast(picked.size ? t('Готово') : t('Программа больше не открывает файлы двойным кликом'));
    return;
  }
  assoc.hidden = false;
  $('assocOk').focus();
}

/** Ticked types that some other program still opens: only the user can switch them, in Windows Settings. */
const waiting = () => assocState.groups.flatMap(g => g.exts).filter(x => picked.has(x.e) && !x.def && x.app);

function renderAssoc() {
  const { groups, first, done } = assocState;
  $('assocTitle').textContent = first && !done ? t('Открывать эти файлы здесь?') : t('Какие файлы открывать здесь');
  $('assocLead').textContent = first && !done
    ? t('Отметь, что открывать двойным кликом в canOpen. Поменять можно потом кнопкой ⚙ в папке.')
    : t('Отметь группы, которые открывать здесь двойным кликом.');
  $('groups').replaceChildren(...groups.map(g => {
    const box = tag('input', { type: 'checkbox' });
    const chips = g.exts.map(x => tag('button', {
      className: 'ext' + (x.def ? ' def' : ''), textContent: x.e.slice(1),
      title: x.def ? t('Открывается здесь') : x.app ? t('Сейчас открывает: ') + x.app : t('Сейчас ничем не открывается'),
      onclick: () => { picked.has(x.e) ? picked.delete(x.e) : picked.add(x.e); sync(); },
    }));
    box.onchange = () => { for (const x of g.exts) box.checked ? picked.add(x.e) : picked.delete(x.e); sync(); };
    const sync = () => {
      const n = g.exts.filter(x => picked.has(x.e)).length;
      box.checked = n === g.exts.length;
      box.indeterminate = n > 0 && n < g.exts.length;
      chips.forEach((c, i) => { c.classList.toggle('on', picked.has(g.exts[i].e)); c.setAttribute('aria-pressed', picked.has(g.exts[i].e)); });
    };
    sync();
    const here = g.exts.filter(x => x.def).length;
    const list = tag('div', { className: 'exts', hidden: !openGroups.has(g.name) }, ...chips);
    const more = tag('button', { className: 'more', textContent: t('типы'), 'aria-expanded': !list.hidden,
      title: t('Выбрать отдельные типы. Зелёная точка: тип уже открывается здесь') });
    more.onclick = () => { list.hidden = !list.hidden; openGroups[list.hidden ? 'delete' : 'add'](g.name); more.setAttribute('aria-expanded', !list.hidden); };
    return tag('div', { className: 'group' },
      tag('label', {}, box, g.name),
      tag('span', { className: 'state', textContent: here === g.exts.length ? t('все открываются здесь') : here ? t('здесь {0} из {1}', here, g.exts.length) : types(g.exts.length) }),
      more, list);
  }));

  const { policy, forced } = assocState;
  const left = done && forced == null ? waiting() : [];
  let note = '';
  assocState.force = !!policy; // while our policy holds types, every change has to go through it
  if (forced === 0) note = picked.size
    ? t('Готово. Windows закрепит отмеченные группы за canOpen, когда ты выйдешь из системы и войдёшь снова, и будет держать их так при каждом входе.')
    : t('Закрепление снято. Windows перестанет его применять после выхода из системы и нового входа.');
  else if (forced === 1223) note = t('Отменено: без прав администратора закрепить не выйдет.');
  else if (forced === 2) note = t('На этом компьютере уже задана другая политика привязки файлов, например рабочая. Её я не трогаю.');
  else if (forced != null) note = t('Не получилось закрепить (код {0}).', forced);
  else if (left.length) {
    const apps = [...new Set(left.map(x => x.app))];
    note = t('Сохранено. Но {0} пока держат другие программы ({1}).', types(left.length), apps.slice(0, 3).join(', ') + (apps.length > 3 ? t(' и другие') : '')) + ' '
      + t('Windows не даёт программам забирать их самим. Можно закрепить разом: один раз нужны права администратора, сработает после повторного входа в Windows.');
    assocState.force = true;
  } else if (policy && !done) note = t('Группы закреплены за canOpen политикой Windows. Изменения тоже попросят права администратора и вступят в силу после повторного входа.');
  $('assocNote').hidden = !note;
  $('assocNote').textContent = note;
  const finished = forced != null;
  $('assocOk').hidden = finished && forced === 0;
  $('assocOk').textContent = left.length ? t('Закрепить разом') : assocState.force ? t('Применить (права администратора)') : t('Применить');
  $('assocWin').hidden = first || !left.length;
  $('assocClose').textContent = left.length || finished ? t('Готово') : first ? t('Не сейчас') : t('Закрыть');
}

function closeAssoc() {
  if (assocState?.first && !assocState.done) post({ t: 'assocLater' });
  assoc.hidden = true;
}
click('assocOk', () => post({ t: assocState.force ? 'assocForce' : 'assocSet', on: [...picked] }));
click('assocWin', () => post({ t: 'defaults' }));
click('assocClose', closeAssoc);
assoc.addEventListener('click', e => { if (e.target === assoc) closeAssoc(); });

// Overlay goes away when the mouse rests
let idle;
function wake() {
  body.classList.remove('idle');
  clearTimeout(idle);
  idle = setTimeout(() => body.classList.add('idle'), 1800);
}
addEventListener('pointermove', wake);
addEventListener('pointerdown', wake);
wake();

let toastTimer, busyToast = false;
function toast(text, busy = false) {
  busyToast = busy;
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  if (!busy) toastTimer = setTimeout(() => $('toast').hidden = true, 4000);
}

// Dropped files: only the host can see their real paths
addEventListener('dragover', e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; body.classList.add('dropping'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) body.classList.remove('dropping'); });
addEventListener('drop', e => {
  e.preventDefault();
  body.classList.remove('dropping');
  if (e.dataTransfer.files.length) host.postMessageWithAdditionalObjects({ t: 'drop' }, e.dataTransfer.files);
});
addEventListener('dragstart', e => e.preventDefault());
// Links inside documents must not navigate the window
addEventListener('click', e => { if (e.target.closest?.('a')) e.preventDefault(); }, true);

decorate();
post({ t: 'ready', lang });
