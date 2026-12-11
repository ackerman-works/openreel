import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { frameCount, frameTime, timecode, parseTimes, validateBeats, beatAt, progress } from '../src/timeline.mjs';
import { planAudio, typingTimes, rng, soxSynthArgs, encodeArgs } from '../src/audio.mjs';
import {
  buildRequest, buildTregArgs, parseImages, buildFallbackRequest, parseFallbackUrl, isQuotaError, ENDPOINT,
} from '../src/nanobanana.mjs';
import { ffmpegArgs } from '../src/renderer.mjs';
import { parseCli, resolveScene, PRESETS } from '../bin/openreel.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const launch = JSON.parse(await readFile(join(ROOT, 'examples/openreel-launch/timeline.json'), 'utf8'));

// ── timeline math ─────────────────────────────────────────
test('frame math is exact at 60fps', () => {
  assert.equal(frameCount(24, 60), 1440);
  assert.equal(frameTime(120, 60), 2);
  assert.equal(frameTime(1439, 60), 1439 / 60);
  assert.throws(() => frameCount(0, 60));
});

test('SMPTE timecode', () => {
  assert.equal(timecode(0), '00:00:00:00');
  assert.equal(timecode(2.4), '00:00:02:24');
  assert.equal(timecode(23 + 59 / 60), '00:00:23:59');
  assert.equal(timecode(3661.5, 30), '01:01:01:15');
});

test('preview time parsing', () => {
  assert.deepEqual(parseTimes('2.4, 6.2,9.5'), [2.4, 6.2, 9.5]);
  assert.deepEqual(parseTimes(''), []);
  assert.throws(() => parseTimes('1,abc'));
  assert.throws(() => parseTimes('-1'));
});

test('launch cut sheet is contiguous and covers 24s', () => {
  assert.equal(launch.duration, 24);
  assert.equal(launch.beats.length, 6);
  assert.ok(validateBeats(launch.beats, launch.duration));
  assert.equal(beatAt(launch.beats, 9.5).id, 'keyframes');
  assert.equal(beatAt(launch.beats, 17.2).id, 'specs');
  assert.equal(progress(5, 0, 10), 0.5);
  assert.throws(() => validateBeats([{ start: 0, end: 1 }, { start: 1.5, end: 2 }], 2));
});

// ── audio plan ───────────────────────────────────────────
test('audio plan: impacts land exactly on every beat cut', () => {
  const plan = planAudio(launch.audio, launch.duration);
  const impacts = plan.filter((e) => e.kind === 'impact').map((e) => e.t);
  for (const b of launch.beats.slice(1)) assert.ok(impacts.includes(b.start), `no impact at cut ${b.start}s`);
  assert.ok(impacts.includes(2.0), 'slam at 2.0s');
  for (const t of [18.1, 19.0, 19.9]) assert.ok(impacts.includes(t), `spec slam ${t}`);
});

test('audio plan: risers end on impacts, keystrokes match the typed command', () => {
  const plan = planAudio(launch.audio, launch.duration);
  const impacts = new Set(plan.filter((e) => e.kind === 'impact').map((e) => e.t));
  for (const r of plan.filter((e) => e.kind === 'riser')) {
    assert.ok(impacts.has(+(r.t + r.dur).toFixed(4)), `riser at ${r.t} does not resolve on a hit`);
  }
  const keys = plan.filter((e) => e.kind === 'key');
  assert.equal(keys.length, 'npx openreel render --engine nano-banana-3'.length);
  assert.ok(keys.every((k) => k.t >= 0.3 && k.t < 1.3));
  assert.deepEqual(typingTimes(4, 0, 1), [0, 0.25, 0.5, 0.75]);
});

test('audio plan is deterministic and sorted', () => {
  const a = planAudio(launch.audio, 24), b = planAudio(launch.audio, 24);
  assert.deepEqual(a, b);
  for (let i = 1; i < a.length; i++) assert.ok(a[i].t >= a[i - 1].t);
  const r1 = rng(5), r2 = rng(5);
  assert.equal(r1(), r2());
  assert.throws(() => planAudio({ impacts: [30] }, 24));
});

test('audio tool argv', () => {
  const s = soxSynthArgs(1.2, ['sine', '55:28']);
  assert.deepEqual(s.slice(-4), ['synth', '1.2', 'sine', '55:28']);
  assert.ok(s.includes('48000'));
  const e = encodeArgs({ out: 'x.m4a', duration: 24, lufs: -14 });
  assert.ok(e.join(' ').includes('loudnorm=I=-14'));
  assert.ok(e.join(' ').includes('afade=t=out:st=22.800'));
  assert.ok(launch.audio.lufs >= -16 && launch.audio.lufs <= -12);
});

