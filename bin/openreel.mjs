#!/usr/bin/env node
// OpenReel CLI — code-first launch cinema. Zero dependencies.
import { parseArgs } from 'node:util';
import { readFile, stat, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const HELP = `openreel — code-first launch cinema for indie builders

Usage
  openreel asset  --prompt "..." [--size 2K] [--aspect 16:9] [--transparent] --out assets/hero.png
  openreel render <scene.html|dir|preset> [--out out/video.mp4] [--fps 60] [--width 1920]
                  [--height 1080] [--duration 24] [--aspect 9:16] [--no-audio] [--crf 18] [--preset medium] [--maxrate 3.2M]
                  [--preview-frames 1,4,8.5 --preview-out /tmp/frame-%d.png]
  openreel audio  <scene dir|timeline.json> --out out/audio.m4a

Presets
  launch    examples/openreel-launch (the 24s OpenReel trailer)
`;

export const PRESETS = { launch: 'examples/openreel-launch/index.html' };

const OPTIONS = {
  prompt: { type: 'string' }, size: { type: 'string', default: '2K' }, aspect: { type: 'string' },
  transparent: { type: 'boolean', default: false }, out: { type: 'string' },
  fps: { type: 'string' }, width: { type: 'string' }, height: { type: 'string' }, duration: { type: 'string' },
  crf: { type: 'string' }, preset: { type: 'string' }, maxrate: { type: 'string' }, 'no-audio': { type: 'boolean', default: false },
  'preview-frames': { type: 'string' }, 'preview-out': { type: 'string' }, help: { type: 'boolean', short: 'h' },
};

/** Parse argv into { command, target, opts } with numeric coercion and validation. */
export function parseCli(argv) {
  const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  const [command, target] = positionals;
  const num = (k) => {
    if (values[k] === undefined) return undefined;
    const n = Number(values[k]);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`--${k} must be a positive number`);
    return n;
  };
  const opts = {
    ...values, fps: num('fps'), width: num('width'), height: num('height'), duration: num('duration'), crf: values.crf !== undefined ? Number(values.crf) : undefined,
  };
  if (command === 'asset') {
    if (!opts.prompt) throw new Error('asset: --prompt is required');
    if (!opts.out) throw new Error('asset: --out is required');
  }
  if ((command === 'render' || command === 'audio') && !target) throw new Error(`${command}: a scene path or preset is required`);
  return { command, target, opts };
}

/** Resolve a scene argument (preset, dir, or html file) to an index.html path. */
export function resolveScene(target, cwd = process.cwd()) {
  if (PRESETS[target]) return join(ROOT, PRESETS[target]);
  const p = resolve(cwd, target);
  if (p.endsWith('.html')) return p;
  return join(p, 'index.html');
}

/** Parse "9:16" → { width: 1080, height: 1920 } (long edge 1920). */
export function aspectSize(aspect, longEdge = 1920) {
  const m = String(aspect).match(/^(\d+(?:\.\d+)?)[:/x](\d+(?:\.\d+)?)$/);
  if (!m) throw new Error(`bad --aspect ${aspect} (use e.g. 16:9 or 9:16)`);
  const [a, b] = [Number(m[1]), Number(m[2])];
  const even = (n) => Math.round(n / 2) * 2;
  return a >= b ? { width: longEdge, height: even(longEdge * b / a) } : { width: even(longEdge * a / b), height: longEdge };
}

/** Load a scene's timeline.json, merging a shared cut sheet from src/beats.mjs when it names one. */
export async function loadTimeline(sceneFile) {
  const f = join(dirname(sceneFile), 'timeline.json');
  if (!existsSync(f)) return null;
  const tl = JSON.parse(await readFile(f, 'utf8'));
  if (tl.cutSheet) {
    const { CUT_SHEETS } = await import('../src/beats.mjs');
    const sheet = CUT_SHEETS[tl.cutSheet];
    if (!sheet) throw new Error(`unknown cutSheet: ${tl.cutSheet}`);
    return { ...sheet, ...tl };
  }
  return tl;
}

async function main(argv) {
  if (!argv.length || argv.includes('-h') || argv.includes('--help')) { process.stdout.write(HELP); return; }
  const { command, target, opts } = parseCli(argv);

  if (command === 'asset') {
    const { generateAsset } = await import('../src/nanobanana.mjs');
    const r = await generateAsset({ prompt: opts.prompt, size: opts.size, aspect: opts.aspect ?? '16:9', transparent: opts.transparent, out: opts.out, log: (m) => console.error(`openreel: ${m}`) });
    console.log(`✓ ${r.out} · ${(r.bytes / 1024).toFixed(0)} KB · ${r.provider}`);
    return;
  }

  if (command === 'audio') {
    const { renderAudio } = await import('../src/audio.mjs');
    const timeline = await loadTimeline(target.endsWith('.json') ? join(dirname(resolve(target)), 'index.html') : resolveScene(target));
    const r = await renderAudio({ timeline, out: opts.out ?? 'out/audio.m4a' });
    console.log(`✓ ${r.out} · ${r.events} cues`);
    return;
  }

  if (command === 'render') {
    const { render, previewFrames } = await import('../src/renderer.mjs');
    const scene = resolveScene(target);
    if (!existsSync(scene)) throw new Error(`scene not found: ${scene}`);
    const tl = await loadTimeline(scene);
    const sized = opts.aspect ? aspectSize(opts.aspect) : {};
    const fps = opts.fps ?? tl?.fps ?? 60;
    const width = opts.width ?? sized.width ?? tl?.width ?? 1920, height = opts.height ?? sized.height ?? tl?.height ?? 1080;
    const duration = opts.duration ?? tl?.duration ?? 24;
    if (opts['preview-frames']) {
      const { parseTimes } = await import('../src/timeline.mjs');
      const files = await previewFrames({ scene, times: parseTimes(opts['preview-frames']), outPattern: opts['preview-out'] ?? join(tmpdir(), 'openreel-preview-%d.png'), fps, width, height, repoRoot: ROOT });
      files.forEach((f) => console.log(`✓ ${f}`));
      return;
    }
    const out = opts.out ?? 'out/video.mp4';
    let audio;
    if (!opts['no-audio'] && tl?.audio) {
      const { renderAudio } = await import('../src/audio.mjs');
      audio = join(tmpdir(), `openreel-audio-${process.pid}.wav`); // PCM intermediate: AAC is encoded once, at mux
      await renderAudio({ timeline: { ...tl, duration }, out: audio });
      console.error(`openreel: soundtrack ready (${tl.audio.impacts?.length ?? 0} impacts)`);
    }
    let last = 0;
    try {
      const r = await render({
        scene, out, fps, width, height, duration, audio, crf: opts.crf ?? tl?.encode?.crf, preset: opts.preset ?? tl?.encode?.preset, maxrate: opts.maxrate ?? tl?.encode?.maxrate, repoRoot: ROOT,
        onProgress: (i, total, ms) => {
          if (i === total || Date.now() - last > 1000) {
            last = Date.now();
            process.stderr.write(`\ropenreel: frame ${i}/${total} · ${(i / (ms / 1000)).toFixed(1)} fps   `);
          }
        },
      });
      const s = await stat(out);
      process.stderr.write('\n');
      console.log(`✓ ${r.out} · ${r.frames} frames · ${(s.size / 1048576).toFixed(2)} MB · ${(r.ms / 1000).toFixed(1)}s`);
    } finally {
      if (audio) await rm(audio, { force: true });
    }
    return;
  }

  throw new Error(`unknown command: ${command}\n\n${HELP}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(`openreel: ${e.message}`); process.exit(1); });
}
