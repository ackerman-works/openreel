import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { browserCandidates, findBrowser } from '../src/browser.mjs';
import {
  daemonArgs, parseActivePort, writeState, readState, clearState, statePath, daemonStatus, startDaemon, stopDaemon, isAlive,
  parseColor, pickAccent, buildManifest, sha256, snapshot, STATE_VERSION,
} from '../src/daemon.mjs';
import {
  cleanText, clampWords, clampSub, wordCount, brandFrom, extractProofs, extractFeatures, extractCta, headingAt, extractFacts,
  beatGrid, localDirector, validateStoryboard, buildFireworksPayload, parseFireworksResponse, fireworksDirector, direct,
  FIREWORKS_URL, FIREWORKS_DEFAULT_MODEL, FIREWORKS_TIMEOUT_MS, SHOTS, STORYBOARD_SCHEMA, DIRECTOR_SYSTEM,
} from '../src/director.mjs';
import {
  parseFormats, normalizeAccent, normalizeUrl, audioFromStoryboard, topLevelAtoms, isFaststart, verifyProbe, keyframeTimes, FORMATS, PLATES, VIEWPORTS,
} from '../src/from-url.mjs';
import { planAudio } from '../src/audio.mjs';
import { parseCli, HELP, DAEMON_ACTIONS } from '../bin/openreel.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EM = '\u2014';

// A trimmed, real-shaped DOM probe result (structure matches DOM_PROBE output).
const DOM = {
  url: 'https://cleanship.ackerman.works/',
  title: 'CleanShip: preflight security scan for web apps',
  description: 'Passive pre-launch scan for web apps: leaked API keys in your JS bundles, missing security headers, and launch meta. Free, no signup.',
  siteName: '',
  h1: [{ text: 'Clear your app for launch.', y: 150, sub: '' }],
  h2: [{ text: 'Five subsystems. Read-only.', y: 1650, sub: 'The requests a browser makes when someone visits, plus a few well-known paths.' },
    { text: '24/7 Drift Monitor & CI Gate.', y: 3600, sub: 'Launch day is one scan. Pro keeps watching.' }],
  h3: [{ text: 'TLS & Redirects', y: 2000 }, { text: 'JS Bundle Secret Hunter', y: 2000 }, { text: 'HTTP Security Armor', y: 2000 }, { text: 'FREE', y: 5000 }],
  listItems: ['No HTTPS or no http to https redirect'],
  ctas: [
    { text: 'Pricing', area: 900, bg: 'rgba(0, 0, 0, 0)', y: 20, tag: 'A' },
    { text: 'Run preflight ⌘↵', area: 7279, bg: 'rgb(16, 185, 129)', y: 410, tag: 'BUTTON' },
    { text: 'Start Pro · $19/mo', area: 26092, bg: 'rgb(16, 185, 129)', y: 5200, tag: 'A' },
  ],
  lines: ['54 SHOW HN AVG ·', '80.4', 'Checks', '40+', 'Writes to your app', '0', '[01] TLS & Redirects', 'SYSTEMS 0/5',
    '100/A+', '66/D → 98/A+', '54 Show HN launches', '50% shipped C or D', 'Know where you stand in 10 seconds.',
    '© 2026 your-app · Privacy · Terms', 'Start Pro · $19/mo', '24/7 Drift Monitor & CI Gate.'],
  scrollHeight: 5400, viewport: { width: 1440, height: 900 },
};
const FACTS = extractFacts(DOM, { accent: '#10B981', plates: { mid: { scrollY: 1577 }, proof: { scrollY: 3155 } } });

// ── browser detection ────────────────────────────────────
test('browser: detects local Chrome family, never a download path', () => {
  const mac = browserCandidates('darwin', '/Users/x');
  assert.ok(mac[0].endsWith('Google Chrome'));
  assert.ok(mac.some((p) => p.includes('Ardia.app')) && mac.some((p) => p.includes('Brave Browser')));
  assert.ok(!mac.some((p) => /playwright|puppeteer|ms-playwright|\.cache/i.test(p)));
  assert.equal(findBrowser({ env: { OPENREEL_CHROME: '/opt/x/chrome' } }), '/opt/x/chrome');
  assert.equal(findBrowser({ env: {}, exists: (p) => p.includes('Ardia'), candidates: mac }), '/Applications/Ardia.app/Contents/MacOS/Ardia');
  assert.equal(findBrowser({ env: {}, exists: () => false, candidates: mac }), null);
});

