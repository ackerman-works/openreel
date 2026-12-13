// One-command URL to 60fps trailer pipeline.
// warm daemon -> 4 live plates + DOM facts -> director storyboard -> beat-locked sox score
// -> deterministic CDP render of templates/film.html -> H.264 MP4 -> ffprobe receipt.
import { spawn } from 'node:child_process';
import { open, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureViewport, daemonStatus, openBrowser, startDaemon, stopDaemon, parseColor, toHex } from './daemon.mjs';
import { DOM_PROBE, extractFacts, direct } from './director.mjs';
import { FFMPEG } from './renderer.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const FFPROBE = process.env.OPENREEL_FFPROBE ?? join(dirname(FFMPEG), 'ffprobe');
export const TEMPLATE = join(ROOT, 'templates', 'film.html');

export const FORMATS = Object.freeze({ '16x9': { width: 1920, height: 1080 }, '9x16': { width: 1080, height: 1920 } });
export const VIEWPORTS = Object.freeze({
  desktop: { width: 1440, height: 900, scale: 2, mobile: false },
  mobile: { width: 390, height: 844, scale: 3, mobile: true },
});
/** The four live plates: desktop hero 0%, mid 35%, proof 70%, mobile hero. */
export const PLATES = Object.freeze([
  { name: 'hero', viewport: 'desktop', scroll: 0 },
  { name: 'mid', viewport: 'desktop', scroll: 0.35 },
  { name: 'proof', viewport: 'desktop', scroll: 0.7 },
  { name: 'mobile', viewport: 'mobile', scroll: 0 },
]);

/** --format 16x9 | 9x16 | both -> ordered list of format keys. */
export function parseFormats(f = '16x9') {
  const v = String(f).toLowerCase().replace(':', 'x');
  if (v === 'both') return ['16x9', '9x16'];
  if (!FORMATS[v]) throw new Error(`--format must be 16x9, 9x16 or both (got ${f})`);
  return [v];
}

export function normalizeAccent(hex) {
  if (hex === undefined) return undefined;
  const c = parseColor(hex.startsWith('#') ? hex : `#${hex}`);
  if (!c) throw new Error(`--accent must be a hex color like #10B981 (got ${hex})`);
  return toHex(c);
}

export function normalizeUrl(u) {
  if (!u) throw new Error('from-url: a URL is required');
  const s = /^https?:\/\//i.test(u) ? u : `https://${u}`;
  const url = new URL(s);
  if (!/^https?:$/.test(url.protocol)) throw new Error('from-url: only http(s) URLs are supported');
  return url.href;
}

/** Soundtrack cue sheet locked to the storyboard grid (consumed by src/audio.mjs planAudio). */
export function audioFromStoryboard(sb) {
  const beat = 60 / sb.bpm, eighth = beat / 2;
  const B = sb.beats;
  const r6 = (x) => +x.toFixed(6);
  const last = B.at(-1);
  return {
    seed: 61,
    lufs: -14,
    impacts: B.map((b, i) => ({ t: b.start, gain: i === 0 ? 0.75 : i === B.length - 1 ? 1.1 : 0.95, tail: i === B.length - 1 ? 3.4 : i === 1 ? 2.2 : 1.4 })),
    risers: [[r6(B[1].start - 2 * beat), B[1].start], [r6(last.start - 2 * beat), last.start]],
    ticks: { start: B[1].start, end: last.start, interval: eighth },
    blips: B.slice(1, -1).map((b) => r6(b.start + beat)),
    clicks: [r6(last.start + beat)],
    pad: [[B[1].start, last.start], [last.start, r6(sb.duration - eighth)]],
  };
}

/** Walk top-level MP4 atoms with an async reader. Returns [{ type, offset, size }]. */
export async function topLevelAtoms(readAt, fileSize, max = 64) {
  const atoms = [];
  let off = 0;
  while (off + 8 <= fileSize && atoms.length < max) {
    const h = await readAt(off, 16);
    let size = h.readUInt32BE(0);
    const type = h.toString('latin1', 4, 8);
    if (size === 1) size = Number(h.readBigUInt64BE(8));
    else if (size === 0) size = fileSize - off;
    if (size < 8) break;
    atoms.push({ type, offset: off, size });
    off += size;
  }
  return atoms;
}

/** moov before mdat means the file streams before it fully downloads (+faststart). */
export const isFaststart = (atoms) => {
  const m = atoms.findIndex((a) => a.type === 'moov'), d = atoms.findIndex((a) => a.type === 'mdat');
  return m >= 0 && d >= 0 && m < d;
};

