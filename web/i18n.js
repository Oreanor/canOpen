// UI language. Strings in the code and the markup are Russian; locales/<lang>.json maps them to the other languages.
// A missing translation falls back to English, then to the Russian original.
// Placeholders are {0}, {1}…; a plural key lists the Russian forms "one|few|many" and its translation is
// an object by Intl.PluralRules category: { "one": "…", "other": "…" }.

export const LANGS = {
  en: 'English', de: 'Deutsch', fr: 'Français', es: 'Español', it: 'Italiano', pt: 'Português',
  nl: 'Nederlands', pl: 'Polski', cs: 'Čeština', sv: 'Svenska', uk: 'Українська', ru: 'Русский',
};

const auto = () => {
  for (const l of navigator.languages ?? [navigator.language]) {
    const c = l.slice(0, 2).toLowerCase();
    if (LANGS[c]) return c;
    if (c === 'be' || c === 'kk') return 'ru';
  }
  return 'en';
};
export const autoLang = auto();
export const chosen = () => LANGS[localStorage.lang] ? localStorage.lang : 'auto';
export const lang = chosen() === 'auto' ? autoLang : localStorage.lang;

const fetchDict = async l => {
  try { return await (await fetch(`locales/${l}.json`)).json(); }
  catch (e) { console.warn('no locale', l, e); return {}; }
};
let dict = {};
if (lang !== 'ru') {
  const [base, own] = await Promise.all([fetchDict('en'), lang === 'en' ? {} : fetchDict(lang)]);
  dict = { ...base, ...own };
}

const fill = (s, args) => args.length ? s.replace(/\{(\d+)\}/g, (m, i) => args[i] ?? m) : s;

/** Translates a Russian string; extra arguments go into {0}, {1}… */
export function t(key, ...args) {
  const v = dict[key];
  return fill(typeof v === 'string' && v ? v : key, args);
}

const plural = new Intl.PluralRules(lang);
/** Plural: key is "{0} тип|{0} типа|{0} типов", n goes into {0}, more arguments into {1}… */
export function tn(key, n, ...args) {
  const cat = plural.select(n), v = dict[key];
  let s;
  if (v && typeof v === 'object') s = v[cat] ?? v.other ?? Object.values(v)[0];
  else if (typeof v === 'string' && v) s = v;
  else {
    const [one, few = one, many = few] = key.split('|');
    s = lang === 'ru' ? { one, few, many }[cat] ?? many : n === 1 ? one : many;
  }
  return fill(s, [n, ...args]);
}

/** Switches the language: the page reloads, the host opens the same file again. */
export function setLang(l, where) {
  if (l === 'auto') delete localStorage.lang; else localStorage.lang = l;
  chrome.webview.postMessage({ t: 'reload', p: where ?? '' });
}

// The static markup is Russian: translate its texts and hints once, before the app fills it.
const RU = /[А-Яа-яЁё]/;
function translateDom(root) {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode());) {
    if (RU.test(n.data)) n.data = n.data.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, a, s, b) => a + t(s) + b);
  }
  for (const e of root.querySelectorAll('[title], [aria-label]')) {
    for (const a of ['title', 'aria-label']) if (RU.test(e.getAttribute(a) ?? '')) e.setAttribute(a, t(e.getAttribute(a)));
  }
}
document.documentElement.lang = lang;
if (lang !== 'ru') translateDom(document.body);

globalThis.i18n = { t, tn, lang };
