// Nano Banana 3 asset generation via the `treg` tool catalog CLI.
// Zero deps: spawns `treg`, parses the Gemini-style response, writes PNG bytes.
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const ENDPOINT = 'google-ai.image-gen.gemini-nano-banana-3';
export const MODEL = 'gemini-nano-banana-3';
export const FIELDS =
  'candidates(content(parts(text,inlineData)),finishReason),usageMetadata,modelVersion,responseId,promptFeedback';

export const SIZES = ['1K', '2K', '4K'];
export const ASPECTS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];

/** Build the JSON request body for one image. */
export function buildRequest({ prompt, size = '2K', aspect = '16:9', transparent = false }) {
  if (!prompt || typeof prompt !== 'string') throw new Error('prompt is required');
  if (!SIZES.includes(size)) throw new Error(`size must be one of ${SIZES.join(', ')}`);
  if (!ASPECTS.includes(aspect)) throw new Error(`aspect must be one of ${ASPECTS.join(', ')}`);
  const imageConfig = { imageSize: size, aspectRatio: aspect };
  if (transparent) imageConfig.background = 'transparent';
  return {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      responseModalities: ['IMAGE'],
      thinkingConfig: { thinkingLevel: 'minimal' },
      imageConfig,
    },
  };
}

/** argv for `treg` (no shell — the JSON body is passed as a single argument). */
export function buildTregArgs(body) {
  return [
    '--json', 'call', ENDPOINT,
    '--method', 'POST',
    '--query', `model=${MODEL}`,
    '--query', `fields=${FIELDS}`,
    '--data', JSON.stringify(body),
  ];
}

/**
 * Extract image parts from a treg/Gemini response. Accepts the raw Gemini
 * payload or treg's `--json` envelope ({ result: {...} } / { data: {...} }).
 * Returns [{ mimeType, buffer }]. Throws with the block reason if none.
 */
export function parseImages(response) {
  const root = typeof response === 'string' ? JSON.parse(response) : response;
  const payload = unwrap(root);
  const candidates = payload?.candidates ?? [];
  const images = [];
  for (const c of candidates) {
    for (const part of c?.content?.parts ?? []) {
      const inline = part.inlineData ?? part.inline_data;
      if (inline?.data) {
        images.push({
          mimeType: inline.mimeType ?? inline.mime_type ?? 'image/png',
          buffer: Buffer.from(inline.data, 'base64'),
        });
      }
    }
  }
  if (!images.length) {
    const reason =
      payload?.promptFeedback?.blockReason ??
      candidates[0]?.finishReason ??
      'no inlineData in response';
    throw new Error(`Nano Banana 3 returned no image (${reason})`);
  }
  return images;
}

function unwrap(obj) {
  let cur = obj;
  for (let i = 0; i < 4 && cur && !cur.candidates; i++) {
    cur = cur.result ?? cur.data ?? cur.body ?? cur.response ?? null;
    if (typeof cur === 'string') {
      try { cur = JSON.parse(cur); } catch { return null; }
    }
  }
  return cur;
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [], err = [];
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => err.push(d));
    p.on('error', reject);
    p.on('close', (code) => {
      const stdout = Buffer.concat(out).toString('utf8');
      if (code !== 0) reject(new Error(`${cmd} exited ${code}: ${(Buffer.concat(err).toString() + stdout).slice(0, 1200)}`));
      else resolve(stdout);
    });
  });
}

export const FALLBACK_ENDPOINT = 'reapi.image-gen.gemini-3-pro-image';
export const FALLBACK_MODEL = 'gemini-3-pro-image-preview';

/** Fallback request body (treg's paid Nano Banana Pro route; no alpha support). */
export function buildFallbackRequest({ prompt, size = '2K', aspect = '16:9', transparent = false }) {
  buildRequest({ prompt, size, aspect }); // shared validation
  const text = transparent
    ? `${prompt} Isolated on a pure pitch-black #000000 seamless studio background, no floor, no shadow plane.`
    : prompt;
  return { model: FALLBACK_MODEL, prompt: text, size: aspect, resolution: size === '4K' ? '4K' : size };
}

export function buildFallbackArgs(body) {
  return ['--json', 'call', FALLBACK_ENDPOINT, '--method', 'POST', '--data', JSON.stringify(body), '--await', '--timeout', '900'];
}

/** Pull the first result URL out of an async task response (raw or `--json` envelope). */
export function parseFallbackUrl(response) {
  const root = typeof response === 'string' ? JSON.parse(response.trim().split('\n').filter(Boolean).at(-1)) : response;
  const task = root?.output ? root : (root?.result ?? root?.data ?? root);
  const url = task?.output?.image_urls?.[0];
  if (!url) throw new Error(`fallback returned no image (status: ${task?.status ?? 'unknown'})`);
  return url;
}

/** True when an error from the primary route should trigger the fallback. */
export function isQuotaError(err) {
  return /\b429\b|RESOURCE_EXHAUSTED|quota/i.test(String(err?.message ?? err));
}

/**
 * Generate one asset and write it to `out`.
 * Primary: google-ai Nano Banana 3 (needs a paid Google AI key registered in treg).
 * On 429/quota: treg's paid Nano Banana Pro route (reapi), downloaded from its result URL.
 */
export async function generateAsset({ prompt, size, aspect, transparent, out, treg = 'treg', log = () => {} }) {
  const body = buildRequest({ prompt, size, aspect, transparent });
  let buffer, mimeType, provider = ENDPOINT;
  try {
    const [img] = parseImages(await run(treg, buildTregArgs(body)));
    ({ buffer, mimeType } = img);
  } catch (err) {
    if (!isQuotaError(err)) throw err;
    log(`primary ${ENDPOINT} quota-limited → falling back to ${FALLBACK_ENDPOINT}`);
    provider = FALLBACK_ENDPOINT;
    const url = parseFallbackUrl(await run(treg, buildFallbackArgs(buildFallbackRequest({ prompt, size, aspect, transparent }))));
    const res = await fetch(url);
    if (!res.ok) throw new Error(`download failed: ${res.status}`);
    buffer = Buffer.from(await res.arrayBuffer());
    mimeType = res.headers.get('content-type') ?? 'image/png';
  }
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, buffer);
  return { out, bytes: buffer.length, mimeType, provider };
}
