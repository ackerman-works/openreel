# OpenReel

**Code-first launch cinema for indie builders — built for Antigravity, Claude Code, Codex, and Cursor.**
Real Nano Banana 3 keyframes, a deterministic 60fps Chrome renderer and a beat-synced procedural soundtrack. Pure Node 22, zero dependencies, about 6 MB on disk.

```bash
npx openreel render launch --out out/openreel-launch.mp4
```

The trailer in `examples/openreel-launch/` was made with OpenReel itself: 24 seconds, 1920×1080, 60fps, AAC audio.

---

## Quick Start

Works out of the box with **Antigravity**, **Claude Code**, **Codex**, and **Cursor** (or any agent with a shell).

```bash
git clone https://github.com/ackerman-works/openreel.git && cd openreel
node bin/openreel.mjs --help        # or: npm link && openreel --help
```

Install the skill for your coding agent:

```bash
# Antigravity (global or repo-local)
mkdir -p ~/.gemini/skills/openreel && cp SKILL.md ~/.gemini/skills/openreel/SKILL.md
# or repo-local:
mkdir -p .agents/skills/openreel && cp SKILL.md .agents/skills/openreel/SKILL.md

# Claude Code
mkdir -p .claude/skills/openreel && cp SKILL.md .claude/skills/openreel/SKILL.md

# Codex
mkdir -p .codex/skills/openreel && cp SKILL.md .codex/skills/openreel/SKILL.md

# Cursor
mkdir -p .cursor/rules && cp SKILL.md .cursor/rules/openreel.mdc
```

Then ask Antigravity, Claude Code, Codex, or Cursor: *"Use the openreel skill to make a 24s launch video for this app."*

## Why

Launch videos come from two places today: a motion agency that takes three weeks, or an AI video model that morphs your UI into soup. OpenReel takes a third route. **Your trailer is a function of `t`.** You write a scene in HTML/CSS/SVG/Canvas, expose `window.__OPENREEL_RENDER__(t)`, and OpenReel steps a virtual clock through every frame, captures each frame losslessly and streams it straight into ffmpeg. Every frame is exact and every render is identical, with no morphing.

## How it works

```
 src/beats.mjs ──► audio.mjs ─ sox one-shots ─► sample-accurate mix ─► constant-gain −14 LUFS ─► WAV ─┐
      │                                                                                ├─► ffmpeg ─► .mp4
      └──────────► scene/index.html ◄─ CDP Runtime.evaluate(__OPENREEL_RENDER__(t)) ─┐ │
                                       CDP Page.captureScreenshot(png) ─► stdin pipe ┘─┘
```

