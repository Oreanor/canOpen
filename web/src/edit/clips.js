// An edit is a list of pieces of source files laid end to end on a timeline.
// clip: { src, in, out, ...extra } where src is a file path (null for silence); `rev` plays it backwards,
// g0/g1 are the volume multipliers at its start and end, `gain` a constant multiplier.

const EPS = 1e-6;
export const dur = c => c.out - c.in;
export const total = clips => clips.reduce((s, c) => s + dur(c), 0);

/** Timeline start of every clip, plus the end. */
export function starts(clips) {
  const r = [0];
  for (const c of clips) r.push(r.at(-1) + dur(c));
  return r;
}

/** Which clip plays at timeline time t, and where in its source. */
export function at(clips, t) {
  let s = 0;
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i], d = dur(c);
    if (t < s + d - EPS || i === clips.length - 1) {
      const o = Math.max(0, Math.min(d, t - s));
      return { i, clip: c, start: s, offset: o, source: c.rev ? c.out - o : c.in + o };
    }
    s += d;
  }
  return null;
}

/** Volume multiplier of a clip at offset o. */
export const gainAt = (c, o) => (c.gain ?? 1) * ((c.g0 ?? 1) + ((c.g1 ?? 1) - (c.g0 ?? 1)) * (dur(c) ? o / dur(c) : 0));

/** Cuts the clip under t in two. Returns the index of the first clip that starts at t. */
export function split(clips, t) {
  let s = 0;
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i], d = dur(c);
    if (Math.abs(t - s) < EPS) return i;
    if (t < s + d - EPS) {
      const o = t - s, k = o / d;
      const mid = (c.g0 ?? 1) + ((c.g1 ?? 1) - (c.g0 ?? 1)) * k;
      const a = { ...c }, b = { ...c };
      if (c.rev) { a.in = c.out - o; b.out = c.out - o; } else { a.out = c.in + o; b.in = c.in + o; }
      if (c.g0 != null || c.g1 != null) { a.g1 = mid; b.g0 = mid; }
      clips.splice(i, 1, a, b);
      return i + 1;
    }
    s += d;
  }
  return clips.length;
}

/** Indices [from, to) of the clips that make up timeline range a…b, cutting at both ends. */
export function range(clips, a, b) {
  const from = split(clips, a);
  const to = split(clips, b);
  return [from, to];
}

export function remove(clips, a, b) {
  const [i, j] = range(clips, a, b);
  return clips.splice(i, j - i);
}
export function keep(clips, a, b) {
  const [i, j] = range(clips, a, b);
  clips.splice(j);
  clips.splice(0, i);
}
export function copy(clips, a, b) {
  const tmp = clips.map(c => ({ ...c }));
  const [i, j] = range(tmp, a, b);
  return tmp.slice(i, j);
}
export function insert(clips, t, pieces) {
  const i = split(clips, t);
  clips.splice(i, 0, ...pieces.map(c => ({ ...c })));
}

/** Two neighbours that do not continue each other: a cut, where a tiny fade keeps it from clicking. */
export function joins(clips) {
  return clips.map((c, i) => {
    const p = clips[i - 1], n = clips[i + 1];
    const cont = (x, y) => x && y && x.src === y.src && !!x.rev === !!y.rev && Math.abs((x.rev ? x.in : x.out) - (y.rev ? y.out : y.in)) < 1e-4;
    return { edgeIn: !!p && !cont(p, c), edgeOut: !!n && !cont(c, n) };
  });
}

/** Merges neighbours that continue each other with the same volume, so the list stays short. */
export function tidy(clips) {
  for (let i = clips.length - 1; i > 0; i--) {
    const p = clips[i - 1], c = clips[i];
    const same = p.src === c.src && !p.rev && !c.rev && Math.abs(p.out - c.in) < 1e-4 && (p.gain ?? 1) === (c.gain ?? 1)
      && (p.g0 ?? 1) === 1 && (p.g1 ?? 1) === 1 && (c.g0 ?? 1) === 1 && (c.g1 ?? 1) === 1 && p.audio === c.audio;
    if (same) { p.out = c.out; clips.splice(i, 1); }
  }
  for (let i = clips.length - 1; i >= 0; i--) if (dur(clips[i]) < 1e-4) clips.splice(i, 1);
}
