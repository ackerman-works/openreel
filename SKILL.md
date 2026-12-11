---
name: openreel
description: Make a cinematic, deterministic 60fps product launch video for an app with OpenReel. It generates Nano Banana 3 keyframes, writes an HTML/CSS scene driven by a virtual clock, scores it with beat-synced procedural audio and renders an MP4 through headless Chrome and ffmpeg. Use when asked for a launch video, product trailer, teaser, demo reel or "an OpenCode/Linear-style launch video" for an app.
---

# OpenReel: launch videos as code

You produce a launch trailer as a **folder of code**: `index.html` (scene) + `timeline.json` (cut sheet and audio cues) + `assets/`. Then you render it with the OpenReel CLI. It works with Claude Code, Codex, Antigravity or any agent with a shell.

## Requirements

Node ≥ 22, Google Chrome, `ffmpeg`, `sox`, and `treg` for image generation. The CLI is `node <openreel>/bin/openreel.mjs` (or `openreel` once linked).

## Workflow

1. **Pin the story in six beats** (≈24s). Use this shape:
   cold open hook (0–3.5) → contrast/staccato problem cuts (3.5–7) → hero asset reveal (7–11.8) → the product actually working (11.8–17.2) → 3–4 rapid spec slams at 0.9s each (17.2–20.8) → end card (20.8–24).
   Write real copy about the user's product. Use specific numbers and verbs, never filler.
2. **Copy the template:** `cp -r examples/openreel-launch scenes/<app>` and edit `timeline.json` first. Every beat boundary needs a matching `audio.impacts` entry, and each riser `[a, b]` must end exactly on an impact.
3. **Generate at most 2–3 assets** (each costs about $0.03–0.09):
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
6. **Render:** `openreel render scenes/<app> --out out/<app>-launch.mp4`. 24s at 60fps is 1440 frames and takes a few minutes. Check the result with `ffprobe`. Aim for 4–12 MB so it shares easily on X. Raise `--crf` (20–23) if the file is bigger than that.

## Design rules that make it look like a keynote

- One dark base, one bright neutral, one accent, one tiny alert color. Display type at 860–900 weight with −0.05em tracking. Use monospace for HUD, code and specs.
- Cut hard on the beat. Spring ease-outs for entrances, never linear. Hold 0.3s or more for the eye to land.
- A persistent viewfinder HUD (corner ticks, SMPTE timecode, beat label) gives the whole piece one camera.
- Real product numbers in the demo beat, animated by the same code shown on screen.