- **`src/renderer.mjs`** serves the scene directory on an ephemeral `http` server and launches headless Chrome (`--headless=new --remote-debugging-port=0`) at exactly 1920×1080 with DPR 1. It speaks raw CDP over Node's built-in `WebSocket`. For every frame `i` it calls `__OPENREEL_RENDER__(i / fps, i, fps)`, waits two rAFs, captures a PNG and writes it to `ffmpeg -f image2pipe -vcodec png -i pipe:0`. **No frame ever touches disk.**
- **`src/beats.mjs`** is the single source of truth: a 120 BPM grid (0.5 s beat = 30 frames, 16th = 0.125 s) and the cut sheet. The scene imports this exact file in the browser (served at `/__openreel_src/beats.mjs`), and the audio is built from it, so a cut and its hit can't drift apart.
- **`src/audio.mjs`** turns that cue sheet into sound: a kick, a 55→28 Hz sub-drop and a click on every cut, keystrokes on 16th notes, risers that stop 6 ms before a hit, an 8th-note hi-hat bed and a low pad. Every oscillator starts at full amplitude, with a 1 ms attack placed at sample `Math.round(t * 48000)`. Loudness is set with a constant gain plus a per-sample limiter (−14 LUFS) instead of dynamic loudnorm, so transients never shift. The mix goes out as PCM WAV, and AAC is encoded only once, when it is muxed into the MP4.
- **`src/sync.mjs`** checks the finished MP4. It decodes the real audio and frames and measures each hit's onset and peak around every cut, plus the luma jump across each cut frame. `tests/sync.test.mjs` fails if any hit is more than ±15 ms from its cut or any scene switch lands off its frame.
- **`src/nanobanana.mjs`** generates 2K stills through [`treg`](https://treg.to) with `gemini-nano-banana-3` (`thinkingLevel: minimal`, `imageSize`, `aspectRatio`, optional `background: "transparent"`). If your Google key is quota-limited (HTTP 429), it falls back to treg's paid Nano Banana Pro route automatically.
- **`src/timeline.mjs`** holds pure frame and timecode math, shared by everything.

## Install

Requirements: Node ≥ 22, Google Chrome, `ffmpeg` and `sox` (`brew install ffmpeg sox`). For asset generation you also need `treg`.

```bash
git clone https://github.com/ackerman-works/openreel.git openreel && cd openreel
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

# 3. Render: video plus a soundtrack built from the same beat grid
openreel render scenes/mine --out out/launch.mp4 --fps 60 --width 1920 --height 1080 --duration 24
openreel render scenes/mine --aspect 9:16 --out out/launch-9x16.mp4   # 1080×1920 TikTok/Reels/Shorts master

# Audio only
openreel audio scenes/mine --out out/score.m4a
```

| flag | default | |
|---|---|---|
| `--fps` | timeline or 60 | frames per second |
| `--width` / `--height` | 1920 / 1080 | viewport, DPR 1 |
| `--aspect` | none | `9:16` renders 1080×1920; scenes check `innerHeight > innerWidth` |
| `--duration` | timeline or 24 | seconds |
| `--crf` / `--preset` | 18 / medium | x264 quality |
| `--no-audio` | off | skip the soundtrack |
| `--preview-frames` | none | comma-separated seconds; writes PNGs instead of a video |

## Writing a scene

A scene is a folder with `index.html` and an optional `timeline.json` names the shared cut sheet and the encode settings:

```json
{ "cutSheet": "launch", "width": 1920, "height": 1080, "encode": { "crf": 20, "preset": "slow", "maxrate": "3.3M" } }
```

You can also inline `duration`, `fps`, `beats` and an `audio` block (`keys`, `checks`, `impacts`, `risers`, `ticks`, `pad`, `blips`, `clicks`) instead of naming a cut sheet.

## The launch trailer cut sheet

120 BPM. Every cut sits on a downbeat or a half-bar, and each cut's audio hit and video switch share one timestamp.

| section | time (frame) | what happens |
|---|---|---|
| 01 cold open | 0 → 2.0 (f120) | the command types one chunk per 16th; checks on 1.25 and 1.5; riser 1.5 → 2.0; slam into **STOP SHIPPING SILENT LAUNCHES.** |
| 02 staccato | 4.0 (f240) · 5.0 (f300) · 6.0 (f360) | `$3,000 motion agency?`, struck on 4.5; `Morphing AI video slop?`, dismissed on 5.5; **CODE THE CUT.**; riser 7 → 8 |
| 03 keyframes | 8.0 (f480) | sub-drop into the Nano Banana backdrop and prism; callouts on 9.0, 9.5 and 10.0 |
| 04 code to cinema | 12.0 (f720) | counters on 12.5; the cursor clicks *Render launch* on 15.0 |
| 05 spec slams | 16 · 17 · 18 · 19 (f960–1140) | four cards, one every 2 beats, each on a kick and sub; riser 19.5 → 20 |
| 06 end card | 20.0 (f1200) → 24.0 | final impact, OPENREEL wordmark, tally pulse on every beat, fade from 23.0 |

## Tests

```bash
node --test                       # unit tests + beat-to-cut sync on out/*.mp4
OPENREEL_REQUIRE_SYNC=1 node --test   # fail (not skip) if the MP4s are missing
```

The tests cover timeline math, CLI parsing, the audio cue plan (impacts on cuts, risers resolving on hits), the Nano Banana request builder and response parser, the ffmpeg argv, and a brand-hygiene scan.

## License

MIT © Levi A / [Ackerman Works](https://ackerman.works) · [@LevisAckrmen](https://x.com/LevisAckrmen)
