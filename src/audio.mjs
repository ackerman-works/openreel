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
 * Event: { t, kind, gain, pan, dur? }. Every `t` is placed at sample Math.round(t * RATE).
 */
export function planAudio(audio, duration) {
  const r = rng(audio.seed ?? 7);
  const ev = [];
  const keys = audio.keys ?? (audio.typing ? typingTimes(audio.typing.chars, audio.typing.start, audio.typing.end) : []);
  for (const t of keys) ev.push({ t, kind: 'key', gain: 0.5 + r() * 0.18, pan: (r() - 0.5) * 0.5 });
  for (const t of audio.checks ?? []) ev.push({ t, kind: 'check', gain: 0.5, pan: 0 });
  for (const t of audio.blips ?? []) ev.push({ t, kind: 'blip', gain: 0.4, pan: 0 });
  for (const t of audio.clicks ?? []) ev.push({ t, kind: 'click', gain: 0.75, pan: 0.15 });
  for (const hit of audio.impacts ?? []) {
    const h = typeof hit === 'number' ? { t: hit } : hit;
    ev.push({ t: h.t, kind: 'impact', gain: h.gain ?? 1, pan: 0, dur: h.tail ?? 1.4 });
  }
  for (const [a, b] of audio.risers ?? []) ev.push({ t: a, kind: 'riser', gain: 0.55, pan: 0, dur: +(b - a).toFixed(6) });
  if (audio.ticks) {
    const { start, end, interval } = audio.ticks;
    const n = Math.round((end - start) / interval);
    for (let k = 0; k < n; k++) {
      const t = +(start + k * interval).toFixed(6);
      const onBeat = k % 2 === 0;
      ev.push({ t, kind: 'tick', gain: onBeat ? 0.3 : 0.2, pan: k % 2 ? 0.35 : -0.35 });
    }
  }
  for (const [a, b] of audio.pad ?? []) ev.push({ t: a, kind: 'pad', gain: 0.2, pan: 0, dur: +(b - a).toFixed(6) });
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

function soxRaw(seconds, synth, effects = []) {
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
// 1 ms linear attack: the transient peaks on sample ~48 after the cue, never later.
const ATTACK = 0.001;
const attack = (t) => Math.min(1, t / ATTACK);

/**
 * Synthesize the one-shot sample bank with sox. Oscillators start at phase 25%
 * (cosine) so every hit is at full amplitude within ATTACK of its cue sample;
 * no reverb or filters sit in front of a transient.
 */
export async function buildBank() {
  const impactLen = 3.6;
  const [sub, body, kick, click, key, keyBody, check, blip, tick, mclick, noise, padA, padB, padC] = await Promise.all([
    soxRaw(impactLen, ['sine', '55:28', '0', '25']),               // pitch-dropping sub, cosine start
    soxRaw(impactLen, ['sine', '110:46', '0', '25']),              // harmonic body
    soxRaw(0.25, ['sine', '160:42', '0', '25']),                   // punchy kick sweep
    soxRaw(0.01, ['whitenoise']),                                  // raw beater click (unfiltered → zero delay)
    soxRaw(0.05, ['whitenoise'], ['highpass', '2200']),
    soxRaw(0.05, ['sine', '190:120', '0', '25']),
    soxRaw(0.22, ['sine', '1318.5']),                              // E6 soft ping
    soxRaw(0.16, ['sine', '987.8']),                               // B5 blip for on-beat accents
    soxRaw(0.07, ['whitenoise'], ['highpass', '7500', 'highpass', '7500']),
    soxRaw(0.03, ['sine', '2600:1800', '0', '25']),                // UI mouse click
    soxRaw(6, ['pinknoise'], ['highpass', '500', 'lowpass', '9000']),
    soxRaw(16, ['sine', '55']),
    soxRaw(16, ['sine', '82.41'], ['tremolo', '0.25', '30']),
    soxRaw(16, ['sine', '164.8'], ['tremolo', '0.125', '60']),
  ]);
  env(sub, (t) => Math.exp(-t / 0.7) * attack(t));
  env(body, (t) => Math.exp(-t / 0.18) * attack(t));
  env(kick, (t) => Math.exp(-t / 0.055) * attack(t));
  env(click, (t) => Math.exp(-t / 0.0015));
  const impact = new Float32Array(sub.length);
  for (let i = 0; i < impact.length; i++) {
    impact[i] = 0.7 * sub[i] + 0.24 * body[i] + (i < kick.length ? 1.0 * kick[i] : 0) + (i < click.length ? 0.8 * click[i] : 0);
  }
  env(key, (t) => Math.exp(-t / 0.006));
  env(keyBody, (t) => Math.exp(-t / 0.012) * attack(t));
  const keyS = new Float32Array(key.length);
  for (let i = 0; i < keyS.length; i++) keyS[i] = 0.7 * key[i] + 0.5 * keyBody[i];
  env(check, (t) => Math.exp(-t / 0.05) * attack(t) * 0.35);
  env(blip, (t) => Math.exp(-t / 0.035) * attack(t) * 0.3);
  env(tick, (t) => Math.exp(-t / 0.012));
  env(mclick, (t) => Math.exp(-t / 0.004) * attack(t * 2));
  const pad = new Float32Array(padA.length);
  for (let i = 0; i < pad.length; i++) pad[i] = 0.6 * padA[i] + 0.28 * padB[i] + 0.1 * padC[i];
  return { impact, key: keyS, check, blip, tick, click: mclick, noise, pad };
}

/** A riser of `dur` seconds that resolves into the next hit with 6 ms of clean silence. */
async function riser(dur, noise) {
  const sweep = await soxRaw(dur, ['sine', '180:1400']);
  const out = new Float32Array(Math.round(dur * RATE));
  for (let i = 0; i < out.length; i++) {
    const p = i / out.length;
    out[i] = Math.pow(p, 2.6) * (0.5 * noise[i % noise.length] + 0.12 * sweep[i]);
  }
  out.fill(0, out.length - Math.round(0.006 * RATE));
  return out;
}

/** Mix the plan into two float32 channels, each event starting at sample Math.round(t * RATE). */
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
    else if (e.kind === 'blip') add(bank.blip, e.t, e.gain, e.pan);
    else if (e.kind === 'click') add(bank.click, e.t, e.gain, e.pan);
    else if (e.kind === 'tick') add(bank.tick, e.t, e.gain * 0.5, e.pan);
    else if (e.kind === 'impact') add(bank.impact, e.t, e.gain, 0, Math.round(e.dur * RATE), Math.min(0.6, e.dur / 2));
    else if (e.kind === 'riser') add(await riser(e.dur, bank.noise), e.t, e.gain, 0);
    else if (e.kind === 'pad') {
      const len = Math.round(e.dur * RATE), fi = 1.0 * RATE;
      const p = new Float32Array(len);
      for (let i = 0; i < len; i++) p[i] = bank.pad[i % bank.pad.length] * Math.min(1, i / fi);
      add(p, e.t, e.gain, 0, len, 0.8);
    }
  }
  return [L, R];
}

