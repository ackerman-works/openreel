// Single source of truth for the launch trailer's musical grid and cut sheet.
// Browser-safe (no Node imports): the scene imports this exact file at render
// time, and src/audio.mjs builds the soundtrack from it. Every timestamp below
// is derived from the 120 BPM grid; there are no free-floating decimals.

export const BPM = 120;
export const BEAT = 60 / BPM;          // 0.500 s  = 30 frames @ 60fps
export const BAR = 4 * BEAT;           // 2.000 s
export const EIGHTH = BEAT / 2;        // 0.250 s
export const SIXTEENTH = BEAT / 4;     // 0.125 s
export const FPS = 60;
export const DURATION = 12 * BAR;      // 24.000 s
export const SAMPLE_RATE = 48000;

/** Musical position → seconds. bar and beat are 1-based; sixteenth is 0-based. */
export const at = (bar, beat = 1, sixteenth = 0) =>
  Math.round((((bar - 1) * 4 + (beat - 1)) * BEAT + sixteenth * SIXTEENTH) * 1e6) / 1e6;

/** Seconds → exact frame / sample index. */
export const frameOf = (t, fps = FPS) => Math.round(t * fps);
export const sampleOf = (t, rate = SAMPLE_RATE) => Math.round(t * rate);

export const COMMAND = 'npx openreel render --engine nano-banana-3';

/** Hard cuts: the visual switch and the audio hit share these instants. */
export const CUTS = Object.freeze({
  slam: at(2),          //  2.000  frame 120
  agency: at(3),        //  4.000  frame 240
  slop: at(3, 3),       //  5.000  frame 300
  punch: at(4),         //  6.000  frame 360
  keyframes: at(5),     //  8.000  frame 480
  code: at(7),          // 12.000  frame 720
  spec1: at(9),         // 16.000  frame 960
  spec2: at(9, 3),      // 17.000  frame 1020
  spec3: at(10),        // 18.000  frame 1080
  spec4: at(10, 3),     // 19.000  frame 1140
  end: at(11),          // 20.000  frame 1200
});

/** On-beat accents inside a section (no cut, but locked to the grid). */
export const MARKS = Object.freeze({
  typingStart: at(1, 1, 1),                   // 0.125
  checks: [at(1, 3, 2), at(1, 4)],            // 1.250, 1.500
  strike: at(3, 2),                           // 4.500
  dismiss: at(3, 4),                          // 5.500
  callouts: [at(5, 3), at(5, 4), at(6)],      // 9.000, 9.500, 10.000
  title3: at(5, 2),                           // 8.500
  counters: at(7, 2),                         // 12.500
  mrr: at(7, 3),                              // 13.000
  spark: at(7, 4),                            // 13.500
  cursor: at(8),                              // 14.000
  click: at(8, 3),                            // 15.000
  rendered: at(8, 3, 2),                      // 15.250
  tag: at(11, 2),                             // 20.500
  foot: at(11, 3),                            // 21.000
  fadeOut: at(12, 3),                         // 23.000
});

/** Sections (what the HUD calls a beat). Contiguous, cut-aligned. */
export const SECTIONS = Object.freeze([
  { id: 'cold-open', label: 'COLD OPEN', start: 0, end: CUTS.agency },
  { id: 'staccato', label: 'STACCATO', start: CUTS.agency, end: CUTS.keyframes },
  { id: 'keyframes', label: 'KEYFRAMES', start: CUTS.keyframes, end: CUTS.code },
  { id: 'code-cinema', label: 'CODE TO CINEMA', start: CUTS.code, end: CUTS.spec1 },
  { id: 'specs', label: 'SPEC SLAMS', start: CUTS.spec1, end: CUTS.end },
  { id: 'end-card', label: 'END CARD', start: CUTS.end, end: DURATION },
]);

/** The command types in chunks, one chunk per 16th note: 9 strokes, 0.125 → 1.125. */
export const TYPING_STROKES = 9;
export function typingChunks(command = COMMAND, strokes = TYPING_STROKES) {
  const size = Math.ceil(command.length / strokes);
  return Array.from({ length: strokes }, (_, k) => ({
    t: at(1, 1, 1 + k),
    text: command.slice(0, Math.min(command.length, (k + 1) * size)),
  }));
}

/** Audio cue sheet derived from the grid. Consumed by src/audio.mjs planAudio(). */
export function launchAudio() {
  return {
    seed: 43,
    lufs: -14,
    keys: typingChunks().map((c) => c.t),
    checks: [...MARKS.checks],
    impacts: [
      { t: CUTS.slam, gain: 1.0, tail: 1.6 },
      { t: CUTS.agency, gain: 0.8, tail: 0.9 },
      { t: CUTS.slop, gain: 0.8, tail: 0.9 },
      { t: CUTS.punch, gain: 1.0, tail: 1.8 },
      { t: CUTS.keyframes, gain: 1.05, tail: 2.6 },
      { t: CUTS.code, gain: 0.9, tail: 2.0 },
      { t: CUTS.spec1, gain: 0.95, tail: 0.9 },
      { t: CUTS.spec2, gain: 0.95, tail: 0.9 },
      { t: CUTS.spec3, gain: 0.95, tail: 0.9 },
      { t: CUTS.spec4, gain: 0.95, tail: 0.9 },
      { t: CUTS.end, gain: 1.1, tail: 3.6 },
    ],
    risers: [
      [MARKS.checks[1], CUTS.slam],     // 1.5 → 2.0
      [at(4, 3), CUTS.keyframes],       // 7.0 → 8.0
      [at(6, 3), CUTS.code],            // 11.0 → 12.0
      [at(10, 4), CUTS.end],            // 19.5 → 20.0
    ],
    blips: [MARKS.strike, MARKS.dismiss, ...MARKS.callouts, MARKS.counters],
    clicks: [MARKS.click],
    ticks: { start: CUTS.agency, end: CUTS.end, interval: EIGHTH },
    pad: [[CUTS.keyframes, CUTS.spec1], [CUTS.end, DURATION - EIGHTH]],
  };
}

/** Full timeline object (what the CLI, scene and tests consume). */
export const LAUNCH = Object.freeze({
  bpm: BPM, fps: FPS, duration: DURATION, cuts: CUTS, marks: MARKS, beats: SECTIONS, audio: launchAudio(),
});

export const CUT_SHEETS = { launch: LAUNCH };
