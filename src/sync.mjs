// Beat-to-cut sync analysis on a finished, muxed file: decodes the real audio
// track and real video frames with ffmpeg and measures where each hit lands.
import { spawn } from 'node:child_process';
import { FFMPEG } from './audio.mjs';

function run(args, { maxBuffer = 1 << 30 } = {}) {
  return new Promise((ok, fail) => {
    const p = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = []; let size = 0, err = '';
    p.stdout.on('data', (d) => { size += d.length; if (size <= maxBuffer) out.push(d); });
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (c) => (c === 0 ? ok(Buffer.concat(out)) : fail(new Error(`ffmpeg ${c}: ${err.slice(-400)}`))));
  });
}

/** Decode a file's first audio stream to mono float32 at `rate` (honours MP4 edit lists / AAC priming). */
export async function decodeAudio(file, rate = 48000) {
  const b = await run(['-v', 'error', '-i', file, '-map', '0:a:0', '-f', 'f32le', '-ac', '1', '-ar', String(rate), 'pipe:1']);
  return new Float32Array(b.buffer, b.byteOffset, b.length / 4).slice();
}

/**
 * Locate the hit nearest `t` inside ±`win` seconds.
 * onset = first sample reaching half of the window's peak |x| (the attack);
 * peak  = sample of the window's max |x|.
 */
export function detectHit(samples, t, { rate = 48000, win = 0.06 } = {}) {
  const a = Math.max(0, Math.round((t - win) * rate)), b = Math.min(samples.length, Math.round((t + win) * rate));
  let peak = 0, peakAt = a;
  for (let i = a; i < b; i++) { const v = Math.abs(samples[i]); if (v > peak) { peak = v; peakAt = i; } }
  let onsetAt = peakAt;
  for (let i = a; i < b; i++) if (Math.abs(samples[i]) >= peak * 0.5) { onsetAt = i; break; }
  return {
    t, onset: onsetAt / rate, peak: peakAt / rate, amplitude: peak,
    onsetMs: (onsetAt / rate - t) * 1000, peakMs: (peakAt / rate - t) * 1000,
  };
}

/**
 * Mean absolute luma difference between consecutive frames, for frames f-1 → f and f → f+1
 * around each cut frame. A hard cut shows one dominant jump exactly at f.
 */
export async function cutFrameDiffs(file, cutFrames, { w = 96, h = 54 } = {}) {
  const wanted = [...new Set(cutFrames.flatMap((f) => [f - 2, f - 1, f, f + 1]))].filter((f) => f >= 0).sort((x, y) => x - y);
  const expr = wanted.map((f) => `eq(n\\,${f})`).join('+');
  const buf = await run(['-v', 'error', '-i', file, '-map', '0:v:0', '-vf', `select='${expr}',scale=${w}:${h},format=gray`,
    '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1']);
  const size = w * h, frames = new Map();
  wanted.forEach((f, k) => frames.set(f, buf.subarray(k * size, (k + 1) * size)));
  const diff = (x, y) => { let s = 0; for (let i = 0; i < size; i++) s += Math.abs(x[i] - y[i]); return s / size; };
  return cutFrames.map((f) => ({
    frame: f,
    before: diff(frames.get(f - 2), frames.get(f - 1)),
    at: diff(frames.get(f - 1), frames.get(f)),
    after: diff(frames.get(f), frames.get(f + 1)),
  }));
}