/** Integrated loudness (LUFS) of planar float PCM, measured by ffmpeg's ebur128. */
export async function measureLufs(L, R) {
  const inter = interleave(L, R);
  const err = await new Promise((ok, fail) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-nostats', '-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', 'pipe:0',
      '-af', 'ebur128', '-f', 'null', '-'], { stdio: ['pipe', 'ignore', 'pipe'] });
    let e = ''; p.stderr.on('data', (d) => (e += d));
    p.on('close', (c) => (c === 0 ? ok(e) : fail(new Error('ebur128 failed'))));
    p.stdin.end(Buffer.from(inter.buffer));
  });
  const m = err.slice(err.lastIndexOf('Summary')).match(/I:\s+(-?[\d.]+) LUFS/);
  if (!m) throw new Error('could not read integrated loudness');
  return Number(m[1]);
}

/** Soft limiter: identity below `knee`, smooth ceiling at 0.92. Sample-local, so it never moves a transient. */
export function limit(x, knee = 0.72, ceil = 0.92) {
  const a = Math.abs(x);
  if (a <= knee) return x;
  return Math.sign(x) * (knee + (ceil - knee) * Math.tanh((a - knee) / (ceil - knee)));
}

function interleave(L, R) {
  const out = new Float32Array(L.length * 2);
  for (let i = 0; i < L.length; i++) { out[2 * i] = L[i]; out[2 * i + 1] = R[i]; }
  return out;
}

/**
 * Constant-gain loudness normalization (two measure passes) + sample-local limiter + linear fade-out.
 * Unlike dynamic loudnorm this never shifts or smears a transient in time.
 */
export async function master(L, R, { lufs = -14, fadeOut = 1.2, duration }) {
  let gain = 1;
  for (let pass = 0; pass < 2; pass++) {
    const tl = new Float32Array(L.length), tr = new Float32Array(R.length);
    for (let i = 0; i < L.length; i++) { tl[i] = limit(L[i] * gain); tr[i] = limit(R[i] * gain); }
    const measured = await measureLufs(tl, tr);
    gain *= Math.pow(10, (lufs - measured) / 20);
  }
  const fs = Math.round((duration - fadeOut) * RATE), fl = Math.round(fadeOut * RATE);
  for (let i = 0; i < L.length; i++) {
    const f = i < fs ? 1 : Math.max(0, 1 - (i - fs) / fl);
    L[i] = limit(L[i] * gain) * f; R[i] = limit(R[i] * gain) * f;
  }
  return { gain };
}

/** ffmpeg argv: raw stereo float → .wav (pcm, zero priming) or .m4a (AAC). */
export function encodeArgs({ out, duration }) {
  const codec = out.endsWith('.wav') ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'aac', '-b:a', '192k'];
  return ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', 'pipe:0',
    ...codec, '-ar', String(RATE), '-ac', '2', '-t', String(duration), out];
}

/** Build the full soundtrack for a timeline and write it to `out` (.wav for muxing, .m4a standalone). */
export async function renderAudio({ timeline, out }) {
  const plan = planAudio(timeline.audio, timeline.duration);
  const [L, R] = await mix(plan, timeline.duration);
  const { gain } = await master(L, R, { lufs: timeline.audio.lufs ?? -14, duration: timeline.duration });
  await mkdir(dirname(resolve(out)), { recursive: true });
  await new Promise((ok, fail) => {
    const p = spawn(FFMPEG, encodeArgs({ out, duration: timeline.duration }), { stdio: ['pipe', 'inherit', 'inherit'] });
    p.on('close', (c) => (c === 0 ? ok() : fail(new Error(`ffmpeg audio encode exited ${c}`))));
    p.stdin.end(Buffer.from(interleave(L, R).buffer));
  });
  return { out, events: plan.length, gain };
}