// ── daemon state + manifest ──────────────────────────────
test('daemon: argv is headless, loopback-only, own profile', () => {
  const a = daemonArgs({ userDataDir: '/tmp/p' });
  assert.ok(a.includes('--headless=new') && a.includes('--remote-debugging-port=0') && a.includes('--remote-debugging-address=127.0.0.1'));
  assert.ok(a.includes('--user-data-dir=/tmp/p') && a.includes('--hide-scrollbars'));
  assert.deepEqual(parseActivePort('54021\n/devtools/browser/abc\n'), { port: 54021, wsEndpoint: 'ws://127.0.0.1:54021/devtools/browser/abc' });
  assert.throws(() => parseActivePort('nope'));
  assert.throws(() => parseActivePort('123\n/json'));
});

test('daemon: state file is written 0600 and stale pids are cleared', async () => {
  const home = await mkdtemp(join(tmpdir(), 'openreel-test-'));
  const env = { OPENREEL_HOME: home };
  try {
    assert.equal(await readState(env), null);
    const f = await writeState({ pid: 999999, port: 1, wsEndpoint: 'ws://127.0.0.1:1/devtools/browser/x', startedAt: new Date().toISOString() }, env);
    assert.equal(f, statePath(env));
    assert.equal((await stat(f)).mode & 0o777, 0o600);
    assert.equal((await stat(home)).mode & 0o077, 0, 'state dir must not be group/world readable');
    assert.equal((await readState(env)).version, STATE_VERSION);
    assert.equal(isAlive(999999), false);
    const s = await daemonStatus(env);
    assert.equal(s.running, false); assert.equal(s.stale, true);
    assert.equal(await readState(env), null);
    await clearState(env);
    assert.deepEqual(await stopDaemon({ env }), { stopped: false, reason: 'not running' });
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('daemon: manifest carries url, viewport, scrollY, timestamp, title, accent, sha256', () => {
  const png = Buffer.from('fake-png-bytes');
  const m = buildManifest({ url: 'https://a.dev', viewport: { width: 1440, height: 900, scale: 2 }, scrollY: 1577, scrollFraction: 0.35, title: 'A', accentColor: '#10B981', png, file: 'x.png', ms: 300, loadMs: 900, mode: 'daemon', timestamp: '2026-01-01T00:00:00.000Z' });
  for (const k of ['url', 'viewport', 'scrollY', 'timestamp', 'title', 'accentColor', 'sha256']) assert.ok(k in m, k);
  assert.deepEqual(m.viewport, { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  assert.equal(m.sha256, sha256(png));
  assert.equal(m.sha256.length, 64);
});

test('daemon: accent color picker prefers saturated brand fills over grays', () => {
  assert.deepEqual(parseColor('#0f8'), { r: 0, g: 255, b: 136, a: 1 });
  assert.deepEqual(parseColor('rgba(16, 185, 129, 0.5)'), { r: 16, g: 185, b: 129, a: 0.5 });
  assert.equal(parseColor('oklab(0.1 0 0)'), null);
  const accent = pickAccent([
    { c: 'rgb(24, 24, 27)', w: 50 }, { c: 'rgb(244, 244, 245)', w: 40 }, { c: 'rgba(0,0,0,0)', w: 99 },
    { c: 'rgb(16, 185, 129)', w: 6 }, { c: 'rgb(16, 185, 129)', w: 4 }, { c: 'rgb(239, 68, 68)', w: 2 },
  ]);
  assert.equal(accent, '#10B981');
  assert.equal(pickAccent([{ c: '#222' }]), '#10B981');
  assert.equal(pickAccent([{ c: '#6d28d9', w: 1 }], '#000000'), '#6D28D9');
});

// ── URL extraction ───────────────────────────────────────
test('extract: brand, headline, subheadline, CTA', () => {
  assert.equal(FACTS.brand, 'CleanShip');
  assert.equal(FACTS.headline, 'Clear your app for launch.');
  assert.match(FACTS.subheadline, /^Passive pre-launch scan/);
  assert.equal(FACTS.cta, 'Run preflight');
  assert.equal(FACTS.host, 'cleanship.ackerman.works');
  assert.equal(brandFrom({ siteName: 'Acme', title: 'x', url: 'https://b.io' }), 'Acme');
  assert.equal(brandFrom({ title: 'A very long marketing title that is not a brand at all', url: 'https://www.linear.app' }), 'Linear');
});

test('extract: proof metrics join stat tiles and skip UI noise, headings and buttons', () => {
  const p = FACTS.proofs;
  assert.ok(p.includes('66/D → 98/A+'));
  assert.ok(p.includes('50% shipped C or D'));
  assert.ok(p.includes('40+ checks'));
  assert.ok(!p.some((x) => /^\[|SYSTEMS|©|Start Pro|Drift Monitor|SHOW HN AVG/.test(x)), p.join(' | '));
  assert.ok(p.length <= 4);
  assert.deepEqual(extractProofs(['Plans', '$29']), []);
});

test('extract: features, CTA ranking and shot-matched section headings', () => {
  assert.deepEqual(extractFeatures(DOM).slice(0, 3), ['TLS & Redirects', 'JS Bundle Secret Hunter', 'HTTP Security Armor']);
  assert.equal(extractCta([]), 'Try it now');
  assert.equal(extractCta([{ text: 'Get started', area: 5000, bg: 'rgb(99, 102, 241)', y: 300, tag: 'A' }, { text: 'Docs', area: 9000, bg: 'rgb(0,0,0)', y: 10, tag: 'A' }]), 'Get started');
  assert.equal(headingAt(DOM, 1577).text, 'Five subsystems. Read-only.');
  assert.equal(headingAt(DOM, 3155).text, '24/7 Drift Monitor & CI Gate.');
  assert.equal(FACTS.sections.mid.headline, 'Five subsystems. Read-only.');
});

test('copy hygiene: dashes stripped, headlines clamped to 7 words', () => {
  assert.equal(cleanText(`Ship faster ${EM} sleep better`), 'Ship faster: sleep better');
  assert.equal(cleanText('Exposed .env / maps'), 'Exposed .env / maps');
  assert.equal(cleanText('a \u2013 b'), 'a to b');
  assert.equal(clampWords('one two three four five six seven eight nine'), 'one two three four five six seven');
  assert.equal(clampWords('scan your app for leaks and the'), 'scan your app for leaks and the');
  assert.equal(clampWords('one two three four five six and seven', 7), 'one two three four five six');
  assert.equal(clampSub('leaked keys in bundles, header gaps, source maps, launch meta and more words here today', 10), 'Leaked keys in bundles, header gaps, source maps');
  assert.equal(wordCount('  a  b c '), 3);
});

// ── deterministic director ───────────────────────────────
test('director: 6 beats, 22 s at 120 BPM, frame-exact cuts, shots match plates', () => {
  const sb = localDirector(FACTS, { bpm: 120 });
  assert.ok(validateStoryboard(sb));
  assert.equal(sb.source, 'local');
  assert.equal(sb.duration, 22);
  assert.deepEqual(sb.beats.map((b) => b.shot), SHOTS);
  assert.deepEqual(sb.beats.map((b) => b.start), [0, 2, 6, 10, 14, 18]);
  assert.deepEqual(sb.beats.map((b) => b.startFrame), [0, 120, 360, 600, 840, 1080]);
  for (const b of sb.beats) {
    assert.ok(wordCount(b.headline) <= 7, b.headline);
    assert.equal((b.start / 0.5) % 1, 0, 'cut off the beat grid');
  }
  assert.equal(sb.beats[2].headline, 'Five subsystems. Read-only.');
  assert.equal(sb.beats[5].headline, 'Run preflight');
  assert.ok(!JSON.stringify(sb).includes(EM));
  assert.deepEqual(localDirector(FACTS), localDirector(FACTS), 'not deterministic');
  const g = beatGrid(140);
  assert.ok(g.at(-1).end >= 18 && g.at(-1).end <= 24);
});

test('director: validator rejects bad storyboards', () => {
  const sb = localDirector(FACTS);
  assert.throws(() => validateStoryboard({ ...sb, beats: sb.beats.slice(1) }), /6 beats/);
  assert.throws(() => validateStoryboard({ ...sb, beats: sb.beats.map((b, i) => (i ? b : { ...b, headline: `a ${EM} b` })) }), /em-dash/);
  assert.throws(() => validateStoryboard({ ...sb, beats: sb.beats.map((b, i) => (i ? b : { ...b, headline: 'one two three four five six seven eight' })) }), /7 words/);
  assert.throws(() => validateStoryboard({ ...sb, duration: 40 }), /duration/);
});

// ── Fireworks AI director ────────────────────────────────
test('fireworks: payload is OpenAI-compatible with strict JSON schema', () => {
  const p = buildFireworksPayload(FACTS, { model: FIREWORKS_DEFAULT_MODEL });
  assert.equal(FIREWORKS_URL, 'https://api.fireworks.ai/inference/v1/chat/completions');
  assert.equal(p.model, 'accounts/fireworks/models/llama-v3p3-70b-instruct');
  assert.equal(FIREWORKS_TIMEOUT_MS, 8000);
  assert.equal(p.response_format.type, 'json_schema');
  assert.equal(p.response_format.json_schema.strict, true);
  assert.deepEqual(p.response_format.json_schema.schema, STORYBOARD_SCHEMA);
  assert.deepEqual(STORYBOARD_SCHEMA.properties.beats.items.properties.shot.enum, SHOTS);
  assert.equal(p.messages[0].role, 'system');
  assert.match(DIRECTOR_SYSTEM, /7 words/); assert.match(DIRECTOR_SYSTEM, /em-dashes/);
  assert.ok(!DIRECTOR_SYSTEM.includes(EM));
  const brief = JSON.parse(p.messages[1].content.split('\n').slice(1).join('\n'));
  assert.equal(brief.brand, 'CleanShip');
  assert.deepEqual(brief.proofs, FACTS.proofs);
  assert.equal(buildFireworksPayload(FACTS, { model: 'accounts/x/models/y' }).model, 'accounts/x/models/y');
});

const fakeBeats = SHOTS.map((s, i) => ({ shot: s, camera: 'push', eyebrow: `0${i}`, headline: `Beat ${i} headline ${EM} with way too many extra words`, sub: 'Sub' }));
const okFetch = (beats = fakeBeats) => async (url, init) => {
  okFetch.last = { url, init };
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '```json\n' + JSON.stringify({ beats }) + '\n```' } }] }) };
};