function run(bin, args) {
  return new Promise((ok, fail) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', fail);
    p.on('close', (c) => (c === 0 ? ok(out) : fail(new Error(`${bin} exited ${c}: ${err.slice(-300)}`))));
  });
}

/** ffprobe + atom scan of a finished MP4. */
export async function probeMp4(file) {
  const j = JSON.parse(await run(FFPROBE, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]));
  const v = j.streams.find((s) => s.codec_type === 'video');
  const a = j.streams.find((s) => s.codec_type === 'audio');
  const [n, d] = String(v?.r_frame_rate ?? '0/1').split('/').map(Number);
  const fh = await open(file, 'r');
  const size = (await fh.stat()).size;
  let atoms;
  try {
    atoms = await topLevelAtoms(async (o, len) => { const b = Buffer.alloc(len); await fh.read(b, 0, len, o); return b; }, size);
  } finally { await fh.close(); }
  return {
    file, bytes: size, duration: Number(j.format?.duration ?? 0),
    video: v ? { codec: v.codec_name, profile: v.profile, pixFmt: v.pix_fmt, width: v.width, height: v.height, fps: d ? n / d : 0, frames: Number(v.nb_frames ?? 0) } : null,
    audio: a ? { codec: a.codec_name, sampleRate: Number(a.sample_rate), channels: a.channels } : null,
    faststart: isFaststart(atoms), atoms: atoms.map((x) => x.type),
  };
}

/** Throws with every failed expectation listed. */
export function verifyProbe(p, { width, height, fps = 60, duration }) {
  const errs = [];
  if (!p.video) errs.push('no video stream');
  else {
    if (p.video.codec !== 'h264') errs.push(`codec ${p.video.codec} != h264`);
    if (p.video.pixFmt !== 'yuv420p') errs.push(`pix_fmt ${p.video.pixFmt} != yuv420p`);
    if (Math.abs(p.video.fps - fps) > 0.01) errs.push(`fps ${p.video.fps} != ${fps}`);
    if (width && p.video.width !== width) errs.push(`width ${p.video.width} != ${width}`);
    if (height && p.video.height !== height) errs.push(`height ${p.video.height} != ${height}`);
  }
  if (!p.audio) errs.push('no audio stream');
  if (!p.faststart) errs.push('moov atom is not before mdat (no faststart)');
  if (duration && Math.abs(p.duration - duration) > 0.1) errs.push(`duration ${p.duration} != ${duration}`);
  if (errs.length) throw new Error(`ffprobe check failed: ${errs.join('; ')}`);
  return true;
}

/** Timestamps for the 3 QA keyframes: hero plate, proof plate, CTA. */
export function keyframeTimes(sb) {
  const at = (b, f) => +(b.start + (b.end - b.start) * f).toFixed(3);
  return [at(sb.beats[1], 0.7), at(sb.beats[3], 0.7), at(sb.beats[5], 0.6)];
}

async function extractFrame(mp4, t, out) {
  await run(FFMPEG, ['-y', '-v', 'error', '-ss', String(t), '-i', mp4, '-frames:v', '1', '-q:v', '2', out]);
  return out;
}

/** Capture the four plates (+ DOM probe) through one browser session, two isolated tabs in parallel. */
export async function capturePlates(session, url, outDir) {
  const groups = {};
  for (const p of PLATES) (groups[p.viewport] ??= []).push({ name: p.name, scroll: p.scroll, out: join(outDir, 'plates', `${p.name}.png`) });
  const [desk, mob] = await Promise.all([
    captureViewport(session, url, VIEWPORTS.desktop, groups.desktop, { probe: DOM_PROBE }),
    captureViewport(session, url, VIEWPORTS.mobile, groups.mobile),
  ]);
  const shots = Object.fromEntries([...desk.shots, ...mob.shots].map((s) => [s.name, s]));
  return { dom: desk.probed, accent: desk.accentColor, title: desk.title, shots };
}

/**
 * Full pipeline. Returns { outputs, storyboard, timings, probes, frames }.
 * opts: { format, out, bpm, accent, keepDaemon, env, log, render (injectable for tests) }
 */
