// A horizontal strip of time: zoom, scroll, a playhead and a selection made with the mouse.
import { fmt } from './common.js';

const RULER = 18, HANDLE = 7, SNAP = 8;

export class Timeline {
  /**
   * o: { length(): seconds, draw(g, w, h, xOf, tOf, from, to) content between y 0 and h,
   *      snaps(): timeline times to stick to, onSeek(t), onSelect(sel), marks?(): [t] small ticks on the ruler }
   */
  constructor(canvas, o) {
    this.c = canvas;
    this.o = o;
    this.from = 0;
    this.span = 0; // 0: everything fits
    this.sel = null;
    this.playhead = 0;
    this.frame = 0;
    new ResizeObserver(() => this.redraw()).observe(canvas);
    canvas.addEventListener('pointerdown', e => this.down(e));
    canvas.addEventListener('pointermove', e => this.move(e));
    canvas.addEventListener('pointerup', e => this.up(e));
    canvas.addEventListener('lostpointercapture', () => { this.drag = null; });
    canvas.addEventListener('wheel', e => this.wheel(e), { passive: false });
  }

  get len() { return Math.max(0.001, this.o.length()); }
  get width() { return this.c.clientWidth || 1; }
  get visible() { return this.span > 0 ? Math.min(this.span, this.len) : this.len; }
  xOf(t) { return (t - this.from) / this.visible * this.width; }
  tOf(x) { return this.from + x / this.width * this.visible; }
  clampView() {
    if (this.span >= this.len) this.span = 0;
    if (!this.span) this.from = 0;
    this.from = Math.max(0, Math.min(this.len - this.visible, this.from));
  }

  fit() { this.span = 0; this.from = 0; this.redraw(); }
  zoomTo(a, b) {
    const pad = (b - a) * 0.05;
    this.span = Math.max(0.05, b - a + 2 * pad);
    this.from = a - pad;
    this.clampView();
    this.redraw();
  }
  zoom(k, x = this.width / 2) {
    const t = this.tOf(x);
    this.span = Math.max(0.02, Math.min(this.len, this.visible * k));
    this.from = t - x / this.width * this.span;
    this.clampView();
    this.redraw();
  }
  /** Keeps the playhead in view while playing. */
  follow() {
    const t = this.playhead;
    if (t < this.from || t > this.from + this.visible) { this.from = t - this.visible * 0.1; this.clampView(); }
  }

  wheel(e) {
    e.preventDefault();
    if (e.ctrlKey) this.zoom(Math.exp(e.deltaY * 0.002), e.offsetX);
    else {
      this.from += (e.deltaY || e.deltaX) / 600 * this.visible;
      this.clampView();
      this.redraw();
    }
  }

  stick(t, alt) {
    if (alt) return t;
    let best = t, dist = SNAP;
    for (const s of [0, this.len, this.playhead, ...(this.o.snaps?.() ?? [])]) {
      const d = Math.abs(this.xOf(s) - this.xOf(t));
      if (d < dist) { dist = d; best = s; }
    }
    return Math.max(0, Math.min(this.len, best));
  }