test('fireworks: response parsed, sanitized and snapped to the grid', async () => {
  assert.equal(parseFireworksResponse({ choices: [{ message: { content: JSON.stringify({ beats: fakeBeats }) } }] }).length, 6);
  assert.throws(() => parseFireworksResponse({ choices: [] }), /empty/);
  assert.throws(() => parseFireworksResponse({ choices: [{ message: { content: '{"beats":[]}' } }] }), /6 beats/);
  const sb = await fireworksDirector(FACTS, { apiKey: 'test-key', fetchImpl: okFetch() });
  assert.equal(okFetch.last.url, FIREWORKS_URL);
  assert.equal(okFetch.last.init.headers.authorization, 'Bearer test-key');
  assert.ok(okFetch.last.init.signal instanceof AbortSignal);
  assert.equal(sb.source, 'fireworks');
  assert.ok(validateStoryboard(sb));
  assert.ok(sb.beats.every((b) => wordCount(b.headline) <= 7 && !b.headline.includes(EM)));
});

test('fireworks: no key, HTTP error or timeout falls back to the local director', async () => {
  const none = await direct(FACTS, { env: {} });
  assert.equal(none.storyboard.source, 'local');
  const logs = [];
  const bad = await direct(FACTS, { env: { FIREWORKS_API_KEY: 'k' }, fetchImpl: async () => ({ ok: false, status: 503 }), log: (m) => logs.push(m) });
  assert.equal(bad.storyboard.source, 'local');
  assert.match(logs[0], /HTTP 503/);
  const slow = await direct(FACTS, { env: { FIREWORKS_API_KEY: 'k' }, fetchImpl: async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; }, log: (m) => logs.push(m) });
  assert.equal(slow.storyboard.source, 'local');
  assert.match(logs[1], /timeout/);
  const good = await direct(FACTS, { env: { FIREWORKS_API_KEY: 'k' }, fetchImpl: okFetch() });
  assert.equal(good.storyboard.source, 'fireworks');
});

