const $ = id => document.getElementById(id);
const host = chrome.webview;
const post = m => host.postMessage(m);
const { body } = document;
const image = $('image'), video = $('video'), model = $('model'), message = $('message'), audio = $('audio'), doc = $('doc'), grid = $('grid'), tiles = $('tiles');

let list = { dir: '', base: '', folders: [], files: [], parent: null };
let cur = null;        // file on the stage
let token = 0;         // grows with every show(), stale loads compare against it
let seq = [];          // files one can leaf through: everything but archives and unknown ones
let sort = localStorage.sort || 'date', reverse = localStorage.reverse === '1';
let view = localStorage.view || 'tiles';
let viewer = null;     // 3D part, loaded on first use: pictures should not wait for it
const load3d = () => viewer ??= import('./viewer3d.js').then(m => m.createViewer(model));

const version = f => f.m + '-' + f.s;
const fileUrl = f => list.base + encodeURIComponent(f.n) + '?v=' + version(f);
const mediaUrl = (what, f) => `https://media.example/${what}?p=${encodeURIComponent(f.p)}&v=${version(f)}`;
const imageUrl = f => f.k === 'decoded' ? mediaUrl('full', f) : fileUrl(f);
const ext = f => f.n.slice(f.n.lastIndexOf('.') + 1);
const size = b => b < 1048576 ? Math.max(1, Math.round(b / 1024)) + ' КБ' : (b / 1048576).toFixed(1) + ' МБ';
const dates = new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'short' });
const index = () => cur ? seq.findIndex(f => f.p === cur.p) : -1;

// ---- host messages ----

host.addEventListener('message', ({ data: m }) => {
  if (m.t === 'list') onList(m);
  else if (m.t === 'error') toast(m.v);
  else if (m.t === 'info') toast(m.v);
  else if (m.t === 'busy') toast(m.v, true);
  else if (m.t === 'idle') { if (busyToast) $('toast').hidden = true; }
  else if (m.t === 'converted') onConverted(m);
});

function onList(m) {
  const oldIndex = index();
  if (busyToast) $('toast').hidden = true;
  const from = list.self;
  list = m;
  sortFiles();
  body.classList.remove('empty');
  if (m.refresh) {
    // The folder changed on disk: stay on the same file, or on its neighbour if it is gone.
    if (cur && oldIndex >= 0) {
      const now = seq.find(f => f.p === cur.p) ?? seq[Math.min(oldIndex, seq.length - 1)];
      if (!now) { clearStage(); cur = null; openGrid(); return; }
      if (now.p !== cur.p || version(now) !== version(cur)) show(now);
      else updateBar();
    }
    if (!grid.hidden) renderGrid();
  } else if (m.open) {
    show(seq.find(f => f.n.toLowerCase() === m.open.toLowerCase()) ?? seq[0]);
  } else openGrid(from);
}

function sortFiles() {
  const names = new Intl.Collator('ru', { numeric: true });
  const byName = (a, b) => names.compare(a.n, b.n);
  const order = { date: (a, b) => b.m - a.m || byName(a, b), size: (a, b) => b.s - a.s || byName(a, b), name: byName }[sort];
  const side = reverse ? -1 : 1;
  list.folders.sort((a, b) => sort === 'name' ? side * byName(a, b) : byName(a, b));
  list.files.sort((a, b) => side * order(a, b));
  seq = list.files.filter(f => f.k !== 'archive' && f.k !== 'other');
  $('sort').textContent = { date: ['Сначала новые', 'Сначала старые'], size: ['Сначала большие', 'Сначала маленькие'], name: ['По имени', 'По имени с конца'] }[sort][+reverse];
  for (const b of $('columns').children) {
    b.classList.toggle('on', b.dataset.sort === sort);
    b.textContent = b.textContent.replace(/ [↑↓]$/, '') + (b.dataset.sort !== sort ? '' : (sort === 'name') !== reverse ? ' ↑' : ' ↓');
  }
}

// ---- stage ----

