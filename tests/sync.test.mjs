// Beat-to-cut lock, measured on the FINAL muxed MP4s (real decoded AAC + real H.264 frames).
// Fails unless every cut's audio transient lands within ±15 ms (< 1 frame @ 60fps) of the
// cut, and the video switches scenes exactly on the cut frame.
//
// Render first:  node bin/openreel.mjs render launch --out out/openreel-launch.mp4
//                node bin/openreel.mjs render launch --aspect 9:16 --out out/openreel-launch-9x16.mp4
// The files live in out/ (git-ignored); missing files skip unless OPENREEL_REQUIRE_SYNC=1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CUTS, FPS, frameOf } from '../src/beats.mjs';
import { decodeAudio, detectHit, cutFrameDiffs } from '../src/sync.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOLERANCE_MS = 15;
const REQUIRE = process.env.OPENREEL_REQUIRE_SYNC === '1';
const cuts = Object.entries(CUTS);

for (const name of ['openreel-launch.mp4', 'openreel-launch-9x16.mp4']) {
  const file = join(ROOT, 'out', name);
  const skip = !existsSync(file) && !REQUIRE ? `${name} not rendered yet` : false;

  test(`${name}: every cut's audio hit lands within ±${TOLERANCE_MS} ms of the video cut`, { skip }, async (t) => {
    const samples = await decodeAudio(file);
    const rows = cuts.map(([id, cut]) => ({ id, frame: frameOf(cut), ...detectHit(samples, cut) }));
    for (const r of rows) {
      t.diagnostic(`${r.id.padEnd(9)} ${r.t.toFixed(3)}s f${String(r.frame).padStart(4)}  onset ${r.onsetMs >= 0 ? '+' : ''}${r.onsetMs.toFixed(2)} ms  peak ${r.peakMs >= 0 ? '+' : ''}${r.peakMs.toFixed(2)} ms`);
    }
    const problems = rows.flatMap((r) => [
      r.amplitude > 0.2 ? null : `${r.id} @ ${r.t}s: no hit found (amplitude ${r.amplitude.toFixed(3)})`,
      Math.abs(r.onsetMs) <= TOLERANCE_MS ? null : `${r.id} @ ${r.t}s: onset off by ${r.onsetMs.toFixed(2)} ms`,
      Math.abs(r.peakMs) <= TOLERANCE_MS ? null : `${r.id} @ ${r.t}s: peak off by ${r.peakMs.toFixed(2)} ms`,
    ]).filter(Boolean);
    assert.deepEqual(problems, []);
  });

  test(`${name}: the scene switch happens ON the cut frame (no late fade-in)`, { skip }, async (t) => {
    const frames = cuts.map(([, cut]) => cut * FPS);
    const diffs = await cutFrameDiffs(file, frames);
    const problems = [];
    for (const [k, d] of diffs.entries()) {
      const id = cuts[k][0];
      t.diagnostic(`${id.padEnd(9)} f${d.frame}: Δ(f-2→f-1) ${d.before.toFixed(1)}  Δ(f-1→f) ${d.at.toFixed(1)}  Δ(f→f+1) ${d.after.toFixed(1)}`);
      if (d.at < 12) problems.push(`${id}: frame ${d.frame} barely changes (Δ ${d.at.toFixed(1)}) — cut is late or soft`);
      if (d.at <= 2 * d.before) problems.push(`${id}: change starts before frame ${d.frame}`);
      if (d.at <= d.after) problems.push(`${id}: biggest change comes after frame ${d.frame} — visual lags the hit`);
    }
    assert.deepEqual(problems, []);
  });
}
