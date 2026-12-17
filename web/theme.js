// Light or dark theme: chosen by hand or following Windows. A classic script in <head>, so the first frame has the right colours.
(() => {
  const media = matchMedia('(prefers-color-scheme: dark)');
  const mode = () => ['light', 'dark'].includes(localStorage.theme) ? localStorage.theme : 'auto';
  const dark = () => mode() === 'dark' || (mode() === 'auto' && media.matches);
  let told = null, colors = {};
  function apply() {
    colors = {}; // canvases ask every frame: read the stylesheet once per theme
    const d = dark();
    document.documentElement.dataset.theme = d ? 'dark' : 'light';
    if (told !== d) { told = d; window.chrome?.webview?.postMessage({ t: 'theme', dark: d }); }
    dispatchEvent(new Event('themechange'));
  }
  media.addEventListener('change', () => { if (mode() === 'auto') apply(); });
  window.theme = {
    mode, dark,
    set(m) { if (m === 'auto') delete localStorage.theme; else localStorage.theme = m; apply(); },
    /** A colour from the stylesheet, for canvases. */
    color: name => colors[name] ??= getComputedStyle(document.documentElement).getPropertyValue(name).trim(),
  };
  apply();
})();