export async function fromUrl(rawUrl, opts = {}) {
  const { format = '16x9', bpm = 120, keepDaemon = false, env = process.env, log = () => {} } = opts;
  const url = normalizeUrl(rawUrl);
  const formats = parseFormats(format);
  const accentOverride = normalizeAccent(opts.accent);
  if (!(bpm >= 110 && bpm <= 146)) throw new Error('--bpm must be between 110 and 146 (keeps the trailer 18 to 24 s)');
  const outDir = resolve(opts.out ?? join('out', new URL(url).hostname.replace(/^www\./, '')));
  await mkdir(join(outDir, 'plates'), { recursive: true });
  const T = { start: Date.now() };

  // 1. warm daemon
  const pre = await daemonStatus(env);
  const st = pre.running ? { ...pre, started: false } : await startDaemon({ env });
  const startedHere = st.started;
  log(`daemon ${startedHere ? `booted in ${st.bootMs} ms` : 'warm'} (pid ${st.pid}, ${st.product ?? 'chrome'})`);
  let session;
  try {
    session = await openBrowser({ env });

    // 2. capture plates
    const t1 = Date.now();
    const cap = await capturePlates(session, url, outDir);
    T.captureMs = Date.now() - t1;
    log(`captured 4 live plates in ${T.captureMs} ms`);

    // 3. direct
    const facts = extractFacts(cap.dom, { url, accent: accentOverride ?? cap.accent, plates: cap.shots });
    await writeFile(join(outDir, 'facts.json'), JSON.stringify(facts, null, 2) + '\n');
    const { storyboard, ms } = await direct(facts, { bpm, env, log });
    T.directMs = ms;
    storyboard.plates = Object.fromEntries(Object.entries(cap.shots).map(([k, s]) => [k, {
      src: `plates/${k}.png`, viewport: s.viewport, scrollY: s.scrollY, scrollFraction: s.scrollFraction, sha256: s.sha256,
    }]));
    await writeFile(join(outDir, 'storyboard.json'), JSON.stringify(storyboard, null, 2) + '\n');
    log(`storyboard by ${storyboard.source} director in ${ms} ms: ${storyboard.beats.map((b) => b.headline).join(' | ')}`);
  } finally {
    await session?.close();
    if (startedHere && !keepDaemon) await stopDaemon({ env });
  }
  const storyboard = JSON.parse(await readFile(join(outDir, 'storyboard.json'), 'utf8'));

  // 4 + 5. score and render
  const scene = join(outDir, 'film.html');
  await copyFile(TEMPLATE, scene);
  const timeline = { duration: storyboard.duration, audio: audioFromStoryboard(storyboard) };
  const wav = join(outDir, `.score-${process.pid}.wav`);
  const t3 = Date.now();
  const outputs = [], probes = [], frames = [];
  try {
    const { renderAudio } = await import('./audio.mjs');
    await renderAudio({ timeline, out: wav });
    const renderFn = opts.render ?? (await import('./renderer.mjs')).render;
    for (const f of formats) {
      const { width, height } = FORMATS[f];
      const out = join(outDir, `trailer-${f}.mp4`);
      const r0 = Date.now();
      let last = 0;
      await renderFn({
        scene, out, fps: 60, width, height, duration: storyboard.duration, audio: wav, crf: 20, preset: 'medium', maxrate: '6M', repoRoot: ROOT,
        onProgress: (i, total, ms) => {
          if (i === total || Date.now() - last > 1000) { last = Date.now(); log(`render ${f}: frame ${i}/${total} at ${(i / (ms / 1000)).toFixed(1)} fps`, true); }
        },
      });
      const probe = await probeMp4(out);
      verifyProbe(probe, { width, height, fps: 60, duration: storyboard.duration });
      probe.renderMs = Date.now() - r0;
      probes.push(probe);
      outputs.push(out);
      const prefix = f === '16x9' ? 'frame' : `frame-${f}`;
      for (const [k, t] of keyframeTimes(storyboard).entries()) frames.push(await extractFrame(out, t, join(outDir, `${prefix}-${k + 1}.jpg`)));
    }
  } finally {
    await rm(wav, { force: true });
  }
  T.renderMs = Date.now() - t3;
  T.totalS = +((Date.now() - T.start) / 1000).toFixed(2);
  const receipt = { url, source: storyboard.source, model: storyboard.model, timings: { captureMs: T.captureMs, directMs: T.directMs, renderMs: T.renderMs, totalS: T.totalS }, outputs, frames, probes };
  await writeFile(join(outDir, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  return { ...receipt, storyboard, outDir };
}
