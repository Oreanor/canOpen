// Text editor on CodeMirror. A separate bundle: it is big and needed only when a text is edited.
import { EditorView, basicSetup } from 'codemirror';
import { Compartment, EditorState } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { LanguageDescription } from '@codemirror/language';
import { languages } from './languages.js';
import { oneDark } from '@codemirror/theme-one-dark';
import { gotoLine, openSearchPanel, searchPanelOpen } from '@codemirror/search';
import { completionStatus } from '@codemirror/autocomplete';
import { indentWithTab } from '@codemirror/commands';
import { t, lang } from './t.js';

const LIMIT = 20 << 20;
const ENCODINGS = [['utf-8', 'UTF-8'], ['utf-8-bom', t('UTF-8 с BOM')], ['utf-16le', 'UTF-16 LE'], ['utf-16be', 'UTF-16 BE'], ['windows-1251', 'Windows-1251']];

function detect(b) {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return ['utf-8-bom', new TextDecoder('utf-8').decode(b.subarray(3))];
  if (b[0] === 0xff && b[1] === 0xfe) return ['utf-16le', new TextDecoder('utf-16le').decode(b.subarray(2))];
  if (b[0] === 0xfe && b[1] === 0xff) return ['utf-16be', new TextDecoder('utf-16be').decode(b.subarray(2))];
  try { return ['utf-8', new TextDecoder('utf-8', { fatal: true }).decode(b)]; }
  catch { return ['windows-1251', new TextDecoder('windows-1251').decode(b)]; }
}

/** h: helpers of the edit module ({ call, el, toast, showError, saveDialog }). */
export async function textEditor(ctx, h) {
  const { call, el, toast, showError, saveDialog } = h;
  const path = ctx.file.p, name = path.split('\\').pop();
  const r = await fetch(ctx.url, { cache: 'no-store' });
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes.length > LIMIT) throw new Error(t('Файл слишком большой для правки (больше 20 МБ)'));
  let [enc, text] = detect(bytes);
  const nl = text.indexOf('\n');
  let eol = nl > 0 && text[nl - 1] === '\r' ? 'crlf' : 'lf';
  text = text.replace(/\r\n?/g, '\n');
  const target = await call('target', { p: path });
  const inArchive = target.archive;

  const wrap = new Compartment(), language = new Compartment();
  let wrapping = localStorage.textWrap !== '0';
  const pos = el('span');
  const encSel = el('select', { title: t('Кодировка при сохранении') }, ...ENCODINGS.map(([v, l]) => el('option', { value: v, textContent: l })));
  const eolSel = el('select', { title: t('Концы строк при сохранении') }, el('option', { value: 'crlf', textContent: 'CRLF (Windows)' }), el('option', { value: 'lf', textContent: 'LF (Unix)' }));
  encSel.value = enc;
  eolSel.value = eol;
  const wrapBtn = el('button', { textContent: t('Перенос строк'), title: 'Alt+Z', onclick: e => { e.currentTarget.blur(); toggleWrap(); } });
  const saveBtn = el('button', { className: 'main', textContent: inArchive ? t('Сохранить как…') : t('Сохранить'), title: 'Ctrl+S', onclick: e => { e.currentTarget.blur(); save(); } });
  const bar = el('div', { className: 'status' }, pos, el('span', { className: 'grow' }),
    el('button', { textContent: t('Найти и заменить'), title: 'Ctrl+F, Ctrl+H', onclick: () => openSearchPanel(view) }),
    wrapBtn, encSel, eolSel, saveBtn);
  const host = el('div', { className: 'cm' });
  const box = el('div', { className: 'edtext' }, host, bar);
  ctx.doc.hidden = true;
  ctx.stage.append(box);

  let savedDoc = null, savedEnc = enc, savedEol = eol;
  const dirty = () => !view.state.doc.eq(savedDoc) || encSel.value !== savedEnc || eolSel.value !== savedEol;
  const update = () => {
    const s = view.state, line = s.doc.lineAt(s.selection.main.head);
    pos.textContent = t('Строка {0}, столбец {1}', line.number, s.selection.main.head - line.from + 1) + '  ·  ' + t('строк: {0}', s.doc.lines.toLocaleString(lang()));
    ctx.dirty(dirty());
  };
  encSel.onchange = eolSel.onchange = () => { update(); view.focus(); };

  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: text,
      extensions: [
        basicSetup,
        theme.dark() ? oneDark : [],
        keymap.of([indentWithTab, { key: 'Mod-g', run: gotoLine }, { key: 'Mod-h', run: openSearchPanel }, { key: 'Alt-z', run: () => { toggleWrap(); return true; } }]),
        wrap.of(wrapping ? EditorView.lineWrapping : []),
        language.of([]),
        EditorView.updateListener.of(u => { if (u.docChanged || u.selectionSet) update(); }),
        EditorView.theme({ '&': { height: '100%', fontSize: (localStorage.docSize ?? 14) + 'px' }, '.cm-scroller': { fontFamily: '"Cascadia Mono", Consolas, monospace' } }),
      ],
    }),
  });
  savedDoc = view.state.doc;
  wrapBtn.classList.toggle('on', wrapping);
  function toggleWrap() {
    wrapping = !wrapping;
    localStorage.textWrap = wrapping ? '1' : '0';
    wrapBtn.classList.toggle('on', wrapping);
    view.dispatch({ effects: wrap.reconfigure(wrapping ? EditorView.lineWrapping : []) });
  }
  const found = LanguageDescription.matchFilename(languages, name);
  if (found) found.load().then(support => view.dispatch({ effects: language.reconfigure(support) }), () => { });
  update();
  view.focus();

  async function save() {
    let text = view.state.doc.toString();
    if (eolSel.value === 'crlf') text = text.replace(/\n/g, '\r\n');
    let where = {};
    if (inArchive) {
      const s = await saveDialog({ kind: 'text', path, title: t('Сохранить как'), suffix: '', canReplace: false, fields: [], ext: () => name.includes('.') ? name.split('.').pop() : 'txt' });
      if (!s) return false;
      where = { dir: s.dir, name: s.name, overwrite: s.overwrite };
    }
    try {
      await call('textSave', { p: path, text, enc: encSel.value, ...where });
      savedDoc = view.state.doc; savedEnc = encSel.value; savedEol = eolSel.value;
      update();
      toast(inArchive ? t('Сохранено: {0}', where.name) : t('Сохранено'));
      return true;
    } catch (e) { showError(e, t('Не получилось сохранить')); return false; }
  }

  return {
    keydown(e) {
      if (e.code === 'Escape' && (searchPanelOpen(view.state) || completionStatus(view.state) || e.target.tagName === 'SELECT')) return 'native';
      if (e.code === 'Escape') return false;
      return 'native';
    },
    dirty,
    save,
    close() { view.destroy(); box.remove(); ctx.doc.hidden = false; },
  };
}
