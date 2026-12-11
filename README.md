# OpenReel

**Code-first launch cinema for indie builders.**
Real Nano Banana 3 keyframes, a deterministic 60fps Chrome renderer and a beat-synced procedural soundtrack. Pure Node 22, zero dependencies, about 6 MB on disk.

```bash
npx openreel render launch --out out/openreel-launch.mp4
```

The trailer in `examples/openreel-launch/` was made with OpenReel itself: 24 seconds, 1920×1080, 60fps, AAC audio.

---

## Why

Launch videos come from two places today: a motion agency that takes three weeks, or an AI video model that morphs your UI into soup. OpenReel takes a third route. **Your trailer is a function of `t`.** You write a scene in HTML/CSS/SVG/Canvas, expose `window.__OPENREEL_RENDER__(t)`, and OpenReel steps a virtual clock through every frame, captures each frame losslessly and streams it straight into ffmpeg. Every frame is exact and every render is identical, with no morphing.

## How it works

```
 timeline.json ──► audio.mjs ─ sox one-shots ─► sample-accurate mix ─► loudnorm AAC ─┐
      │                                                                                ├─► ffmpeg ─► .mp4
      └──────────► scene/index.html ◄─ CDP Runtime.evaluate(__OPENREEL_RENDER__(t)) ─┐ │
                                       CDP Page.captureScreenshot(png) ─► stdin pipe ┘─┘
```

- **`src/renderer.mjs`** serves the scene directory on an ephemeral `http` server and launches headless Chrome (`--headless=new --remote-debugging-port=0`) at exactly 1920×1080 with DPR 1. It speaks raw CDP over Node's built-in `WebSocket`. For every frame `i` it calls `__OPENREEL_RENDER__(i / fps, i, fps)`, waits two rAFs, captures a PNG and writes it to `ffmpeg -f image2pipe -vcodec png -i pipe:0`. **No frame ever touches disk.**
- **`src/audio.mjs`** turns the same `timeline.json` into a cue plan: sub-bass impacts (55→28 Hz pitch drop) on every cut, mechanical keystrokes under the typed command, noise risers that resolve exactly on a hit, a hi-hat tick bed and a low pad. sox synthesizes the one-shots, Node mixes them to the sample, and ffmpeg normalizes to −14 LUFS and encodes 48 kHz stereo AAC.
- **`src/nanobanana.mjs`** generates 2K stills through [`treg`](https://treg.to) with `gemini-nano-banana-3` (`thinkingLevel: minimal`, `imageSize`, `aspectRatio`, optional `background: "transparent"`). If your Google key is quota-limited (HTTP 429), it falls back to treg's paid Nano Banana Pro route automatically.
- **`src/timeline.mjs`** holds pure frame and timecode math, shared by everything.

## Install

Requirements: Node ≥ 22, Google Chrome, `ffmpeg` and `sox` (`brew install ffmpeg sox`). For asset generation you also need `treg`.

```bash
git clone <your-fork-url> openreel && cd openreel
node bin/openreel.mjs --help        # or: npm link && openreel --help
```

Override binary paths with `OPENREEL_CHROME`, `OPENREEL_FFMPEG` and `OPENREEL_SOX`.

## CLI

```bash
# 1. Generate keyframe assets (≈ $0.03–0.09 per 2K image)
openreel asset --prompt "matte obsidian studio backdrop, one diagonal slit of light" \
  --size 2K --aspect 16:9 --out scenes/mine/assets/backdrop.png
openreel asset --prompt "anodized aluminum camera module, product macro" \
  --size 2K --aspect 1:1 --transparent --out scenes/mine/assets/hero.png

# 2. Check frames at exact timestamps before a full render
openreel render scenes/mine --preview-frames 1,4,8.5,13 --preview-out /tmp/qa-%d.png

# 3. Render: video plus a soundtrack built from timeline.json
openreel render scenes/mine --out out/launch.mp4 --fps 60 --width 1920 --height 1080 --duration 24

# Audio only
openreel audio scenes/mine --out out/score.m4a
```

| flag | default | |
|---|---|---|
| `--fps` | timeline or 60 | frames per second |
| `--width` / `--height` | 1920 / 1080 | viewport, DPR 1 |
| `--duration` | timeline or 24 | seconds |
| `--crf` / `--preset` | 18 / medium | x264 quality |
| `--no-audio` | off | skip the soundtrack |
| `--preview-frames` | none | comma-separated seconds; writes PNGs instead of a video |

## Writing a scene

A scene is a folder with `index.html` and an optional `timeline.json`:

```html
<script>
  window.__OPENREEL_READY__ = async () => { /* measure, preload, build */ };
  window.__OPENREEL_RENDER__ = (t, frame, fps) => {
    const p = Math.min(1, t / 0.6);
    title.style.transform = `translateY(${(1 - p) * 40}px)`;
  };
</script>
```

Rules for determinism:
- Derive **everything** from `t` and `frame`. Don't use CSS animations, `Date.now()` or `Math.random()`; use seeded hashes instead.
- Fonts under `/__openreel/fonts/` (Inter, JetBrains Mono) are served from the repo, so renders work fully offline.
- Hard cuts in `timeline.json` `beats` should match `audio.impacts`, and the tests enforce this for the launch example.

`timeline.json`:

```json
{
  "duration": 24, "fps": 60,
  "beats": [{ "id": "cold-open", "label": "COLD OPEN", "start": 0, "end": 3.5 }, "…"],
  "audio": {
    "lufs": -14,
    "typing":  { "start": 0.3, "end": 1.3, "chars": 42 },
    "impacts": [{ "t": 2.0, "gain": 1, "tail": 1.5 }, 3.5, 4.6],
    "risers":  [[1.35, 2.0]],
    "ticks":   { "start": 3.5, "end": 20.8, "interval": 0.25 },
    "pad":     [[7.0, 17.2]]
  }
}
```

## The launch trailer cut sheet

| beat | time | what happens |
|---|---|---|
| 01 cold open | 0.0–3.5 | the command types with key clicks and checks, then a flash slam into **STOP SHIPPING SILENT LAUNCHES.** |
| 02 staccato | 3.5–7.0 | `$3,000 motion agency?` struck out, `Morphing AI video slop?` glitched off, punch-zoom **CODE THE CUT.**, emerald slit wipe |
| 03 keyframes | 7.0–11.8 | parallax over the Nano Banana backdrop; the prism levitates in 3D with leader-line callouts |
| 04 code to cinema | 11.8–17.2 | code pane with a live playhead driving the preview card: spring counters, sparkline, cursor click |
| 05 spec slams | 17.2–20.8 | four 0.9s full-frame cards locked to bass drops |
| 06 end card | 20.8–24.0 | OPENREEL wordmark, tally pulse, prism glow |

## Tests

```bash
node --test
```

The tests cover timeline math, CLI parsing, the audio cue plan (impacts on cuts, risers resolving on hits), the Nano Banana request builder and response parser, the ffmpeg argv, and a brand-hygiene scan.

## License

MIT © Levi A / [Ackerman Works](https://ackerman.works) · [@LevisAckrmen](https://x.com/LevisAckrmen)