// ── from-url pipeline pieces ─────────────────────────────
test('from-url: formats, accent, url and plate specs', () => {
  assert.deepEqual(parseFormats('both'), ['16x9', '9x16']);
  assert.deepEqual(parseFormats('9:16'), ['9x16']);
  assert.throws(() => parseFormats('4x3'));
  assert.deepEqual(FORMATS['9x16'], { width: 1080, height: 1920 });
  assert.equal(normalizeAccent('10b981'), '#10B981');
  assert.equal(normalizeAccent(undefined), undefined);
  assert.throws(() => normalizeAccent('green'));
  assert.equal(normalizeUrl('cleanship.ackerman.works'), 'https://cleanship.ackerman.works/');
  assert.throws(() => normalizeUrl(''));
  assert.deepEqual(PLATES.map((p) => [p.name, p.scroll]), [['hero', 0], ['mid', 0.35], ['proof', 0.7], ['mobile', 0]]);
  assert.deepEqual([VIEWPORTS.mobile.width, VIEWPORTS.mobile.height], [390, 844]);
});

test('from-url: soundtrack cues are locked to storyboard cuts', () => {
  const sb = localDirector(FACTS);
  const a = audioFromStoryboard(sb);
  const plan = planAudio(a, sb.duration);
  assert.deepEqual(plan.filter((e) => e.kind === 'impact').map((e) => e.t), sb.beats.map((b) => b.start));
  const impacts = new Set(sb.beats.map((b) => b.start));
  for (const r of plan.filter((e) => e.kind === 'riser')) assert.ok(impacts.has(+(r.t + r.dur).toFixed(6)), 'riser must resolve on a cut');
  assert.ok(plan.filter((e) => e.kind === 'tick').every((e) => (e.t / 0.25) % 1 === 0));
  assert.deepEqual(keyframeTimes(sb), [4.8, 12.8, 20.4]);
});

