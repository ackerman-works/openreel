// Warm headless browser daemon. One local Chrome-family process stays alive in the
// background; captures attach to it over CDP through short-lived isolated targets,
// so a live screenshot costs a navigation instead of a cold browser boot.
// State lives in ~/.openreel/daemon.json (mode 0600). Zero dependencies.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { findBrowser } from './browser.mjs';
import { CDP } from './renderer.mjs';

export const STATE_VERSION = 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Directory holding daemon.json and the warm profile. Override with OPENREEL_HOME. */
export function stateDir(env = process.env) {
  return env.OPENREEL_HOME ?? join(homedir(), '.openreel');
}
export const statePath = (env = process.env) => join(stateDir(env), 'daemon.json');

/** Chrome argv for a headless warm instance. Pure, so tests can pin it. */
export function daemonArgs({ userDataDir, port = 0 }) {
  return [
    '--headless=new', `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${userDataDir}`,
    '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-sync', '--disable-component-update', '--disable-default-apps',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--disk-cache-size=33554432', '--font-render-hinting=none', 'about:blank',
  ];
}

/** Parse Chrome's DevToolsActivePort file: "<port>\n/devtools/browser/<id>". */
export function parseActivePort(text) {
  const [port, path] = String(text).trim().split('\n').map((s) => s.trim());
  const n = Number(port);
  if (!Number.isInteger(n) || n <= 0 || !path?.startsWith('/devtools/browser/')) throw new Error('bad DevToolsActivePort');
  return { port: n, wsEndpoint: `ws://127.0.0.1:${n}${path}` };
}

export function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

export async function readState(env = process.env) {
  try {
    const s = JSON.parse(await readFile(statePath(env), 'utf8'));
    return s && s.version === STATE_VERSION ? s : null;
  } catch { return null; }
}

/** Write daemon.json with owner-only permissions (0600), creating ~/.openreel as 0700. */
export async function writeState(state, env = process.env) {
  const dir = stateDir(env);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = statePath(env);
  await writeFile(file, JSON.stringify({ version: STATE_VERSION, ...state }, null, 2) + '\n', { mode: 0o600 });
  await chmod(file, 0o600);
  return file;
}

export async function clearState(env = process.env) {
  await rm(statePath(env), { force: true });
}

async function versionInfo(port, timeout = 1500) {
  const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeout) });
  return r.json();
}

/** Live status: running only if the pid is alive AND its CDP endpoint answers. Stale state is cleared. */
export async function daemonStatus(env = process.env) {
  const s = await readState(env);
  if (!s) return { running: false };
  if (isAlive(s.pid)) {
    try {
      const v = await versionInfo(s.port);
      return { running: true, ...s, product: v.Browser, wsEndpoint: v.webSocketDebuggerUrl ?? s.wsEndpoint, uptimeMs: Date.now() - Date.parse(s.startedAt) };
    } catch {}
  }
  await clearState(env);
  return { running: false, stale: true, pid: s.pid };
}

/** Start (or reuse) the warm daemon. Returns its status plus `started: true` when this call booted it. */
export async function startDaemon({ env = process.env, browser = findBrowser({ env }), timeout = 15000 } = {}) {
  const cur = await daemonStatus(env);
  if (cur.running) return { ...cur, started: false };
  if (!browser) throw new Error('no local Chrome, Ardia, Brave or Chromium found; set OPENREEL_CHROME (OpenReel never downloads browsers)');
  await mkdir(stateDir(env), { recursive: true, mode: 0o700 });
  const userDataDir = join(stateDir(env), 'chrome-profile');
  await rm(userDataDir, { recursive: true, force: true });
  await mkdir(userDataDir, { recursive: true });
  const t0 = Date.now();
  const child = spawn(browser, daemonArgs({ userDataDir }), { detached: true, stdio: 'ignore' });
  child.unref();
  const portFile = join(userDataDir, 'DevToolsActivePort');
  let ep;
  while (Date.now() - t0 < timeout) {
    if (existsSync(portFile)) { try { ep = parseActivePort(await readFile(portFile, 'utf8')); break; } catch {} }
    if (child.exitCode !== null) throw new Error(`browser exited during start (${child.exitCode})`);
    await sleep(40);
  }
  if (!ep) { try { process.kill(child.pid, 'SIGKILL'); } catch {} throw new Error('daemon did not expose a DevTools endpoint'); }
  await writeState({ pid: child.pid, port: ep.port, wsEndpoint: ep.wsEndpoint, browser, userDataDir, startedAt: new Date().toISOString() }, env);
  const st = await daemonStatus(env);
  return { ...st, started: true, bootMs: Date.now() - t0 };
}

