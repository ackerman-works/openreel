// Deterministic virtual-clock renderer: headless Chrome over raw CDP → PNG → ffmpeg stdin.
// No temp frames touch disk. Zero dependencies (Node 22 global WebSocket).
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, stat, mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join, extname, resolve, dirname, basename, normalize, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { frameCount, frameTime } from './timeline.mjs';

import { findBrowser } from './browser.mjs';

/** Local Chrome-family binary (never downloaded). Override with OPENREEL_CHROME. */
export const CHROME = findBrowser();
export const FFMPEG = process.env.OPENREEL_FFMPEG ?? '/opt/homebrew/bin/ffmpeg';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};

/** Static server over `root`; also exposes repo-level /assets/fonts for scenes. */
export function serveDir(root, extraMounts = {}) {
  const server = createServer(async (req, res) => {
    try {
      const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      let base = root, rel = url;
      for (const [prefix, dir] of Object.entries(extraMounts)) {
        if (url.startsWith(prefix)) { base = dir; rel = url.slice(prefix.length); break; }
      }
      const baseAbs = resolve(base);
      const file = resolve(join(baseAbs, rel === '/' || rel === '' ? 'index.html' : rel));
      if (file !== baseAbs && !file.startsWith(baseAbs + sep)) throw new Error('forbidden');
      const s = await stat(file);
      const body = await readFile(s.isDirectory() ? join(file, 'index.html') : file);
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(body);
    } catch {
      res.writeHead(404); res.end('not found');
    }
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, port: server.address().port })));
}