test('from-url: faststart atom check and ffprobe verification', async () => {
  const atom = (type, size) => { const b = Buffer.alloc(size); b.writeUInt32BE(size, 0); b.write(type, 4, 'latin1'); return b; };
  const good = Buffer.concat([atom('ftyp', 24), atom('moov', 40), atom('mdat', 64)]);
  const bad = Buffer.concat([atom('ftyp', 24), atom('mdat', 64), atom('moov', 40)]);
  const reader = (buf) => async (o, n) => { const b = Buffer.alloc(n); buf.copy(b, 0, o, o + n); return b; };
  const ga = await topLevelAtoms(reader(good), good.length);
  assert.deepEqual(ga.map((a) => a.type), ['ftyp', 'moov', 'mdat']);
  assert.equal(isFaststart(ga), true);
  assert.equal(isFaststart(await topLevelAtoms(reader(bad), bad.length)), false);
  const probe = { video: { codec: 'h264', pixFmt: 'yuv420p', fps: 60, width: 1920, height: 1080 }, audio: { codec: 'aac' }, faststart: true, duration: 22.01 };
  assert.ok(verifyProbe(probe, { width: 1920, height: 1080, fps: 60, duration: 22 }));
  assert.throws(() => verifyProbe({ ...probe, video: { ...probe.video, fps: 30 }, audio: null }, { fps: 60 }), /fps 30 != 60; no audio/);
});

// ── CLI ──────────────────────────────────────────────────
test('CLI: from-url and daemon flag parsing', () => {
  const r = parseCli(['from-url', 'https://a.dev', '--format', 'both', '--out', '/tmp/x', '--bpm', '120', '--accent', '#10B981', '--keep-daemon']);
  assert.equal(r.command, 'from-url'); assert.equal(r.target, 'https://a.dev');
  assert.equal(r.opts.format, 'both'); assert.equal(r.opts.bpm, 120); assert.equal(r.opts.accent, '#10B981'); assert.equal(r.opts['keep-daemon'], true);
  assert.equal(parseCli(['from-url', 'https://a.dev']).opts['keep-daemon'], false);
  assert.throws(() => parseCli(['from-url']), /URL is required/);
  assert.throws(() => parseCli(['from-url', 'a.dev', '--format', '4x3']), /format/);
  assert.throws(() => parseCli(['from-url', 'a.dev', '--bpm', '60']), /bpm/);
  assert.throws(() => parseCli(['from-url', 'a.dev', '--accent', 'teal']), /hex/);
  const s = parseCli(['daemon', 'snapshot', 'https://a.dev', '--out', 'a.png', '--width', '1440', '--height', '900', '--scroll', '0.4', '--mobile']);
  assert.equal(s.target, 'snapshot'); assert.equal(s.url, 'https://a.dev'); assert.equal(s.opts.scroll, 0.4); assert.equal(s.opts.width, 1440); assert.equal(s.opts.mobile, true);
  assert.equal(parseCli(['daemon', 'snapshot', 'https://a.dev', '--out', 'a.png', '--scroll', '0']).opts.scroll, 0);
  assert.throws(() => parseCli(['daemon', 'snapshot', 'https://a.dev', '--out', 'a.png', '--scroll', '2']), /fraction/);
  assert.throws(() => parseCli(['daemon', 'snapshot', 'https://a.dev']), /--out/);
  assert.throws(() => parseCli(['daemon', 'reboot']), /action/);
  assert.deepEqual(DAEMON_ACTIONS, ['start', 'status', 'stop', 'snapshot']);
  for (const a of DAEMON_ACTIONS) assert.equal(parseCli(a === 'snapshot' ? ['daemon', a, 'https://a', '--out', 'x.png'] : ['daemon', a]).target, a);
});

