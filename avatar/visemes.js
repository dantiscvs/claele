// Text-driven mouth shapes for the Claele avatar.
// ElevenLabs sends, for every audio chunk, the characters it speaks with their
// start times and durations. We map each character to a mouth shape (viseme)
// and blend between them while the chunk plays.

export const MORPHS = [
  'jawOpen', 'mouthFunnel', 'mouthPucker', 'mouthClose', 'mouthPress_L', 'mouthPress_R',
  'mouthStretch_L', 'mouthStretch_R', 'mouthSmile_L', 'mouthSmile_R', 'mouthRollLower',
  'mouthRollUpper', 'mouthUpperUp_L', 'mouthUpperUp_R', 'mouthLowerDown_L', 'mouthLowerDown_R',
  'browInnerUp', 'mouthShrugUpper',
];

export const VISEMES = {
  rest: {},
  A: { jawOpen: 0.55, mouthLowerDown_L: 0.25, mouthLowerDown_R: 0.25 },
  E: { jawOpen: 0.3, mouthStretch_L: 0.4, mouthStretch_R: 0.4, mouthSmile_L: 0.12, mouthSmile_R: 0.12 },
  I: { jawOpen: 0.16, mouthStretch_L: 0.55, mouthStretch_R: 0.55, mouthSmile_L: 0.22, mouthSmile_R: 0.22 },
  O: { jawOpen: 0.38, mouthFunnel: 0.6, mouthPucker: 0.25 },
  U: { jawOpen: 0.18, mouthPucker: 0.7, mouthFunnel: 0.35 },
  MBP: { mouthClose: 0.3, mouthPress_L: 0.5, mouthPress_R: 0.5, mouthRollLower: 0.12 },
  FV: { jawOpen: 0.08, mouthRollLower: 0.55, mouthUpperUp_L: 0.2, mouthUpperUp_R: 0.2 },
  SZ: { jawOpen: 0.12, mouthFunnel: 0.32, mouthShrugUpper: 0.2 },
  L: { jawOpen: 0.24, mouthLowerDown_L: 0.1, mouthLowerDown_R: 0.1 },
  C: { jawOpen: 0.16, mouthStretch_L: 0.18, mouthStretch_R: 0.18 },
};

const MAP = {};
for (const c of 'aąáàâä') MAP[c] = 'A';
for (const c of 'eęéèêë') MAP[c] = 'E';
for (const c of 'iyíìîïý') MAP[c] = 'I';
for (const c of 'oóòôö') MAP[c] = 'O';
for (const c of 'uúùûü') MAP[c] = 'U';
for (const c of 'mbp') MAP[c] = 'MBP';
for (const c of 'fvw') MAP[c] = 'FV';
for (const c of 'śćźżšč') MAP[c] = 'SZ';
MAP.l = 'L'; MAP['ł'] = 'U';
for (const c of 'tdnszkgrhjcqxń') MAP[c] = 'C';

/** Viseme name for the character at index i (handles Polish sz, cz, rz, ch, dż). */
export function visemeAt(chars, i) {
  const c = (chars[i] || '').toLowerCase();
  const next = (chars[i + 1] || '').toLowerCase();
  const prev = (chars[i - 1] || '').toLowerCase();
  if ((c === 's' || c === 'c' || c === 'r') && next === 'z') return 'SZ';
  if (c === 'z' && (prev === 's' || prev === 'c' || prev === 'r')) return 'SZ';
  if (c === 'c' && next === 'h') return 'C';
  return MAP[c] || 'rest';
}

/** Plays aligned chunks and returns target morph weights for a moment in time. */
export class VisemeTrack {
  constructor() { this.chunk = null; }

  /** alignment: { chars, char_start_times_ms, char_durations_ms }, startedAt: ms clock */
  push(alignment, startedAt) {
    if (!alignment || !alignment.chars || !alignment.chars.length) return;
    this.chunk = {
      chars: alignment.chars,
      starts: alignment.char_start_times_ms,
      durs: alignment.char_durations_ms,
      t0: startedAt,
      end: alignment.char_start_times_ms.at(-1) + alignment.char_durations_ms.at(-1),
    };
  }

  clear() { this.chunk = null; }

  /** True while a chunk with timings is being played (plus a short tail). */
  active(now) { return !!this.chunk && now - this.chunk.t0 < this.chunk.end + 120; }

  /** Target weights at clock time `now` (ms), or null when nothing aligned is playing. */
  sample(now) {
    if (!this.active(now)) return null;
    const { chars, starts, durs, t0 } = this.chunk;
    const t = now - t0;
    // binary search for the character being spoken
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= t) lo = m; else hi = m - 1; }
    const i = lo;
    if (t < starts[0] || t > starts[i] + durs[i] + 60) return { ...VISEMES.rest };
    const cur = VISEMES[visemeAt(chars, i)];
    const nxt = VISEMES[visemeAt(chars, i + 1)] || VISEMES.rest;
    // coarticulation: lean into the next shape near the end of this character
    const p = Math.min(1, Math.max(0, (t - starts[i]) / Math.max(1, durs[i])));
    const k = 0.35 * p * p;
    const out = {};
    for (const m of MORPHS) out[m] = (cur[m] || 0) * (1 - k) + (nxt[m] || 0) * k;
    return out;
  }
}