function clearStage() {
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

function step(d) {
  const n = seq.length, i = index();
  if (n && cur) show(seq[i < 0 ? 0 : (i + d + n) % n]);
}

function updateBar() {
  if (!cur) return;
  const i = index();
  $('name').textContent = cur.n;
  $('info').textContent = [i >= 0 && `${i + 1} из ${seq.length}`, cur.info, size(cur.s)].filter(Boolean).join('  ·  ');
  $('prev').hidden = $('next').hidden = seq.length < 2;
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
const fail = text => say(text, 'Открыть в другой программе', () => post({ t: 'external', p: cur.p }));

// pictures
let z = 1, x = 0, y = 0, fitted = true;

async function showImage() {
  const my = token, file = cur;
  sayLater('Загружаю…', my);
  const next = new Image();
  const attempt = url => { next.src = url; return next.decode(); };
  try {
    // A wrong extension or an odd flavour: let the host's decoder have a go.
    await attempt(imageUrl(file)).catch(e => my === token && file.k === 'image' ? attempt(mediaUrl('full', file)) : Promise.reject(e));
  } catch {
    if (my === token) { message.hidden = true; cur.loaded = true; fail('Не получилось прочитать картинку'); }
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

function convert() {
  video.pause();
  video.removeAttribute('src');
  video.load();
  video.hidden = audio.hidden = true;
  if (cur.converted) return fail('Не получилось воспроизвести файл');
  cur.converting = cur.converted = true;
  say('Формат старый или редкий, перекодирую через ffmpeg…', 'Открыть в другой программе', () => post({ t: 'external', p: cur.p }));
  post({ t: 'convert', p: cur.p });
}
function onConverted(m) {
  if (cur?.p !== m.p || !cur.converting) return;
  cur.converting = false;
  message.hidden = true;
  if (m.url) cur.k === 'audio' ? showAudio(m.url) : showVideo(m.url);
  else if (cur.soundOnly) showAudio(fileUrl(cur));
  else fail(`Не получилось воспроизвести файл: ${m.why}`);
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
  const step = w / data.length;
  data.forEach((v, i) => {
    const bar = Math.max(2, v * h);
    ctx.fillStyle = i / data.length < played ? '#f0853a' : '#5a5e6b';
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
const seekWave = e => { if (video.duration) video.currentTime = Math.max(0, Math.min(0.999, e.offsetX / wave.clientWidth)) * video.duration; };
wave.addEventListener('pointerdown', e => { if (e.button === 0) { wave.setPointerCapture(e.pointerId); seekWave(e); } });
wave.addEventListener('pointermove', e => { if (e.buttons & 1) seekWave(e); });

// models
async function showModel() {
  const my = token, file = cur;
  model.hidden = false;
  sayLater('Загружаю…', my);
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
    fail('Не получилось открыть модель: ' + e.message);
  }
}

// documents: PDF, docx, tables, text
let reader = null;
const isDoc = f => ['pdf', 'doc', 'sheet', 'text'].includes(f?.k);

async function showDoc() {
  const my = token, file = cur;
  sayLater('Загружаю…', my);
  try {
    const docs = await import('./docs.js');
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
  } catch (e) {
    if (my !== token) return;
    console.error(e);
    file.loaded = true;
    doc.hidden = true;
    body.classList.remove('reading');
    fail(e.name === 'PasswordException' || /password|encrypt/i.test(e.message) ? 'Файл под паролем, такие не открываю' : 'Не получилось открыть файл: ' + e.message);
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
  const scroll = tiles.scrollTop;
  observer?.disconnect();
  thumbQueue.length = 0;
  observer = new IntersectionObserver(es => es.forEach(e => {
    if (!e.isIntersecting) return;
    observer.unobserve(e.target);
    loadThumb(e.target.firstChild, e.target.file);
  }), { root: tiles, rootMargin: '300px' });

  $('path').textContent = '\u200e' + (list.title || 'Этот компьютер') + '\u200e';
  $('path').title = list.title;
  $('up').disabled = list.parent == null;
  $('count').textContent = list.dir ? `файлов: ${list.files.length}` : '';
  if (reset) post({ t: 'title', v: list.title || 'GLB Viewer' });

  const rows = view === 'list';
  tiles.classList.toggle('list', rows);
  $('columns').hidden = !rows;
  $('sort').hidden = rows; // the columns do it there
  $('view').textContent = rows ? 'Превьюшки' : 'Списком';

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
  for (const f of list.files) {
    const b = make('file ' + f.k, f), pic = document.createElement('div'), label = document.createElement('i');
    pic.className = 'pic';
    label.textContent = f.n.includes('.') ? ext(f) : 'файл';
    pic.append(label);
    b.prepend(pic);
    b.file = f;
    out.push(b);
    if (f.k !== 'archive' && f.k !== 'other') observer.observe(b);
  }
  if (!list.files.length && list.dir)
    out.push(Object.assign(document.createElement('div'), { className: 'none', textContent: 'Здесь нечего показать' }));
  tiles.replaceChildren(...out);

  const all = [...items()];
  const found = all.findIndex(b => b.dataset.p === selected);
  const firstFile = list.files.length ? list.folders.length : 0;
  const alive = new Set(all.map(b => b.dataset.p));
  for (const p of marks) if (!alive.has(p)) marks.delete(p);
  showMarks();
  select(found >= 0 ? found : firstFile, found >= 0 && reset ? 'center' : null);
  if (!reset) tiles.scrollTop = scroll;
  else if (found < 0) tiles.scrollTop = 0;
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
  if (b.file?.k === 'other') toast('Не умею открывать ' + b.file.n);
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
  $('save').textContent = marks.size ? `Сохранить в… (${marks.size})` : 'Извлечь всё…';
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
        : f.k === 'pdf' || f.k === 'text' ? import('./docs.js').then(m => m.thumb(f.k, fileUrl(f))).then(toDataUrl) : import('./viewer3d.js').then(m => m.renderThumb(fileUrl(f))));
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
  KeyE: () => { const b = items()[sel]; if (b) post({ t: 'reveal', p: b.dataset.p }); },
};
// Capture phase: the video's own controls must not eat arrows and space.
addEventListener('keydown', e => {
  const common = { Escape: escape, F11: full, KeyF: full, KeyO: () => post({ t: 'dialog' }) };
  const empty = body.classList.contains('empty');
  if (e.altKey) return;
  if (e.ctrlKey && e.code !== 'KeyO') {
    if (e.code === 'KeyC' && !getSelection().isCollapsed && grid.hidden) return; // text in a document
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

const click = (id, f) => $(id).addEventListener('click', () => { f(); $(id).blur(); });
click('prev', () => step(-1));
click('next', () => step(1));
click('toGrid', openGrid);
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
click('register', () => post({ t: 'register' }));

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

post({ t: 'ready' });