// ── Nano Banana 3 ────────────────────────────────────────
test('Nano Banana 3 request body', () => {
  const b = buildRequest({ prompt: 'prism', size: '2K', aspect: '1:1', transparent: true });
  assert.deepEqual(b.generationConfig.imageConfig, { imageSize: '2K', aspectRatio: '1:1', background: 'transparent' });
  assert.equal(b.generationConfig.thinkingConfig.thinkingLevel, 'minimal');
  assert.deepEqual(b.generationConfig.responseModalities, ['IMAGE']);
  assert.equal(buildRequest({ prompt: 'x' }).generationConfig.imageConfig.background, undefined);
  assert.throws(() => buildRequest({ prompt: 'x', size: '3K' }));
  assert.throws(() => buildRequest({ prompt: '' }));
  const args = buildTregArgs(b);
  assert.equal(args[0], '--json');
  assert.equal(args[2], ENDPOINT);
  assert.ok(args.includes('model=gemini-nano-banana-3'));
  assert.equal(JSON.parse(args.at(-1)).contents[0].parts[0].text, 'prism');
});

test('Nano Banana 3 response parser handles raw + treg envelope', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
  const raw = { candidates: [{ content: { parts: [{ text: 'ok' }, { inlineData: { mimeType: 'image/png', data: png } }] }, finishReason: 'STOP' }] };
  const [img] = parseImages(raw);
  assert.equal(img.mimeType, 'image/png');
  assert.equal(img.buffer[1], 0x50);
  assert.equal(parseImages(JSON.stringify({ result: raw, _treg: { http_status: 200 } }))[0].buffer.length, 4);
  assert.throws(() => parseImages({ promptFeedback: { blockReason: 'SAFETY' }, candidates: [] }), /SAFETY/);
});

test('quota fallback route', () => {
  assert.ok(isQuotaError(new Error('treg exited 1: {"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}')));
  assert.ok(!isQuotaError(new Error('400 bad request')));
  const f = buildFallbackRequest({ prompt: 'prism', size: '2K', aspect: '1:1', transparent: true });
  assert.equal(f.size, '1:1'); assert.equal(f.resolution, '2K');
  assert.match(f.prompt, /#000000/);
  assert.equal(parseFallbackUrl({ status: 'completed', output: { image_urls: ['https://x/y.png'] } }), 'https://x/y.png');
  assert.throws(() => parseFallbackUrl({ status: 'failed' }));
});

// ── renderer + CLI ───────────────────────────────────────
test('ffmpeg pipe argv streams PNG from stdin', () => {
  const a = ffmpegArgs({ fps: 60, out: 'o.mp4', audio: 'a.m4a', duration: 24 });
  const s = a.join(' ');
  assert.ok(s.includes('-f image2pipe -vcodec png -r 60 -i pipe:0'));
  assert.ok(s.includes('-c:v libx264') && s.includes('-pix_fmt yuv420p') && s.includes('+faststart'));
  assert.ok(s.includes('-c:a aac'));
  assert.ok(!ffmpegArgs({ fps: 60, out: 'o.mp4' }).includes('aac'));
  assert.ok(ffmpegArgs({ fps: 60, out: 'o.mp4', maxrate: '3.3M' }).join(' ').includes('-maxrate 3.3M -bufsize 6.6M'));
});

test('CLI arg parsing', () => {
  const r = parseCli(['render', 'launch', '--fps', '60', '--width', '1920', '--duration', '24', '--out', 'out/x.mp4']);
  assert.equal(r.command, 'render'); assert.equal(r.target, 'launch');
  assert.equal(r.opts.fps, 60); assert.equal(r.opts.duration, 24); assert.equal(r.opts.out, 'out/x.mp4');
  const a = parseCli(['asset', '--prompt', 'hero', '--size', '2K', '--aspect', '1:1', '--transparent', '--out', 'a.png']);
  assert.equal(a.opts.transparent, true); assert.equal(a.opts.aspect, '1:1');
  assert.throws(() => parseCli(['asset', '--out', 'a.png']), /prompt/);
  assert.throws(() => parseCli(['render']), /scene/);
  assert.throws(() => parseCli(['render', 'x', '--fps=-2']), /positive/);
  assert.throws(() => parseCli(['render', 'x', '--bogus']));
  assert.ok(resolveScene('launch').endsWith(PRESETS.launch));
  assert.ok(resolveScene('scenes/demo', '/w').endsWith('/w/scenes/demo/index.html'));
});

// ── brand hygiene ────────────────────────────────────────
const BANNED = [['ma', 'than'], ['imma', 'thanr'], ['ma', 'than', '.raj'], ['raj', '43']].map((p) => p.join(''));
const TEXT = new Set(['.mjs', '.js', '.json', '.md', '.html', '.css', '.txt', '']);

async function* walk(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (['.git', 'node_modules', 'out'].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}

test('brand hygiene: no banned personal terms anywhere in the repo', async () => {
  const hits = [];
  for await (const f of walk(ROOT)) {
    if (!TEXT.has(extname(f)) || (await stat(f)).size > 2_000_000) continue;
    const body = (await readFile(f, 'utf8')).toLowerCase();
    for (const term of BANNED) if (body.includes(term)) hits.push(`${f.slice(ROOT.length)}: ${term}`);
  }
  assert.deepEqual(hits, []);
});

test('brand hygiene: package author is Levi A / Ackerman Works', async () => {
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.author, /Levi A/);
  assert.equal(pkg.license, 'MIT');
  assert.deepEqual(pkg.dependencies ?? {}, {});
  assert.equal(pkg.type, 'module');
});
