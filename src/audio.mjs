// Procedural beat-synced trailer audio. sox synthesizes raw one-shots, Node sums them
// sample-accurately on the cue plan, ffmpeg loudness-normalizes and encodes 48 kHz AAC.
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export const SOX = process.env.OPENREEL_SOX ?? '/opt/homebrew/bin/sox';
export const FFMPEG = process.env.OPENREEL_FFMPEG ?? '/opt/homebrew/bin/ffmpeg';
export const RATE = 48000;

/** Tiny deterministic PRNG (mulberry32) so every render sounds identical. */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Keystroke times for `chars` characters typed linearly over [start, end). */
export function typingTimes(chars, start, end) {
  const step = (end - start) / chars;
  return Array.from({ length: chars }, (_, k) => +(start + k * step).toFixed(4));
}

/**
 * Turn a timeline's `audio` block into a flat, sorted event list.
 * Event: { t, kind, gain, pan, dur? }
 */
export function planAudio(audio, duration) {
  const r = rng(audio.seed ?? 7);
  const ev = [];
  if (audio.typing) {
    const { start, end, chars } = audio.typing;
    for (const t of typingTimes(chars, start, end)) {
      ev.push({ t, kind: 'key', gain: 0.42 + r() * 0.2, pan: (r() - 0.5) * 0.5 });
    }
  }
  for (const t of audio.checks ?? []) ev.push({ t, kind: 'check', gain: 0.5, pan: 0 });
  for (const hit of audio.impacts ?? []) {
    const h = typeof hit === 'number' ? { t: hit } : hit;
    ev.push({ t: h.t, kind: 'impact', gain: h.gain ?? 1, pan: 0, dur: h.tail ?? 1.4 });
  }
  for (const [a, b] of audio.risers ?? []) ev.push({ t: a, kind: 'riser', gain: 0.6, pan: 0, dur: +(b - a).toFixed(4) });
  if (audio.ticks) {
    const { start, end, interval } = audio.ticks;
    const n = Math.round((end - start) / interval);
    for (let k = 0; k < n; k++) {
      const t = +(start + k * interval).toFixed(4);
      const accent = k % 4 === 0;
      ev.push({ t, kind: 'tick', gain: accent ? 0.42 : 0.24, pan: k % 2 ? 0.35 : -0.35 });
    }
  }
  for (const [a, b] of audio.pad ?? []) ev.push({ t: a, kind: 'pad', gain: 0.24, pan: 0, dur: +(b - a).toFixed(4) });
  for (const e of ev) {
    if (e.t < 0 || e.t >= duration) throw new Error(`audio cue ${e.kind} at ${e.t}s is outside [0, ${duration})`);
  }
  return ev.sort((x, y) => x.t - y.t || x.kind.localeCompare(y.kind));
}

/** sox argv that writes `seconds` of mono 32-bit float raw PCM to stdout. */
export function soxSynthArgs(seconds, synth, effects = []) {
  return ['-n', '-r', String(RATE), '-c', '1', '-b', '32', '-e', 'floating-point', '-t', 'raw', '-',
    'synth', String(seconds), ...synth, ...effects];
}