// ── docs: Antigravity first-class, everywhere ────────────
test('docs: Antigravity, Claude Code, Codex and Cursor in README, SKILL.md and CLI help', async () => {
  const readme = await readFile(join(ROOT, 'README.md'), 'utf8');
  const skill = await readFile(join(ROOT, 'SKILL.md'), 'utf8');
  for (const [name, body] of [['README', readme], ['SKILL', skill], ['HELP', HELP]]) {
    for (const agent of ['Antigravity', 'Claude Code', 'Codex', 'Cursor']) assert.ok(body.includes(agent), `${name} missing ${agent}`);
    assert.ok(body.includes('~/.gemini/skills/openreel/SKILL.md'), `${name} missing global Antigravity path`);
    assert.ok(body.includes('.agents/skills/openreel/SKILL.md'), `${name} missing repo Antigravity path`);
  }
  for (const body of [readme, skill]) {
    assert.ok(body.includes('from-url') && body.includes('daemon') && body.includes('FIREWORKS_API_KEY'));
  }
});

// ── brand hygiene ────────────────────────────────────────
async function* walk(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (['.git', 'node_modules', 'out'].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p); else yield p;
  }
}
const TEXT = new Set(['.mjs', '.js', '.json', '.md', '.html', '.css', '.txt', '']);

test('brand hygiene: zero em-dashes, zero personal emails, zero co-author trailers', async () => {
  const hits = [];
  for await (const f of walk(ROOT)) {
    if (!TEXT.has(extname(f)) || (await stat(f)).size > 2_000_000) continue;
    const body = await readFile(f, 'utf8');
    const rel = f.slice(ROOT.length);
    if (body.includes(EM)) hits.push(`${rel}: em-dash`);
    if (/@(gmail|yahoo|hotmail|outlook|icloud)\.com/i.test(body)) hits.push(`${rel}: personal email`);
    if (/co-authored-by/i.test(body) && !rel.startsWith('/tests/')) hits.push(`${rel}: co-author trailer`);
  }
  assert.deepEqual(hits, []);
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.author, /^Levi A <levi@ackerman\.works>/);
  assert.equal(pkg.repository.url, 'git+https://github.com/ackerman-works/openreel.git');
  assert.deepEqual(pkg.dependencies ?? {}, {});
  assert.equal(pkg.devDependencies, undefined);
});

// ── live daemon lifecycle (real local Chrome, no downloads) ──
test('daemon lifecycle: start, reuse, snapshot via isolated tab, stop', { skip: !findBrowser() && 'no local Chrome-family browser', timeout: 60000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'openreel-life-'));
  const env = { ...process.env, OPENREEL_HOME: home };
  const site = join(home, 'site');
  await mkdir(site);
  const html = '<!doctype html><title>Fixture</title><body style="margin:0;background:#111;height:3000px"><button style="background:#7c3aed;color:#fff;width:200px;height:60px">Go</button>';
  const { createServer } = await import('node:http');
  const server = createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html' }); s.end(html); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    const a = await startDaemon({ env });
    assert.equal(a.started, true); assert.equal(a.running, true);
    assert.equal((await stat(statePath(env))).mode & 0o777, 0o600);
    const b = await startDaemon({ env });
    assert.equal(b.started, false); assert.equal(b.pid, a.pid);
    const out = join(home, 'snap.png');
    const r = await snapshot(url, { out, width: 800, height: 600, scroll: 0.5, env });
    assert.equal(r.mode, 'daemon');
    assert.equal(r.title, 'Fixture');
    assert.equal(r.accentColor, '#7C3AED');
    assert.ok(r.scrollY > 0);
    const m = JSON.parse(await readFile(join(home, 'snap.json'), 'utf8'));
    assert.equal(m.sha256, sha256(await readFile(out)));
    assert.deepEqual(m.viewport, { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
    const st = await stopDaemon({ env });
    assert.equal(st.stopped, true);
    assert.equal(isAlive(a.pid), false);
    assert.equal((await daemonStatus(env)).running, false);
  } finally {
    await stopDaemon({ env }).catch(() => {});
    server.close();
    await rm(home, { recursive: true, force: true });
  }
});
