// Pure timeline math shared by the renderer, the audio planner and the scenes.

/** Total frame count for a duration at fps (rounded to the nearest frame). */
export function frameCount(duration, fps) {
  if (!(duration > 0) || !(fps > 0)) throw new Error('duration and fps must be > 0');
  return Math.round(duration * fps);
}

/** Exact timestamp (seconds) of frame i. Integer math keeps it drift-free. */
export function frameTime(i, fps) {
  return i / fps;
}

/** SMPTE-style timecode HH:MM:SS:FF for a time at fps. */
export function timecode(t, fps = 60) {
  const total = Math.max(0, Math.round(t * fps));
  const ff = total % fps;
  const s = Math.floor(total / fps);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}:${p(ff)}`;
}

/** Parse "1,4,8.5" → [1, 4, 8.5]. */
export function parseTimes(str) {
  if (!str) return [];
  return String(str)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const n = Number(s);
      if (!Number.isFinite(n) || n < 0) throw new Error(`bad time: ${s}`);
      return n;
    });
}

/** Clamp / normalise helpers used by scenes. */
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const progress = (t, start, end) => clamp((t - start) / (end - start));

/** Find the beat containing t in a [{start,end,...}] list. */
export function beatAt(beats, t) {
  return beats.find((b) => t >= b.start && t < b.end) ?? beats[beats.length - 1];
}

/** Validate a cut sheet: contiguous, ordered, covering [0, duration]. */
export function validateBeats(beats, duration) {
  if (!beats.length) throw new Error('no beats');
  if (beats[0].start !== 0) throw new Error('first beat must start at 0');
  for (let i = 1; i < beats.length; i++) {
    if (Math.abs(beats[i].start - beats[i - 1].end) > 1e-9) {
      throw new Error(`gap/overlap between beat ${i - 1} and ${i}`);
    }
  }
  if (Math.abs(beats.at(-1).end - duration) > 1e-9) throw new Error('last beat must end at duration');
  return true;
}
