// Live URL analyzer + storyboard director.
// 1. DOM_PROBE runs inside the captured page and returns raw copy + layout facts.
// 2. extractFacts() turns that into brand, headline, proof metrics, features and CTA.
// 3. direct() writes a 6-beat 120 BPM storyboard: Fireworks AI when FIREWORKS_API_KEY
//    is set, otherwise (or on any failure / timeout) a deterministic local director.
// Zero dependencies: Node 22 global fetch + AbortSignal.timeout.

export const FIREWORKS_URL = 'https://api.fireworks.ai/inference/v1/chat/completions';
export const FIREWORKS_DEFAULT_MODEL = 'accounts/fireworks/models/llama-v3p3-70b-instruct';
export const FIREWORKS_TIMEOUT_MS = 8000;

export const SHOTS = ['title', 'hero', 'mid', 'proof', 'mobile', 'cta'];
export const CAMERAS = ['push', 'pan', 'tilt', 'pull', 'hold'];
/** Beat lengths in quarter notes: 44 beats = 22.0 s at 120 BPM. */
export const BEAT_COUNTS = [4, 8, 8, 8, 8, 8];
export const MAX_HEADLINE_WORDS = 7;
export const FPS = 60;

// ── copy hygiene ─────────────────────────────────────────
const EM = '\u2014', EN = '\u2013';