function soxRaw(seconds, synth, effects) {
  return new Promise((ok, fail) => {
    const p = spawn(SOX, soxSynthArgs(seconds, synth, effects), { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = []; let err = '';
    p.stdout.on('data', (d) => chunks.push(d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', fail);
    p.on('close', (c) => {
      if (c !== 0) return fail(new Error(`sox failed: ${err}`));
      const b = Buffer.concat(chunks);
      ok(new Float32Array(b.buffer, b.byteOffset, b.length / 4).slice());
    });
  });
}

const env = (x, fn) => { for (let i = 0; i < x.length; i++) x[i] *= fn(i / RATE, i); return x; };

/** Synthesize the one-shot sample bank with sox. */
export async function buildBank() {
  const impactLen = 2.6;
  const [sub, body, snap, key, keyBody, check, tick, noise, padA, padB, padC] = await Promise.all([
    soxRaw(impactLen, ['sine', '55:28'], []),                          // pitch-dropping sub
    soxRaw(impactLen, ['sine', '110:46'], []),                         // harmonic body
    soxRaw(0.25, ['brownnoise'], ['lowpass', '900', 'lowpass', '900']), // soft thud transient
    soxRaw(0.05, ['whitenoise'], ['highpass', '2200', 'bandpass', '4200', '1.4q']),
    soxRaw(0.05, ['sine', '190:120'], []),
    soxRaw(0.22, ['sine', '1318.5'], []),                              // E6 soft ping
    soxRaw(0.07, ['whitenoise'], ['highpass', '7500', 'highpass', '7500']),
    soxRaw(6, ['pinknoise'], ['highpass', '500', 'lowpass', '9000']),   // riser source
    soxRaw(16, ['sine', '55'], []),
    soxRaw(16, ['sine', '82.41'], ['tremolo', '0.18', '30']),
    soxRaw(16, ['sine', '164.8'], ['tremolo', '0.11', '60']),
  ]);
  env(sub, (t) => Math.exp(-t / 0.55) * Math.min(1, t / 0.004));
  env(body, (t) => Math.exp(-t / 0.16) * Math.min(1, t / 0.003));
  env(snap, (t) => Math.exp(-t / 0.035));
  const impact = new Float32Array(sub.length);
  for (let i = 0; i < impact.length; i++) impact[i] = 0.95 * sub[i] + 0.35 * body[i] + (i < snap.length ? 0.9 * snap[i] : 0);
  env(key, (t) => Math.exp(-t / 0.006));
  env(keyBody, (t) => Math.exp(-t / 0.012));
  const keyS = new Float32Array(key.length);
  for (let i = 0; i < keyS.length; i++) keyS[i] = 0.7 * key[i] + 0.5 * keyBody[i];
  env(check, (t) => Math.exp(-t / 0.05) * Math.min(1, t / 0.002) * 0.35);
  env(tick, (t) => Math.exp(-t / 0.012));
  const pad = new Float32Array(padA.length);
  for (let i = 0; i < pad.length; i++) pad[i] = 0.6 * padA[i] + 0.28 * padB[i] + 0.1 * padC[i];
  return { impact, key: keyS, check, tick, noise, pad };
}

/** Render a riser of `dur` seconds: noise swelling with a brightening sine sweep. */
async function riser(dur, noise) {
  const sweep = await soxRaw(dur, ['sine', '180:1400'], []);
  const out = new Float32Array(Math.round(dur * RATE));
  for (let i = 0; i < out.length; i++) {
    const p = i / out.length;
    const amp = Math.pow(p, 2.6);
    out[i] = amp * (0.55 * noise[i % noise.length] + 0.12 * sweep[i]);
  }
  // hard stop 8 ms before the hit leaves a hair of silence so the impact lands clean
  const gap = Math.round(0.008 * RATE);
  out.fill(0, out.length - gap);
  return out;
}

/** Mix the plan into interleaved stereo float32. */
export async function mix(plan, duration) {
  const bank = await buildBank();
  const n = Math.round(duration * RATE);
  const L = new Float32Array(n), R = new Float32Array(n);
  const add = (buf, t, gain, pan, maxLen = buf.length, fadeOut = 0) => {
    const at = Math.round(t * RATE);
    const gl = gain * Math.cos((pan + 1) * Math.PI / 4) * Math.SQRT2;
    const gr = gain * Math.sin((pan + 1) * Math.PI / 4) * Math.SQRT2;
    const len = Math.min(maxLen, buf.length, n - at);
    const fo = Math.round(fadeOut * RATE);
    for (let i = 0; i < len; i++) {
      let s = buf[i];
      if (fo && i > len - fo) s *= (len - i) / fo;
      L[at + i] += s * gl; R[at + i] += s * gr;
    }
  };
  for (const e of plan) {
    if (e.kind === 'key') add(bank.key, e.t, e.gain, e.pan);
    else if (e.kind === 'check') add(bank.check, e.t, e.gain, e.pan);
    else if (e.kind === 'tick') add(bank.tick, e.t, e.gain * 0.5, e.pan);
    else if (e.kind === 'impact') add(bank.impact, e.t, e.gain, 0, Math.round(e.dur * RATE), 0.25);
    else if (e.kind === 'riser') add(await riser(e.dur, bank.noise), e.t, e.gain, 0);
    else if (e.kind === 'pad') {
      const len = Math.round(e.dur * RATE), fi = 1.2 * RATE;
      const p = new Float32Array(len);
      for (let i = 0; i < len; i++) p[i] = bank.pad[i % bank.pad.length] * Math.min(1, i / fi);
      add(p, e.t, e.gain, 0, len, 0.6);
    }
  }
  const out = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { out[2 * i] = Math.tanh(L[i] * 0.9); out[2 * i + 1] = Math.tanh(R[i] * 0.9); }
  return out;
}

/** ffmpeg argv: raw stereo float → loudness-normalized, faded AAC. */
export function encodeArgs({ out, duration, lufs = -14, fadeOut = 1.2 }) {
  return ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', 'pipe:0',
    '-af', `loudnorm=I=${lufs}:TP=-1.0:LRA=11,afade=t=out:st=${(duration - fadeOut).toFixed(3)}:d=${fadeOut},aresample=${RATE}`,
    '-c:a', 'aac', '-b:a', '192k', '-ar', String(RATE), '-ac', '2', '-t', String(duration), out];
}

/** Build the full soundtrack for a timeline and write it to `out` (.m4a). */
export async function renderAudio({ timeline, out }) {
  const plan = planAudio(timeline.audio, timeline.duration);
  const pcm = await mix(plan, timeline.duration);
  await mkdir(dirname(resolve(out)), { recursive: true });
  await new Promise((ok, fail) => {
    const p = spawn(FFMPEG, encodeArgs({ out, duration: timeline.duration, lufs: timeline.audio.lufs ?? -14 }), { stdio: ['pipe', 'inherit', 'inherit'] });
    p.on('close', (c) => (c === 0 ? ok() : fail(new Error(`ffmpeg audio encode exited ${c}`))));
    p.stdin.end(Buffer.from(pcm.buffer));
  });
  return { out, events: plan.length };
}