/** Stop the daemon: graceful Browser.close, SIGKILL fallback, then remove profile + state. */
export async function stopDaemon({ env = process.env } = {}) {
  const s = await readState(env);
  if (!s) return { stopped: false, reason: 'not running' };
  if (isAlive(s.pid)) {
    try {
      const cdp = await CDP.connect(s.wsEndpoint);
      await Promise.race([cdp.send('Browser.close'), sleep(1500)]).catch(() => {});
      cdp.close();
    } catch {}
    for (let i = 0; i < 40 && isAlive(s.pid); i++) await sleep(50);
    if (isAlive(s.pid)) { try { process.kill(s.pid, 'SIGKILL'); } catch {} await sleep(100); }
  }
  if (s.userDataDir && resolve(s.userDataDir).startsWith(resolve(stateDir(env)))) await rm(s.userDataDir, { recursive: true, force: true });
  await clearState(env);
  return { stopped: true, pid: s.pid };
}

/**
 * A browser session: the warm daemon when it is up, otherwise an ephemeral
 * headless instance that is killed (and its profile deleted) on close().
 */
export async function openBrowser({ env = process.env } = {}) {
  const st = await daemonStatus(env);
  if (st.running) return { port: st.port, wsEndpoint: st.wsEndpoint, mode: 'daemon', close: async () => {} };
  const browser = findBrowser({ env });
  if (!browser) throw new Error('no local Chrome, Ardia, Brave or Chromium found; set OPENREEL_CHROME');
  const userDataDir = await mkdtemp(join(tmpdir(), 'openreel-ephemeral-'));
  const proc = spawn(browser, daemonArgs({ userDataDir }), { stdio: 'ignore' });
  const portFile = join(userDataDir, 'DevToolsActivePort');
  let ep;
  for (const t0 = Date.now(); Date.now() - t0 < 15000;) {
    if (existsSync(portFile)) { try { ep = parseActivePort(await readFile(portFile, 'utf8')); break; } catch {} }
    await sleep(40);
  }
  const close = async () => {
    try { proc.kill('SIGKILL'); } catch {}
    await sleep(100);
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  };
  if (!ep) { await close(); throw new Error('ephemeral browser did not expose a DevTools endpoint'); }
  return { ...ep, mode: 'ephemeral', close };
}

async function evaluate(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`page error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result?.value;
}

/** Open an isolated target (own browser context: no shared cookies or storage), run fn, always close it. */
export async function withTab(session, viewport, fn) {
  const browser = await CDP.connect(session.wsEndpoint);
  const { browserContextId } = await browser.send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const page = await CDP.connect(`ws://127.0.0.1:${session.port}/devtools/page/${targetId}`);
  try {
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    const { width, height, scale = 1, mobile = false } = viewport;
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile });
    if (mobile) {
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await page.send('Emulation.setUserAgentOverride', {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      });
    }
    // Final-state layouts: sites that honor reduced motion render without mid-animation frames.
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    return await fn({ cdp: page, eval: (expr) => evaluate(page, expr) });
  } finally {
    page.close();
    await browser.send('Target.closeTarget', { targetId }).catch(() => {});
    await browser.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    browser.close();
  }
}

/** Navigate and settle: load event, fonts, images in view, plus one lazy-load scroll sweep. */
export async function gotoAndSettle(tab, url, { timeout = 20000, sweep = true } = {}) {
  const loaded = new Promise((ok) => {
    const t = setTimeout(ok, timeout);
    tab.cdp.once('Page.loadEventFired').then(() => { clearTimeout(t); ok(); });
  });
  const nav = await tab.cdp.send('Page.navigate', { url });
  if (nav.errorText) throw new Error(`navigation failed: ${nav.errorText}`);
  await loaded;
  await tab.eval(`(async () => {
    await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 2000))]);
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    ${sweep ? `const H = () => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    for (let y = 0, k = 0; y < H() && k < 14; y += innerHeight * 0.9, k++) { scrollTo(0, y); await wait(32); }
    scrollTo(0, 0);` : ''}
    await Promise.race([Promise.all([...document.images].filter(i => !i.complete).map(i => new Promise(r => { i.onload = i.onerror = r; }))), wait(1500)]);
    await wait(100);
    return true;
  })()`);
}

/** Scroll to a fraction of the scrollable height and wait for the frame to settle. Returns scrollY. */
export async function scrollToFraction(tab, fraction) {
  return tab.eval(`(async () => {
    const max = Math.max(0, Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0) - innerHeight);
    scrollTo(0, Math.round(${Number(fraction)} * max));
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise(r => setTimeout(r, 220));
    return Math.round(scrollY);
  })()`);
}

/** In-page script: candidate accent colors weighted by how "brand-like" their element is. */
export const ACCENT_PROBE = `(() => {
  const out = [];
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && meta.content) out.push({ c: meta.content, w: 3 });
  const els = document.querySelectorAll('a, button, [role="button"], [class*="btn"], [class*="button"], [class*="cta"], h1 *, h2 *, svg [fill]');
  let n = 0;
  for (const el of els) {
    if (n++ > 600) break;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const s = getComputedStyle(el);
    const area = Math.min(40000, r.width * r.height);
    const isBtn = /^(BUTTON|A)$/.test(el.tagName) || el.getAttribute('role') === 'button';
    out.push({ c: s.backgroundColor, w: (isBtn ? 4 : 1) * Math.sqrt(area) / 40 });
    out.push({ c: s.color, w: isBtn ? 1.2 : 0.6 });
    if (el.getAttribute && el.getAttribute('fill')) out.push({ c: el.getAttribute('fill'), w: 0.8 });
  }
  return out;
})()`;

