# OpenReel

**Paste a URL, get a 60fps launch trailer. Built for Antigravity, Claude Code, Codex, and Cursor.**
A warm headless browser daemon captures your live product, a Fireworks AI director (or a deterministic zero-API director) writes a 6-beat 120 BPM storyboard, and a deterministic Chrome renderer composites the real screenshots into an obsidian kinetic film with a beat-locked soundtrack. Pure Node 22, zero npm dependencies, zero browser downloads.

```bash
node bin/openreel.mjs from-url https://cleanship.ackerman.works --format both
```

That one command boots (or reuses) a warm headless Chrome, captures 4 live plates, directs a storyboard, scores it with `sox`, renders `trailer-16x9.mp4` and `trailer-9x16.mp4` at 60fps and verifies both with `ffprobe`.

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

Then ask Antigravity, Claude Code, Codex, or Cursor: *"Use the openreel skill to make a launch trailer from https://my-app.com."*

## v2.0: `openreel from-url`

```bash
openreel from-url <url> [--format 16x9|9x16|both] [--out <dir>] [--bpm 120] [--accent #hex] [--keep-daemon]
```

| step | what happens |
|---|---|
| 1. daemon | Reuses the warm headless browser, or boots one (about 1 s) and stops it again at the end unless `--keep-daemon`. |
| 2. capture | Two isolated tabs in parallel: desktop 1440x900 @2x at scroll 0%, 35% and 70%, plus mobile 390x844 @3x. Each plate gets a JSON manifest. |
| 3. direct | Extracts brand, headline, subheadline, proof metrics (numbers, grades, prices), accent hex, features and the primary CTA, then writes `storyboard.json`. |
| 4. render | `templates/film.html` composites the real plates in browser and phone bezels with push, pan, tilt and pull camera moves, kinetic beat-locked type, a telemetry HUD and a CTA beat. |
| 5. score | `sox` one-shots: sub-bass hit on every cut, 8th-note hi-hats, risers into the hero reveal and the CTA, a low pad and a clean fade-out, all sample-locked to the 120 BPM grid. |
| 6. encode | H.264 `yuv420p` + AAC, `-movflags +faststart`. `ffprobe` checks codec, pixel format, 60fps, duration, audio and moov-before-mdat, then 3 QA keyframes are written. |

Output directory:

```
trailer-16x9.mp4  trailer-9x16.mp4  storyboard.json  facts.json  receipt.json
frame-1.jpg frame-2.jpg frame-3.jpg  plates/{hero,mid,proof,mobile}.png + .json  film.html
```

The CLI prints exact timings (capture ms, direct ms, render ms, total s), the output paths and an `ffprobe` receipt per file.

### Storyboard: 6 beats, 22 s at 120 BPM

| beat | shot | time (frame) | camera |
|---|---|---|---|
| 1 | title: headline slam | 0 to 2 s (f0) | push |
| 2 | hero plate, desktop 0% | 2 to 6 s (f120) | push |
| 3 | mid plate, desktop 35% | 6 to 10 s (f360) | pan |
| 4 | proof plate, desktop 70% | 10 to 14 s (f600) | tilt |
| 5 | mobile plate | 14 to 18 s (f840) | pull |
| 6 | CTA: wordmark, button, host | 18 to 22 s (f1080) | hold |

Headlines are 7 words or fewer, every cut lands on a beat and an exact frame, and the copy is scrubbed of em-dashes before it reaches the renderer.

### Fireworks AI director (`FIREWORKS_API_KEY`)

```bash
export FIREWORKS_API_KEY=fw_...
export FIREWORKS_MODEL=accounts/fireworks/models/llama-v3p3-70b-instruct   # optional, this is the default
openreel from-url https://my-app.com
```

With a key, `src/director.mjs` calls the OpenAI-compatible endpoint `https://api.fireworks.ai/inference/v1/chat/completions` with a strict `json_schema` response format and an 8 s timeout. The model writes copy and camera moves for the six fixed shots; OpenReel snaps them to the grid, clamps headlines to 7 words and strips dashes.

Without a key, or when the call fails or times out, the deterministic local director builds an equally tight storyboard from the extracted DOM: same input, same output, fully offline, $0.

### Warm headless daemon

```bash
openreel daemon start                 # boots local Chrome / Ardia / Brave headless, writes ~/.openreel/daemon.json (0600)
openreel daemon status                # pid, browser version, uptime, CDP endpoint (exit 3 when not running)
openreel daemon snapshot https://my-app.com --out hero.png --width 1440 --height 900 --scroll 0.4 [--scale 2] [--mobile]
openreel daemon stop                  # Browser.close, SIGKILL fallback, profile and state removed
```

- Browser detection only looks at what is installed (Google Chrome, Ardia, Brave, Chromium, Edge; override with `OPENREEL_CHROME`). OpenReel never downloads Chromium and never installs Playwright, Puppeteer or Remotion.
- Every capture opens its own browser context and target, captures, then closes and disposes it. With the daemon warm, the capture itself takes about 300 ms; the rest is the site's own load time.
- Without a running daemon, `snapshot` falls back to an ephemeral headless instance and cleans up its profile.
- Each PNG gets a manifest: `url`, `viewport`, `scrollY`, `timestamp`, `title`, `accentColor`, `sha256`, plus load and capture ms.
- State lives in `~/.openreel/` (override with `OPENREEL_HOME`). Stale pids are detected and cleared.

## Why