  down(e) {
    if (e.button !== 0) return;
    this.c.setPointerCapture(e.pointerId);
    const x = e.offsetX, t = this.stick(this.tOf(x), e.altKey);
    if (this.sel && Math.abs(this.xOf(this.sel.a) - x) < HANDLE) this.drag = { edge: 'a' };
    else if (this.sel && Math.abs(this.xOf(this.sel.b) - x) < HANDLE) this.drag = { edge: 'b' };
    else if (e.shiftKey) {
      const anchor = this.sel ? (Math.abs(t - this.sel.a) < Math.abs(t - this.sel.b) ? this.sel.b : this.sel.a) : this.playhead;
      this.setSel(anchor, t);
      this.drag = { edge: this.sel?.a === Math.min(anchor, t) ? 'b' : 'a' };
    } else this.drag = { start: t, x, moved: false };
  }
  move(e) {
    const x = e.offsetX;
    if (!this.drag) {
      const near = this.sel && (Math.abs(this.xOf(this.sel.a) - x) < HANDLE || Math.abs(this.xOf(this.sel.b) - x) < HANDLE);
      this.c.style.cursor = near ? 'ew-resize' : 'text';
      return;
    }
    const t = this.stick(this.tOf(x), e.altKey);
    if (this.drag.edge) {
      const other = this.drag.edge === 'a' ? this.sel?.b ?? t : this.sel?.a ?? t;
      if (this.drag.edge === 'a' && t > other) this.drag.edge = 'b';
      else if (this.drag.edge === 'b' && t < other) this.drag.edge = 'a';
      this.setSel(other, t);
    } else if (this.drag.moved || Math.abs(x - this.drag.x) > 3) {
      this.drag.moved = true;
      this.setSel(this.drag.start, t);
    }
    // Scroll when dragging past the edges
    if (x < 0 || x > this.width) { this.from += (x < 0 ? -1 : 1) * this.visible * 0.02; this.clampView(); this.redraw(); }
  }
  up(e) {
    const d = this.drag;
    this.drag = null;
    if (d && !d.edge && !d.moved) {
      this.setSel(null);
      this.o.onSeek(this.stick(this.tOf(e.offsetX), e.altKey));
    }
  }

  setSel(a, b) {
    if (a == null || Math.abs(a - b) < 1e-4) this.sel = null;
    else this.sel = { a: Math.min(a, b), b: Math.max(a, b) };
    this.o.onSelect?.(this.sel);
    this.redraw();
  }

  redraw() { this.frame ||= requestAnimationFrame(() => { this.frame = 0; this.paint(); }); }

  paint() {
    const c = this.c, dpr = devicePixelRatio, w = this.width, h = c.clientHeight;
    if (!h) return;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    this.clampView();
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.fillStyle = theme.color('--tl-bg');
    g.fillRect(0, 0, w, h);
    const body = h - RULER;
    g.save();
    g.beginPath(); g.rect(0, 0, w, body); g.clip();
    this.o.draw(g, w, body, t => this.xOf(t), x => this.tOf(x), this.from, this.from + this.visible);
    g.restore();
    // Past the end
    const end = this.xOf(this.len);
    if (end < w) { g.fillStyle = theme.color('--tl-out'); g.fillRect(end, 0, w - end, h); }
    if (this.sel) {
      const a = this.xOf(this.sel.a), b = this.xOf(this.sel.b);
      g.fillStyle = theme.color('--accent-soft');
      g.fillRect(a, 0, b - a, body);
      g.fillStyle = theme.color('--accent');
      g.fillRect(a - 1, 0, 2, body);
      g.fillRect(b - 1, 0, 2, body);
    }
    this.ruler(g, w, h);
    const p = this.xOf(this.playhead);
    g.fillStyle = theme.color('--tl-head');
    g.fillRect(Math.round(p) - 1, 0, 2, h);
    g.beginPath(); g.moveTo(p - 6, h); g.lineTo(p + 6, h); g.lineTo(p, h - 8); g.fill();
  }

  ruler(g, w, h) {
    const y = h - RULER;
    g.fillStyle = theme.color('--tl-ruler');
    g.fillRect(0, y, w, RULER);
    const per = this.visible / w * 90; // seconds per ~90 px
    const steps = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
    const step = steps.find(s => s >= per) ?? 7200;
    g.fillStyle = theme.color('--dim');
    g.font = '11px "Segoe UI", sans-serif';
    g.textBaseline = 'middle';
    for (let t = Math.floor(this.from / step) * step; t <= this.from + this.visible; t += step) {
      const x = Math.round(this.xOf(t));
      g.fillRect(x, y, 1, 5);
      const label = step >= 1 ? fmt(t, false) : fmt(t, true).replace(/0+$/, '').replace(/\.$/, '');
      g.fillText(label, x + 3, y + RULER / 2 + 1);
    }
    const marks = this.o.marks?.();
    if (marks?.length && marks.length < w / 3) {
      g.fillStyle = '#6fa8ff';
      for (const t of marks) { const x = this.xOf(t); if (x >= 0 && x <= w) g.fillRect(Math.round(x), y, 1, 4); }
    }
  }
}