/** Collapse whitespace, strip em/en dashes and zero-width junk. */
export function cleanText(s) {
  return String(s ?? '')
    .replace(/[​-‍﻿]/g, '')
    .replace(new RegExp(`\\s*${EM}\\s*`, 'g'), ': ')
    .replace(new RegExp(`\\s*${EN}\\s*`, 'g'), ' to ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?:;])(?=\s|$)/g, '$1')
    .replace(/:\s*:/g, ':')
    .trim();
}

export const wordCount = (s) => cleanText(s).split(' ').filter(Boolean).length;

/** Keep at most n words, never ending on a dangling connector or colon. */
export function clampWords(s, n = MAX_HEADLINE_WORDS) {
  let w = cleanText(s).split(' ').filter(Boolean);
  if (w.length > n) {
    w = w.slice(0, n);
    while (w.length > 2 && /^(and|or|the|a|an|of|to|for|with|in|on|your|plus|&)$/i.test(w.at(-1).replace(/[.,:;]$/, ''))) w.pop();
    w[w.length - 1] = w.at(-1).replace(/[,:;]+$/, '');
  }
  return w.join(' ');
}

/** Sub line: at most n words, preferring to end at a clause boundary; capitalized. */
export function clampSub(s, n = 14) {
  const all = cleanText(s).split(' ').filter(Boolean);
  let w = all.slice(0, n);
  if (all.length > n) {
    const cut = w.findLastIndex((x, k) => k >= 4 && /[,.;]$/.test(x));
    if (cut >= 0) w = w.slice(0, cut + 1);
  }
  const out = w.join(' ').replace(/[,;:]$/, '');
  return /^[a-z]/.test(out) && out.includes(' ') ? out.charAt(0).toUpperCase() + out.slice(1) : out;
}

// ── in-page probe ────────────────────────────────────────
/** Evaluated inside the target page (desktop viewport). Returns plain JSON. */
export const DOM_PROBE = `(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05; };
  const txt = (el) => (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
  const meta = (sel) => { const m = document.querySelector(sel); return m ? (m.content || '').trim() : ''; };
  const top = (el) => Math.round(el.getBoundingClientRect().top + scrollY);
  const nextCopy = (el) => {
    let n = el.nextElementSibling, k = 0;
    while (n && k++ < 4) { const t = txt(n); if (t.length > 24 && !/^H[1-3]$/.test(n.tagName)) return t.slice(0, 260); n = n.nextElementSibling; }
    return '';
  };
  const heads = (sel, max) => [...document.querySelectorAll(sel)].filter(vis).slice(0, max).map((el) => ({ text: txt(el).slice(0, 140), y: top(el), sub: nextCopy(el) }));
  const ctas = [...document.querySelectorAll('button, a, [role="button"]')].filter(vis).map((el) => {
    const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    return { text: txt(el).slice(0, 60), area: Math.round(r.width * r.height), bg: s.backgroundColor, y: top(el), tag: el.tagName };
  }).filter((c) => c.text && c.text.split(' ').length <= 5).slice(0, 80);
  return {
    url: location.href, title: document.title,
    description: meta('meta[name="description"]') || meta('meta[property="og:description"]'),
    siteName: meta('meta[property="og:site_name"]') || meta('meta[name="application-name"]'),
    themeColor: meta('meta[name="theme-color"]'),
    h1: heads('h1', 2), h2: heads('h2', 24), h3: heads('h3', 40),
    listItems: [...document.querySelectorAll('li')].filter(vis).map(txt).filter((t) => t.length >= 6 && t.length <= 90).slice(0, 60),
    ctas,
    lines: (document.body ? document.body.innerText : '').split('\\n').map((l) => l.replace(/\\s+/g, ' ').trim()).filter(Boolean).slice(0, 900),
    scrollHeight: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0),
    viewport: { width: innerWidth, height: innerHeight },
  };
})()`;

// ── fact extraction ──────────────────────────────────────
const NAV_WORDS = /^(home|index|pricing|docs|blog|about|login|log in|sign in|sign up|menu|contact|terms|privacy|faq|careers|changelog|github|twitter|x|discord|free skills|skip to content)$/i;

/** Brand from og:site_name, then title prefix, then hostname. */
export function brandFrom({ siteName, title, url }) {
  if (siteName && siteName.length <= 32) return cleanText(siteName);
  const head = cleanText(title).split(/\s[|:·-]\s|:\s|\s\|\s/)[0];
  if (head && head.length <= 28 && wordCount(head) <= 3) return head;
  try {
    const host = new URL(url).hostname.replace(/^www\./, '').split('.')[0];
    return host.charAt(0).toUpperCase() + host.slice(1);
  } catch { return 'Your product'; }
}

/** Metric / proof strings: numbers, grades, prices, multipliers. Stat tiles ("Checks" / "40+") are joined. */
export function extractProofs(lines = [], max = 4, exclude = []) {
  const out = [];
  const norm = (x) => cleanText(x).toLowerCase().replace(/[^a-z0-9]/g, '');
  const seen = new Set(exclude.map(norm));
  for (let i = 0; i < lines.length; i++) {
    let l = cleanText(lines[i]).replace(/[\s›>·]+$/, '');
    if (!l || l.length > 52 || !/\d/.test(l)) continue;
    if (/^\[\d+\]/.test(l)) continue;
    if (/^(©|copyright)|https?:|www\.|\.(com|io|dev|app|co)\b/i.test(l)) continue;
    let score = 0;
    if (l.length <= 7 && /^[$€£]?[\d.,]+[%xkKmM]?\+?$/.test(l)) {
      const label = cleanText(lines[i - 1] ?? '');
      if (!label || /\d/.test(label) || label.length > 24 || wordCount(label) > 4 || /^[$\u20ac\u00a3]/.test(l)) continue;
      l = `${l} ${label.toLowerCase()}`;
      score += 1;
    }
    if (!/[a-z]{3,}/i.test(l) && !/\d\/[A-F]/.test(l)) continue;
    const words = l.split(' ').filter((w) => /[a-z]/i.test(w));
    if (/[$€£]\d|\d%|\d\+|\d\s?x\b|\/mo\b|\/yr\b|\d\s?ms\b|\d\s?(sec(ond)?s?|-second|minutes?)\b|\d\/\d|\d\/[A-F]/i.test(l)) score += 2;
    if (/→|->/.test(l)) score += 1;
    if (/\d%/.test(l)) score += 1;
    if (l.length >= 8 && l.length <= 40) score += 1;
    if (words.length >= 2) score += 1;
    if (l === l.toUpperCase() && /[A-Z]{3}/.test(l)) score -= 2;
    const key = norm(l);
    if (score < 2 || seen.has(key)) continue;
    seen.add(key);
    out.push({ text: l, score, i });
  }
  return out.sort((a, b) => b.score - a.score || a.i - b.i).slice(0, max).map((p) => p.text);
}

/** Short feature bullets from h3 headings, then list items. */
export function extractFeatures(dom, max = 5) {
  const pool = [...(dom.h3 ?? []).map((h) => h.text), ...(dom.listItems ?? [])].map(cleanText);
  const out = [];
  for (const f of pool) {
    const wc = wordCount(f);
    if (wc < 1 || wc > 6 || f.length > 44 || NAV_WORDS.test(f) || /^\[?\d+\]?$/.test(f)) continue;
    if (out.some((o) => o.toLowerCase() === f.toLowerCase())) continue;
    out.push(f.replace(/[.:]$/, ''));
    if (out.length >= max) break;
  }
  return out;
}

/** The most prominent call to action (largest visible button with a saturated fill). */
export function extractCta(ctas = []) {
  const sat = (bg) => {
    const m = String(bg).match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/);
    if (!m || (m[4] !== undefined && +m[4] < 0.5)) return 0;
    const [r, g, b] = [+m[1], +m[2], +m[3]];
    return (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
  };
  const scored = ctas
    .map((c) => ({ ...c, text: cleanText(c.text) }))
    .filter((c) => c.text && !NAV_WORDS.test(c.text) && wordCount(c.text) <= 4 && /[a-z]/i.test(c.text))
    .map((c) => ({ ...c, score: Math.sqrt(c.area || 0) * (0.25 + sat(c.bg)) * (c.tag === 'BUTTON' ? 1.2 : 1) * ((c.y ?? 9999) < 1200 ? 2 : 1) }))
    .sort((a, b) => b.score - a.score);
  const best = scored[0]?.text.split(/\s[\u00b7|]\s/)[0];
  return cleanText(best?.replace(/[^\w\s'&+!?.-]/g, ' ')) || 'Try it now';
}

/** Heading nearest to (inside) a captured scroll window. */
export function headingAt(dom, scrollY, viewportH = 900) {
  const all = [...(dom.h2 ?? []), ...(dom.h1 ?? [])].filter((h) => h.text && wordCount(h.text) <= 12);
  const inside = all.filter((h) => h.y >= scrollY && h.y < scrollY + viewportH * 0.8).sort((a, b) => a.y - b.y);
  if (inside[0]) return inside[0];
  return all.sort((a, b) => Math.abs(a.y - scrollY) - Math.abs(b.y - scrollY))[0] ?? null;
}

/**
 * Turn raw probe output into director facts.
 * plates: { mid: { scrollY }, proof: { scrollY } } lets copy match what each screenshot shows.
 */
export function extractFacts(dom, { url = dom.url, accent, plates = {} } = {}) {
  let host = '';
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch {}
  const brand = brandFrom({ siteName: dom.siteName, title: dom.title, url });
  const h1 = dom.h1?.[0];
  const headline = cleanText(h1?.text || dom.title || brand);
  const subheadline = cleanText(dom.description || h1?.sub || '');
  const vh = dom.viewport?.height ?? 900;
  const mid = plates.mid ? headingAt(dom, plates.mid.scrollY, vh) : dom.h2?.[0];
  const proof = plates.proof ? headingAt(dom, plates.proof.scrollY, vh) : dom.h2?.[1];
  return {
    url, host, brand, headline, subheadline,
    proofs: extractProofs(dom.lines, 4, [...(dom.h1 ?? []), ...(dom.h2 ?? []), ...(dom.ctas ?? [])].map((h) => h.text)),
    features: extractFeatures(dom),
    cta: extractCta(dom.ctas),
    accent: accent || '#10B981',
    sections: {
      mid: mid ? { headline: cleanText(mid.text), sub: cleanText(mid.sub) } : null,
      proof: proof ? { headline: cleanText(proof.text), sub: cleanText(proof.sub) } : null,
    },
  };
}

// ── storyboard grid ──────────────────────────────────────
/** Beat timings on the BPM grid. Every start lands on an exact 60fps frame at 120 BPM. */
export function beatGrid(bpm = 120, counts = BEAT_COUNTS) {
  const beat = 60 / bpm;
  let acc = 0;
  return counts.map((n) => {
    const start = +(acc * beat).toFixed(6);
    acc += n;
    return { start, end: +(acc * beat).toFixed(6), beats: n };
  });
}

/** Split "Lead clause: rest" into [lead, rest]. */
function splitLead(s) {
  const t = cleanText(s);
  const m = t.match(/^(.{6,60}?)[:.](\s.+)$/);
  return m ? [m[1].trim(), m[2].trim()] : [t, ''];
}

/** Deterministic zero-API director: same facts in, same storyboard out. */
export function localDirector(facts, { bpm = 120 } = {}) {
  const [heroLead, heroRest] = splitLead(facts.subheadline || facts.headline);
  const proofs = facts.proofs ?? [];
  const feats = facts.features ?? [];
  const mid = facts.sections?.mid, proof = facts.sections?.proof;
  // mobile beat gets the most sentence-like proof; the proof beat gets the punchiest two of the rest
  const mobileProof = [...proofs].filter((p) => wordCount(p) <= MAX_HEADLINE_WORDS).sort((a, b) => wordCount(b) - wordCount(a))[0];
  const proofPair = proofs.filter((p) => p !== mobileProof).slice(0, 2);
  const beats = [
    { shot: 'title', camera: 'push', eyebrow: facts.host || facts.brand, headline: facts.headline, sub: facts.brand },
    { shot: 'hero', camera: 'push', eyebrow: '01 / Live product', headline: heroLead, sub: heroRest || facts.subheadline },
    { shot: 'mid', camera: 'pan', eyebrow: '02 / How it works', headline: mid?.headline || feats[0] || facts.brand, sub: mid?.sub || feats.slice(0, 3).join(' \u00b7 ') },
    { shot: 'proof', camera: 'tilt', eyebrow: '03 / Proof', headline: proof?.headline || proofs[0] || facts.headline, sub: proofPair.join(' \u00b7 ') || proof?.sub || '' },
    { shot: 'mobile', camera: 'pull', eyebrow: '04 / Any screen', headline: mobileProof || `${facts.brand} in your pocket`, sub: feats.slice(0, 3).join(' \u00b7 ') },
    { shot: 'cta', camera: 'hold', eyebrow: facts.host || '', headline: facts.cta || `Try ${facts.brand}`, sub: facts.host },
  ];
  return assemble(beats, facts, { bpm, source: 'local', model: 'openreel-local-director-v2' });
}

/** Normalize any beat list (local or model output) onto the grid with copy hygiene. */
export function assemble(rawBeats, facts, { bpm = 120, source, model, fallbackBeats } = {}) {
  const grid = beatGrid(bpm);
  const beats = grid.map((g, i) => {
    const want = SHOTS[i];
    const raw = rawBeats?.[i] ?? {};
    const fb = fallbackBeats?.[i] ?? {};
    const headline = clampWords(raw.headline || fb.headline || facts.brand);
    return {
      id: `beat-${i + 1}`, index: i, shot: want,
      camera: CAMERAS.includes(raw.camera) ? raw.camera : (fb.camera || 'push'),
      start: g.start, end: g.end, startFrame: Math.round(g.start * FPS), endFrame: Math.round(g.end * FPS),
      eyebrow: clampWords(raw.eyebrow ?? fb.eyebrow ?? '', 6),
      headline,
      sub: clampSub(raw.sub || fb.sub || '', 16),
    };
  });
  const duration = grid.at(-1).end;
  return {
    version: 2, source, model, bpm, fps: FPS, duration,
    brand: cleanText(facts.brand), url: facts.url, host: facts.host, accent: facts.accent,
    cta: { label: clampWords(facts.cta || 'Try it now', 4), host: facts.host },
    proofs: (facts.proofs ?? []).map((p) => cleanText(p)), features: (facts.features ?? []).map((f) => cleanText(f)),
    beats,
  };
}

/** Structural checks every storyboard must pass before rendering. */
export function validateStoryboard(sb) {
  const errs = [];
  if (sb.beats?.length !== 6) errs.push('storyboard must have exactly 6 beats');
  if (!(sb.duration >= 18 && sb.duration <= 24)) errs.push(`duration ${sb.duration}s outside 18..24s`);
  const json = JSON.stringify(sb);
  if (json.includes(EM)) errs.push('em-dash found in storyboard');
  sb.beats?.forEach((b, i) => {
    if (b.shot !== SHOTS[i]) errs.push(`beat ${i + 1} shot ${b.shot} != ${SHOTS[i]}`);
    if (wordCount(b.headline) > MAX_HEADLINE_WORDS) errs.push(`beat ${i + 1} headline over ${MAX_HEADLINE_WORDS} words`);
    if (!b.headline) errs.push(`beat ${i + 1} has no headline`);
    if (i && Math.abs(b.start - sb.beats[i - 1].end) > 1e-9) errs.push(`beat ${i + 1} not contiguous`);
  });
  if (errs.length) throw new Error(`invalid storyboard: ${errs.join('; ')}`);
  return true;
}

// ── Fireworks AI director ────────────────────────────────
export const STORYBOARD_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['beats'],
  properties: {
    beats: {
      type: 'array', minItems: 6, maxItems: 6,
      items: {
        type: 'object', additionalProperties: false,
        required: ['shot', 'camera', 'eyebrow', 'headline', 'sub'],
        properties: {
          shot: { type: 'string', enum: SHOTS },
          camera: { type: 'string', enum: CAMERAS },
          eyebrow: { type: 'string', maxLength: 40 },
          headline: { type: 'string', maxLength: 60 },
          sub: { type: 'string', maxLength: 140 },
        },
      },
    },
  },
};

export const DIRECTOR_SYSTEM = [
  'You are a launch trailer director. Write a punchy 6-beat storyboard for a 22 second, 120 BPM product trailer.',
  'Beats in order use shots: title, hero, mid, proof, mobile, cta. Each shot is a real screenshot of the live site:',
  'hero = desktop top of page, mid = desktop at 35% scroll, proof = desktop at 70% scroll, mobile = phone hero. title and cta are typographic.',
  'Rules: headline at most 7 words, concrete and specific to the product, never generic hype. Use real numbers from the facts.',
  'Never use em-dashes or en-dashes. No emoji. No exclamation marks. Sub lines at most 18 words.',
  'Return only JSON matching the schema.',
].join(' ');

/** OpenAI-compatible chat completions body with strict JSON schema output. */
export function buildFireworksPayload(facts, { model = process.env.FIREWORKS_MODEL || FIREWORKS_DEFAULT_MODEL } = {}) {
  const brief = {
    brand: facts.brand, url: facts.url, headline: facts.headline, subheadline: facts.subheadline,
    proofs: facts.proofs, features: facts.features, cta: facts.cta,
    screens: { mid: facts.sections?.mid ?? null, proof: facts.sections?.proof ?? null },
  };
  return {
    model,
    temperature: 0.4,
    max_tokens: 900,
    response_format: { type: 'json_schema', json_schema: { name: 'openreel_storyboard', strict: true, schema: STORYBOARD_SCHEMA } },
    messages: [
      { role: 'system', content: DIRECTOR_SYSTEM },
      { role: 'user', content: `Site facts (JSON):\n${JSON.stringify(brief)}` },
    ],
  };
}

/** Pull the beats array out of a chat completion (tolerates fenced JSON). */
export function parseFireworksResponse(json) {
  const content = json?.choices?.[0]?.message?.content;
  if (!content) throw new Error('fireworks: empty completion');
  const body = String(content).replace(/^```(?:json)?\s*|\s*```$/g, '');
  const parsed = JSON.parse(body);
  if (!Array.isArray(parsed.beats) || parsed.beats.length !== 6) throw new Error('fireworks: expected 6 beats');
  return parsed.beats;
}

export async function fireworksDirector(facts, { bpm = 120, apiKey = process.env.FIREWORKS_API_KEY, timeout = FIREWORKS_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  if (!apiKey) throw new Error('FIREWORKS_API_KEY not set');
  const payload = buildFireworksPayload(facts);
  const res = await fetchImpl(FIREWORKS_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`fireworks: HTTP ${res.status}`);
  const beats = parseFireworksResponse(await res.json());
  const local = localDirector(facts, { bpm });
  return assemble(beats, facts, { bpm, source: 'fireworks', model: payload.model, fallbackBeats: local.beats });
}

/** Fireworks when keyed, deterministic local director otherwise. Never throws for director reasons. */
export async function direct(facts, { bpm = 120, env = process.env, fetchImpl = fetch, log = () => {} } = {}) {
  const t0 = Date.now();
  let sb;
  if (env.FIREWORKS_API_KEY) {
    try {
      sb = await fireworksDirector(facts, { bpm, apiKey: env.FIREWORKS_API_KEY, fetchImpl });
      validateStoryboard(sb);
    } catch (e) {
      log(`fireworks director unavailable (${e.name === 'TimeoutError' ? 'timeout' : e.message}); using local director`);
      sb = null;
    }
  }
  if (!sb) sb = localDirector(facts, { bpm });
  validateStoryboard(sb);
  return { storyboard: sb, ms: Date.now() - t0 };
}
