// The translator lives in web/i18n.js, which app.js loads before any of the bundles.
export const t = (...a) => globalThis.i18n.t(...a);
export const tn = (...a) => globalThis.i18n.tn(...a);
export const lang = () => globalThis.i18n.lang;