/** Parse #rgb, #rrggbb, rgb(), rgba() into { r, g, b, a } or null. */
export function parseColor(str) {
  const s = String(str ?? '').trim().toLowerCase();
  let m = s.match(/^#([0-9a-f]{3})$/);
  if (m) return { r: parseInt(m[1][0] + m[1][0], 16), g: parseInt(m[1][1] + m[1][1], 16), b: parseInt(m[1][2] + m[1][2], 16), a: 1 };
  m = s.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/);
  if (m) return { r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16), a: m[2] ? parseInt(m[2], 16) / 255 : 1 };
  m = s.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/);
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : Number(m[4]);
    return { r: Math.round(+m[1]), g: Math.round(+m[2]), b: Math.round(+m[3]), a };
  }
  return null;
}

export const toHex = ({ r, g, b }) => '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('').toUpperCase();

export function hsl({ r, g, b }) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B), min = Math.min(R, G, B), l = (max + min) / 2, d = max - min;
  if (!d) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}

/** Choose the dominant saturated brand color from weighted candidates. Deterministic. */
export function pickAccent(candidates, fallback = '#10B981') {
  const buckets = new Map();
  for (const { c, w = 1 } of candidates ?? []) {
    const col = parseColor(c);
    if (!col || col.a < 0.6) continue;
    const { h, s, l } = hsl(col);
    if (s < 0.35 || l < 0.18 || l > 0.86) continue;
    const key = Math.round(h / 15) % 24;
    const b = buckets.get(key) ?? { score: 0, best: null, bestW: -1 };
    b.score += w * s;
    if (w * s > b.bestW) { b.bestW = w * s; b.best = col; }
    buckets.set(key, b);
  }
  let top = null;
  for (const [k, b] of [...buckets.entries()].sort((x, y) => x[0] - y[0])) if (!top || b.score > top.score) top = b;
  return top ? toHex(top.best) : fallback;
}

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** Manifest for one capture: everything needed to reproduce or audit the plate. */
export function buildManifest({ url, viewport, scrollY, scrollFraction, title, accentColor, png, file, ms, loadMs, mode, timestamp = new Date().toISOString() }) {
  return {
    url, viewport: { width: viewport.width, height: viewport.height, deviceScaleFactor: viewport.scale ?? 1, mobile: !!viewport.mobile },
    scrollY, scrollFraction, timestamp, title, accentColor, sha256: sha256(png), bytes: png.length, file, captureMs: ms, loadMs, browserMode: mode,
  };
}

/**
 * Capture several scroll positions of one URL at one viewport inside a single
 * isolated tab. shots: [{ name, scroll, out }]. Writes PNG + .json manifest per shot.
 * `probe` (optional JS expression) is evaluated after load; its value is returned.
 */
export async function captureViewport(session, url, viewport, shots, { probe } = {}) {
  return withTab(session, viewport, async (tab) => {
    const t0 = Date.now();
    await gotoAndSettle(tab, url, { sweep: shots.some((s) => (s.scroll ?? 0) > 0) || !!probe });
    const loadMs = Date.now() - t0;
    const title = await tab.eval('document.title');
    const accentColor = pickAccent(await tab.eval(ACCENT_PROBE));
    const probed = probe ? await tab.eval(probe) : undefined;
    const results = [];
    for (const s of shots) {
      const t1 = Date.now();
      const scrollY = await scrollToFraction(tab, s.scroll ?? 0);
      const { data } = await tab.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const png = Buffer.from(data, 'base64');
      await mkdir(dirname(resolve(s.out)), { recursive: true });
      await writeFile(s.out, png);
      const manifest = buildManifest({ url, viewport, scrollY, scrollFraction: s.scroll ?? 0, title, accentColor, png, file: s.out, ms: Date.now() - t1, loadMs, mode: session.mode });
      await writeFile(s.out.replace(/\.png$/i, '') + '.json', JSON.stringify(manifest, null, 2) + '\n');
      results.push({ name: s.name, ...manifest });
    }
    return { title, accentColor, probed, shots: results, ms: Date.now() - t0 };
  });
}

/** One-off snapshot (CLI: openreel daemon snapshot). Uses the daemon when warm, else ephemeral CDP. */
export async function snapshot(url, { out, width = 1440, height = 900, scroll = 0, scale = 1, mobile = false, env = process.env } = {}) {
  if (!/^https?:\/\//i.test(url)) throw new Error('snapshot: url must start with http:// or https://');
  if (!out) throw new Error('snapshot: --out <png> is required');
  const t0 = Date.now();
  const session = await openBrowser({ env });
  try {
    const r = await captureViewport(session, url, { width, height, scale, mobile }, [{ name: 'snapshot', scroll, out }]);
    return { ...r.shots[0], totalMs: Date.now() - t0, mode: session.mode };
  } finally {
    await session.close();
  }
}
