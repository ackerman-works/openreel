// Local Chrome-family browser detection. OpenReel never downloads a browser:
// it reuses whatever Chromium build is already installed on the machine.
import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';

/** Candidate binaries in preference order, per platform. */
export function browserCandidates(os = platform(), home = homedir()) {
  if (os === 'darwin') {
    const apps = [
      'Google Chrome.app/Contents/MacOS/Google Chrome',
      'Ardia.app/Contents/MacOS/Ardia',
      'Brave Browser.app/Contents/MacOS/Brave Browser',
      'Chromium.app/Contents/MacOS/Chromium',
      'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      'Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    ];
    return [...apps.map((a) => join('/Applications', a)), ...apps.map((a) => join(home, 'Applications', a))];
  }
  if (os === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
    return roots.flatMap((r) => [
      join(r, 'Google/Chrome/Application/chrome.exe'),
      join(r, 'BraveSoftware/Brave-Browser/Application/brave.exe'),
      join(r, 'Microsoft/Edge/Application/msedge.exe'),
    ]);
  }
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/usr/bin/brave-browser', '/snap/bin/chromium', '/usr/bin/microsoft-edge'];
}

/** First installed browser, honoring OPENREEL_CHROME. Returns null when none is found. */
export function findBrowser({ env = process.env, exists = existsSync, candidates = browserCandidates() } = {}) {
  if (env.OPENREEL_CHROME) return env.OPENREEL_CHROME;
  return candidates.find((c) => exists(c)) ?? null;
}