Launch videos come from two places today: a motion agency that takes three weeks, or an AI video model that morphs your UI into soup. OpenReel takes a third route. **Your trailer is a function of `t`.** You write a scene in HTML/CSS/SVG/Canvas, expose `window.__OPENREEL_RENDER__(t)`, and OpenReel steps a virtual clock through every frame, captures each frame losslessly and streams it straight into ffmpeg. Every frame is exact and every render is identical, with no morphing.

## How it works

```
 src/beats.mjs ──► audio.mjs ─ sox one-shots ─► sample-accurate mix ─► constant-gain −14 LUFS ─► WAV ─┐
      │                                                                                ├─► ffmpeg ─► .mp4
      └──────────► scene/index.html ◄─ CDP Runtime.evaluate(__OPENREEL_RENDER__(t)) ─┐ │
                                       CDP Page.captureScreenshot(png) ─► stdin pipe ┘─┘
```

- **`src/daemon.mjs`** keeps one warm headless Chrome-family process alive and captures through isolated CDP targets; `src/browser.mjs` finds the local binary.
- **`src/director.mjs`** runs the in-page DOM probe, extracts facts and writes the storyboard (Fireworks AI or local).
- **`src/from-url.mjs`** chains capture, direction, scoring, rendering of `templates/film.html`, `ffprobe` verification and keyframe export.
- **`src/renderer.mjs`** serves the scene directory on an ephemeral `http` server and launches headless Chrome (`--headless=new --remote-debugging-port=0`) at exactly 1920×1080 with DPR 1. It speaks raw CDP over Node's built-in `WebSocket`. For every frame `i` it calls `__OPENREEL_RENDER__(i / fps, i, fps)`, waits two rAFs, captures a PNG and writes it to `ffmpeg -f image2pipe -vcodec png -i pipe:0`. **No frame ever touches disk.**
- **`src/beats.mjs`** is the single source of truth: a 120 BPM grid (0.5 s beat = 30 frames, 16th = 0.125 s) and the cut sheet. The scene imports this exact file in the browser (served at `/__openreel_src/beats.mjs`), and the audio is built from it, so a cut and its hit can't drift apart.
- **`src/audio.mjs`** turns that cue sheet into sound: a kick, a 55→28 Hz sub-drop and a click on every cut, keystrokes on 16th notes, risers that stop 6 ms before a hit, an 8th-note hi-hat bed and a low pad. Every oscillator starts at full amplitude, with a 1 ms attack placed at sample `Math.round(t * 48000)`. Loudness is set with a constant gain plus a per-sample limiter (−14 LUFS) instead of dynamic loudnorm, so transients never shift. The mix goes out as PCM WAV, and AAC is encoded only once, when it is muxed into the MP4.
- **`src/sync.mjs`** checks the finished MP4. It decodes the real audio and frames and measures each hit's onset and peak around every cut, plus the luma jump across each cut frame. `tests/sync.test.mjs` fails if any hit is more than ±15 ms from its cut or any scene switch lands off its frame.
- **`src/nanobanana.mjs`** generates 2K stills through [`treg`](https://treg.to) with `gemini-nano-banana-3` (`thinkingLevel: minimal`, `imageSize`, `aspectRatio`, optional `background: "transparent"`). If your Google key is quota-limited (HTTP 429), it falls back to treg's paid Nano Banana Pro route automatically.
- **`src/timeline.mjs`** holds pure frame and timecode math, shared by everything.

## Install

Requirements: Node 22 or newer, a local Chrome-family browser (Google Chrome, Ardia, Brave, Chromium or Edge), `ffmpeg` and `sox` (`brew install ffmpeg sox`). No npm install step and no browser download. For asset generation you also need `treg`; for the AI director, a `FIREWORKS_API_KEY`.

```bash
git clone https://github.com/ackerman-works/openreel.git openreel && cd openreel
node bin/openreel.mjs --help        # or: npm link && openreel --help
```

Override binary paths with `OPENREEL_CHROME`, `OPENREEL_FFMPEG`, `OPENREEL_FFPROBE` and `OPENREEL_SOX`, and the daemon state directory with `OPENREEL_HOME`.

## CLI

```bash
# 1. Generate keyframe assets (≈ $0.03-0.09 per 2K image)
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
| 05 spec slams | 16 · 17 · 18 · 19 (f960-1140) | four cards, one every 2 beats, each on a kick and sub; riser 19.5 → 20 |
| 06 end card | 20.0 (f1200) → 24.0 | final impact, OPENREEL wordmark, tally pulse on every beat, fade from 23.0 |

## Tests

```bash
node --test                       # unit tests + beat-to-cut sync on out/*.mp4
OPENREEL_REQUIRE_SYNC=1 node --test   # fail (not skip) if the MP4s are missing
```

The tests cover timeline math, CLI parsing (including `from-url` and `daemon` flags), the audio cue plan (impacts on cuts, risers resolving on hits), the daemon state file (0600) and manifest, a live daemon lifecycle against a local fixture page (start, reuse, isolated snapshot, stop), DOM fact extraction, the deterministic director, the Fireworks payload builder and its fallbacks, MP4 faststart detection, the Nano Banana request builder, Antigravity skill paths in the docs, and a brand-hygiene scan (no em-dashes, no personal emails).

## License

MIT © Levi A / [Ackerman Works](https://ackerman.works) · [@LevisAckrmen](https://x.com/LevisAckrmen)