/** Minimal CDP client over a page-target WebSocket. */
export class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { ok, fail } = this.pending.get(msg.id); this.pending.delete(msg.id);
        msg.error ? fail(new Error(`${msg.error.message} ${msg.error.data ?? ''}`)) : ok(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params);
      }
    });
  }
  static connect(url) {
    return new Promise((ok, fail) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => ok(new CDP(ws)), { once: true });
      ws.addEventListener('error', (e) => fail(new Error(`CDP connect failed: ${e.message ?? e.type}`)), { once: true });
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((ok, fail) => {
      this.pending.set(id, { ok, fail });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  once(method) {
    return new Promise((ok) => {
      const fn = (p) => { this.listeners.set(method, (this.listeners.get(method) ?? []).filter((f) => f !== fn)); ok(p); };
      this.listeners.set(method, [...(this.listeners.get(method) ?? []), fn]);
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

export async function launchChrome({ width, height }) {
  const userDir = await mkdtemp(join(tmpdir(), 'openreel-chrome-'));
  const args = [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${userDir}`,
    `--window-size=${width},${height}`, '--hide-scrollbars', '--force-device-scale-factor=1',
    '--disable-gpu-vsync', '--mute-audio', '--no-first-run', '--no-default-browser-check',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', '--disable-extensions', '--font-render-hinting=none', '--disk-cache-size=1', '--media-cache-size=1',
    'about:blank',
  ];
  if (!CHROME) throw new Error('no local Chrome, Ardia, Brave or Chromium found; set OPENREEL_CHROME');
  const proc = spawn(CHROME, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((ok, fail) => {
    let buf = '';
    const timer = setTimeout(() => fail(new Error('Chrome did not expose a DevTools endpoint')), 20000);
    proc.stderr.on('data', (d) => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(timer); ok(m[1]); }
    });
    proc.on('exit', (c) => fail(new Error(`Chrome exited (${c})`)));
  });
  const port = new URL(wsUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  const cdp = await CDP.connect(page.webSocketDebuggerUrl);
  const kill = async () => { cdp.close(); proc.kill('SIGKILL'); await rm(userDir, { recursive: true, force: true }).catch(() => {}); };
  return { cdp, kill };
}

/** Load a scene and expose a `seek(t, frame)` that settles one frame. */
export async function openScene({ scene, width, height, fps, repoRoot }) {
  const sceneFile = resolve(scene);
  const root = dirname(sceneFile);
  // /__openreel/ → shared fonts; /__openreel_src/ → shared browser-safe modules (src/beats.mjs)
  const mounts = repoRoot ? { '/__openreel/': join(repoRoot, 'assets'), '/__openreel_src/': join(repoRoot, 'src') } : {};
  const { server, port } = await serveDir(root, mounts);
  const { cdp, kill } = await launchChrome({ width, height }).catch((e) => { server.close(); throw e; });
  try {
    return await prepareScene({ cdp, kill, server, port, sceneFile, width, height, fps });
  } catch (e) {
    await kill(); server.close(); // never leave a headless Chrome behind when a scene fails to load
    throw e;
  }
}

async function prepareScene({ cdp, kill, server, port, sceneFile, width, height, fps }) {
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 1 } });
  const loaded = cdp.once('Page.loadEventFired');
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/${basename(sceneFile)}` });
  await loaded;
  await evaluate(cdp, `(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })));
    if (typeof window.__OPENREEL_READY__ === 'function') await window.__OPENREEL_READY__();
    if (typeof window.__OPENREEL_RENDER__ !== 'function') throw new Error('scene must define window.__OPENREEL_RENDER__(t, frame, fps)');
    return true;
  })()`);
  const seek = (t, frame) =>
    evaluate(cdp, `(async () => {
      await window.__OPENREEL_RENDER__(${t}, ${frame}, ${fps});
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return true;
    })()`);
  const shot = async () => Buffer.from((await cdp.send('Page.captureScreenshot', {
    format: 'png', captureBeyondViewport: false, optimizeForSpeed: true,
  })).data, 'base64');
  const close = async () => { await kill(); server.close(); };
  return { seek, shot, close, eval: (expr) => evaluate(cdp, expr) };
}

async function evaluate(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    throw new Error(`scene error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  }
  return r.result?.value;
}

/** ffmpeg argv for the PNG pipe → H.264 encode (optionally muxing an audio file). */
export function ffmpegArgs({ fps, out, audio, crf = 18, preset = 'medium', duration, maxrate }) {
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'image2pipe', '-vcodec', 'png', '-r', String(fps), '-i', 'pipe:0'];
  if (audio) args.push('-i', audio);
  args.push('-map', '0:v:0');
  if (audio) args.push('-map', '1:a:0', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000');
  args.push('-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p',
    '-r', String(fps), '-movflags', '+faststart');
  // capped CRF: quality-targeted, but never above maxrate (keeps files shareable)
  if (maxrate) args.push('-maxrate', maxrate, '-bufsize', `${parseFloat(maxrate) * 2}${String(maxrate).replace(/[\d.]/g, '')}`);
  if (duration) args.push('-t', String(duration));
  args.push(out);
  return args;
}

/** Render a scene to MP4. Frames stream straight from Chrome into ffmpeg's stdin. */
export async function render({
  scene, out, fps = 60, width = 1920, height = 1080, duration = 24, audio, crf, preset, maxrate,
  repoRoot, onProgress = () => {},
}) {
  await mkdir(dirname(resolve(out)), { recursive: true });
  const total = frameCount(duration, fps);
  const page = await openScene({ scene, width, height, fps, repoRoot });
  const ff = spawn(FFMPEG, ffmpegArgs({ fps, out, audio, crf, preset, duration, maxrate }), { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((ok, fail) => ff.on('close', (c) => (c === 0 ? ok() : fail(new Error(`ffmpeg exited ${c}`)))));
  const write = (buf) => new Promise((ok, fail) => ff.stdin.write(buf, (e) => (e ? fail(e) : ok())));
  const t0 = Date.now();
  try {
    for (let i = 0; i < total; i++) {
      await page.seek(frameTime(i, fps), i);
      await write(await page.shot());
      onProgress(i + 1, total, Date.now() - t0);
    }
  } finally {
    ff.stdin.end();
    await page.close();
  }
  await done;
  return { out, frames: total, ms: Date.now() - t0 };
}

/** Dump PNG stills at exact timestamps for visual QA. */
export async function previewFrames({ scene, times, outPattern, fps = 60, width = 1920, height = 1080, repoRoot }) {
  const page = await openScene({ scene, width, height, fps, repoRoot });
  const files = [];
  try {
    for (const [k, t] of times.entries()) {
      const frame = Math.round(t * fps);
      await page.seek(frame / fps, frame);
      const file = outPattern.replace('%d', String(k + 1)).replace('%t', String(t));
      await mkdir(dirname(resolve(file)), { recursive: true });
      await writeFile(file, await page.shot());
      files.push(file);
    }
  } finally {
    await page.close();
  }
  return files;
}

