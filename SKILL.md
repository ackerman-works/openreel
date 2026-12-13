---
name: openreel
description: Make a cinematic, deterministic 60fps product launch video for an app with OpenReel (works with Antigravity, Claude Code, Codex, and Cursor). One command (`openreel from-url <url>`) turns a live URL into 16:9 and 9:16 trailers through a warm headless browser daemon and a Fireworks AI or zero-API local director. For custom films it generates Nano Banana 3 keyframes, writes an HTML/CSS scene driven by a virtual clock, scores it with beat-synced procedural audio and renders an MP4 through headless Chrome and ffmpeg. Use when asked for a launch video, product trailer, teaser, demo reel or "an OpenCode/Linear-style launch video" for an app.
---

# OpenReel: launch videos as code

You produce a launch trailer as a **folder of code**: `index.html` (scene) + `timeline.json` + a cut sheet on the 120 BPM grid in `src/beats.mjs` + `assets/`. Then you render it with the OpenReel CLI. Built for **Antigravity**, **Claude Code**, **Codex**, **Cursor**, or any agent with a shell.

## Quick Start

Install this skill into your coding agent:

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

## Fastest path: a trailer from a live URL (v2.0)

```bash
node <openreel>/bin/openreel.mjs from-url https://the-app.com --format both --out out/the-app
```

- Boots or reuses the warm headless daemon, captures 4 live plates (desktop 0%, 35%, 70%, mobile 390x844), writes `storyboard.json`, scores a 120 BPM soundtrack with `sox`, renders `trailer-16x9.mp4` and `trailer-9x16.mp4` at 60fps and verifies them with `ffprobe`.
- If `FIREWORKS_API_KEY` is set, the Fireworks AI director writes the copy (`FIREWORKS_MODEL` overrides the default `accounts/fireworks/models/llama-v3p3-70b-instruct`, 8 s timeout). Otherwise the deterministic local director runs offline at $0. Both produce 6 beats, 22 s, headlines of 7 words or fewer, zero em-dashes.
- Flags: `--format 16x9|9x16|both`, `--out <dir>`, `--bpm 120` (110 to 146), `--accent #hex` to override the detected brand color, `--keep-daemon` to leave the browser warm for the next run.
- Always open `frame-1.jpg`, `frame-2.jpg` and `frame-3.jpg` in the output directory and check for clipped type, blank frames and that the real product UI is visible before you share the MP4.
- Edit `storyboard.json` headlines and re-render with `openreel render <out>/film.html` style workflows only if the user asks for copy changes; otherwise rerun `from-url`.

Daemon commands for quick live screenshots:

```bash
openreel daemon start
openreel daemon snapshot https://the-app.com --out /tmp/hero.png --width 1440 --height 900 --scroll 0.4
openreel daemon status
openreel daemon stop      # always stop it when you are done so no headless Chrome is left running
```

OpenReel never downloads browsers or npm packages. It uses the local Chrome, Ardia, Brave or Chromium (`OPENREEL_CHROME` to override).

## Requirements

Node 22 or newer, a local Chrome-family browser, `ffmpeg`, `sox`, and `treg` for image generation (custom films only). The CLI is `node <openreel>/bin/openreel.mjs` (or `openreel` once linked).

## Custom film workflow

1. **Pin the story in six beats** (≈24s). Use this shape:
   cold open hook (0-4) → staccato problem cuts on 4, 5 and 6 → hero asset reveal (8-12) → the product actually working (12-16) → four spec slams, one every 2 beats (16, 17, 18, 19) → end card (20-24). At 120 BPM every cut is on a downbeat or a half-bar.
   Write real copy about the user's product. Use specific numbers and verbs, never filler.
2. **Copy the template:** `cp -r examples/openreel-launch scenes/<app>`, then add a cut sheet to `src/beats.mjs` built only from `at(bar, beat, sixteenth)`. Don't write free-floating decimals. The scene imports that file, and the audio is built from it.
3. **Generate at most 2-3 assets** (each costs about $0.03-0.09):
   ```bash
   openreel asset --prompt "<backdrop, no text>" --size 2K --aspect 16:9 --out scenes/<app>/assets/backdrop.png
   openreel asset --prompt "<hero object, isolated>" --size 2K --aspect 1:1 --transparent --out scenes/<app>/assets/hero.png
   ```
   Prompt for photographic materials and light (anodized, matte, rim light, macro), with "zero text, zero logos". Never ask the model for UI or typography. Build those in HTML so they stay crisp.
   If the image comes back on solid black without alpha, key it: `ffmpeg -i in.png -vf "format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='clip((max(max(r(X,Y),g(X,Y)),b(X,Y))-7)*14,0,255)'" out.png`.
4. **Write the scene.** `window.__OPENREEL_RENDER__(t, frame, fps)` must set every animated property from `t` alone. Don't use CSS transitions, keyframes, timers or `Math.random`. Use the helpers pattern from the example: `prog`, `outCubic`, `spring`, and a seeded `hash(frame)` for glitch and grain. Fit display type to a measured width inside `__OPENREEL_READY__` so it never clips. Switch beats with `display`, not `visibility`.
5. **QA before the full render.** This step is mandatory:
   ```bash
   openreel render scenes/<app> --preview-frames 2.4,6.2,9.5,14.5,18.4,22.5 --preview-out /tmp/qa-%d.png
   ```
   Open every PNG. Fix clipped or overlapping type, low contrast, muddy assets and elements leaking between beats, then preview again.
6. **Render both masters:** `openreel render scenes/<app> --out out/<app>-launch.mp4`, then `openreel render scenes/<app> --aspect 9:16 --out out/<app>-9x16.mp4` for a TikTok/Reels/Shorts cut (branch the layout on `innerHeight > innerWidth`). 24s at 60fps is 1440 frames and takes a few minutes. Check the result with `ffprobe`, then run `node --test`: `tests/sync.test.mjs` fails if any cut's audio hit is more than ±15 ms from its video cut, or if a scene appears after its cut frame. Aim for 4-12 MB so it shares easily on X. Raise `--crf` (20-23) if the file is bigger than that.

## Design rules that make it look like a keynote

- One dark base, one bright neutral, one accent, one tiny alert color. Display type at 860-900 weight with −0.05em tracking. Use monospace for HUD, code and specs.
- Cut hard on the beat. Spring ease-outs for entrances, never linear. Hold 0.3s or more for the eye to land.
- A persistent viewfinder HUD (corner ticks, SMPTE timecode, beat label) gives the whole piece one camera.
- Real product numbers in the demo beat, animated by the same code shown on screen.
