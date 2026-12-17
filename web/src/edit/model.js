// 3D panel: light, surroundings, background, floor, camera, how surfaces are drawn, numbers, a picture and export.
import { t, lang } from '../t.js';
import { call, el, upload, saveDialog, job, showError, toast, field, select } from './common.js';

const BACKGROUNDS = [
  ['default', t('Как обычно'), 'var(--model-bg)', '#26282e'],
  ['dark', t('Тёмный'), '#111214', '#111214'],
  ['light', t('Светлый'), '#e9eaee', '#e9eaee'],
  ['white', t('Белый'), '#ffffff', '#ffffff'],
  ['checker', t('Прозрачный'), 'repeating-conic-gradient(#2c2e33 0 25%, #222428 0 50%) 0 0 / 24px 24px', null],
];
const saved = () => { try { return JSON.parse(localStorage.view3d ?? '{}'); } catch { return {}; } };

export async function modelEditor(ctx) {
  const v = ctx.viewer, path = ctx.file.p;
  const keep = saved();
  v.setLook(keep.look ?? {});
  let bg = keep.bg ?? 'default';
  const remember = () => { localStorage.view3d = JSON.stringify({ look: v.look, bg }); };

  const slider = (min, max, step, value, f) => {
    const r = el('input', { type: 'range', min, max, step, value });
    r.oninput = () => { f(+r.value); remember(); };
    return r;
  };
  const check = (label, on, f, title = '') => {
    const c = el('input', { type: 'checkbox', checked: on, onchange: () => { f(c.checked); remember(); } });
    return el('label', { className: 'check', title }, c, label);
  };
  const btn = (label, title, f, cls = '') => el('button', { textContent: label, title, className: cls, onclick: e => { e.currentTarget.blur(); f(); } });
  const look = v.look;
  const az = slider(-180, 180, 1, look.az, x => v.setLook({ az: x }));
  const elv = slider(-85, 85, 1, look.el, x => v.setLook({ el: x }));
  v.lightByMouse(true, l => { az.value = l.az; elv.value = l.el; remember(); });

  const setBg = b => {
    bg = b;
    const row = BACKGROUNDS.find(x => x[0] === b) ?? BACKGROUNDS[0];
    ctx.model.style.background = row[2];
    for (const x of bgRow.children) x.classList.toggle('on', x.dataset.bg === b);
    remember();
  };
  const bgRow = el('div', { className: 'row' }, ...BACKGROUNDS.map(([k, label]) => el('button', { textContent: label, 'data-bg': k, onclick: e => { e.currentTarget.blur(); setBg(k); } })));
  const flat = el('input', { type: 'checkbox', checked: v.flat, onchange: () => v.setFlat(flat.checked) });
  const mode = select([['normal', t('Как есть')], ['clay', t('Серый, без текстур')], ['normals', t('Нормали')], ['uv', t('UV-шахматка')], ['xray', t('Рентген')]], v.mode, m => { v.setMode(m); ctx.texturesChanged(); });
  const infoBox = el('div', { className: 'info' });
  const scale = select([[1, t('1× окна')], [2, '2×'], [4, '4×']], +(localStorage.snapScale ?? 2), x => { localStorage.snapScale = x; });
  const clear = el('input', { type: 'checkbox', checked: localStorage.snapClear === '1', onchange: () => { localStorage.snapClear = clear.checked ? '1' : '0'; } });

  const panel = el('aside', { className: 'panel3d' },
    el('h3', { textContent: t('Свет') }),
    field(t('Окружение'), select([['studio', t('Студия')], ['outdoor', t('Улица')], ['neutral', t('Нейтральное')], ['dark', t('Тёмное')]], look.env, x => { v.setLook({ env: x }); remember(); })),
    field(t('Яркость окружения'), slider(0, 3, 0.05, look.envPower, x => v.setLook({ envPower: x }))),
    field(t('Яркость лампы'), slider(0, 4, 0.05, look.light, x => v.setLook({ light: x }))),
    field(t('Тёплый / холодный'), slider(-1, 1, 0.05, look.warmth, x => v.setLook({ warmth: x }))),
    field(t('Лампа по кругу'), az), field(t('Лампа вверх-вниз'), elv),
    el('p', { className: 'dim', textContent: t('Или Shift + мышь по модели') }),
    el('h3', { textContent: t('Фон и пол') }),
    bgRow,
    el('div', { className: 'row' }, check(t('Сетка'), look.grid, x => v.setLook({ grid: x })), check(t('Тень'), look.shadow, x => v.setLook({ shadow: x }))),
    el('h3', { textContent: t('Камера') }),
    el('div', { className: 'row' }, btn(t('Спереди'), 'Numpad 1', () => v.view('front')), btn(t('Сбоку'), 'Numpad 3', () => v.view('side')), btn(t('Сверху'), 'Numpad 7', () => v.view('top'))),
    el('label', { className: 'check', title: t('Без перспективы (Numpad 5)') }, flat, t('Ортографическая')),
    field(t('Угол обзора'), slider(10, 90, 1, look.fov, x => v.setLook({ fov: x }))),
    el('h3', { textContent: t('Вид') }),
    field(t('Поверхности'), mode),
    el('h3', { textContent: t('О модели') }),
    infoBox,
    el('h3', { textContent: t('Снимок и экспорт') }),
    el('div', { className: 'row' }, scale, el('label', { className: 'check' }, clear, t('Без фона'))),
    el('div', { className: 'row' }, btn(t('Снимок PNG'), t('Сохранить картинку текущего вида (P)'), () => snapshot()), btn(t('Экспорт…'), t('Сохранить модель в GLB, OBJ или STL'), () => exportModel(), 'main')),
  );
  ctx.stage.append(panel);
  ctx.model.classList.add('withPanel');
  setBg(bg);

  function showInfo() {
    const i = v.info(), n = x => Math.round(x).toLocaleString(lang());
    const s = i.size.map(x => +x.toPrecision(4)).join(' × ');
    const gltf = /\.(glb|gltf)$/i.test(path);
    const rows = [
      [t('Треугольников'), n(i.triangles)], [t('Вершин'), n(i.vertices)], [t('Объектов'), n(i.meshes)], [t('Материалов'), n(i.materials)],
      [t('Текстур'), n(i.textures.length)], [t('Анимаций'), n(i.animations)], [t('Габариты'), s + (gltf ? t(' м') : t(' (единицы файла)'))],
    ];
    infoBox.replaceChildren(el('dl', {}, ...rows.flatMap(([k, x]) => [el('dt', { textContent: k }), el('dd', { textContent: x })])));
    if (i.textures.length) infoBox.append(el('details', {}, el('summary', { textContent: t('Текстуры') }),
      el('ul', {}, ...i.textures.map(x => el('li', { textContent: `${x.w}×${x.h}${x.name ? '  ' + x.name : ''}` })))));
  }
  showInfo();

  async function snapshot() {
    try {
      const row = BACKGROUNDS.find(x => x[0] === bg);
      const blob = await v.snapshot(+scale.value, clear.checked || !row[3] ? null : row[0] === 'default' ? theme.color('--doc-bg') : row[3]);
      const id = await upload(blob);
      const dst = await call('target', { p: path, ext: 'png', suffix: t(' (снимок)') });
      const out = await call('upload', { id, dir: dst.dir, name: dst.name });
      toast(t('Снимок сохранён: {0}', out.split('\\').pop()));
    } catch (e) { showError(e, t('Не получилось сохранить снимок')); }
  }

  async function exportModel() {
    const s = await saveDialog({
      kind: 'model', path, title: t('Экспорт модели'), suffix: '', canReplace: false,
      fields: [{ key: 'format', label: t('Формат'), def: 'glb', options: () => [['glb', t('GLB (всё в одном файле)')], ['obj', 'OBJ'], ['stl', 'STL']] }],
      ext: s => s.format,
      hint: s => ({
        glb: t('Материалы, текстуры и анимации переносятся. Из FBX, DAE и USDZ что-то может потеряться.'),
        obj: t('Только форма: без материалов, текстур и анимаций.'),
        stl: t('Только форма для печати: без цвета, текстур и анимаций.'),
      })[s.format],
    });
    if (!s) return;
    try {
      const out = await job(t('Экспортирую…'), () => (async () => {
        const blob = await v.exportAs(s.format);
        const id = await upload(blob);
        return call('upload', { id, dir: s.dir, name: s.name, overwrite: s.overwrite });
      })());
      if (out) toast(t('Сохранено: {0}', out.split('\\').pop()));
    } catch (e) { showError(e, t('Не получилось экспортировать')); }
  }

  function keydown(e) {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return e.code === 'Escape' ? (e.target.blur(), true) : 'native';
    if (e.ctrlKey) return false;
    switch (e.code) {
      case 'KeyP': snapshot(); return true;
      case 'Numpad1': v.view('front'); return true;
      case 'Numpad3': v.view('side'); return true;
      case 'Numpad7': v.view('top'); return true;
      case 'Numpad5': flat.checked = !flat.checked; v.setFlat(flat.checked); return true;
      case 'KeyW': v.toggleWireframe(); return true;
      case 'KeyR': v.toggleSpin(); return true;
      case 'KeyT': ctx.setTextures(!v.textures); mode.value = v.mode; return true;
      case 'Space': v.togglePause(); return true;
      case 'Digit0': v.frame(); return true;
    }
    return false;
  }

  return {
    keydown,
    dirty: () => false,
    save: async () => { await exportModel(); return true; },
    close() {
      v.lightByMouse(false, null);
      v.resetLook();
      if (v.mode !== 'normal' && v.mode !== 'clay') v.setMode(localStorage.plain === '1' ? 'clay' : 'normal');
      ctx.model.style.background = '';
      ctx.model.classList.remove('withPanel');
      panel.remove();
    },
  };
}
