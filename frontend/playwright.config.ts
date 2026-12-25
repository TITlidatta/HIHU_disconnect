import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

/* The real backend with demo data and a scripted model: no key, no internet. Build the app first. */
const python = ['../backend/.venv/Scripts/python.exe', '../backend/.venv/bin/python'].find((p) =>
  existsSync(p),
);
if (!python) throw new Error('Run "python start.py" once first: it creates the Python environment.');

/* A question for approval opens on every connected page. So the flows, which change data, have their own backend. */
const backend = (port: number) => ({
  command: `"${python.replace('../backend/', '')}" -m tests.e2e_server ${port}`,
  cwd: '../backend',
  url: `http://127.0.0.1:${port}/`,
  timeout: 60_000,
});
const at = (port: number) => ({ baseURL: `http://127.0.0.1:${port}` });

export default defineConfig({
  testDir: 'e2e',
  workers: 3,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    channel: 'chrome',
    viewport: { width: 1440, height: 900 },
    contextOptions: { reducedMotion: 'reduce' },
  },
  projects: [
    { name: 'flows', testMatch: 'flows.spec.ts', use: at(8124) },
    { name: 'screens', testMatch: 'screens.spec.ts', fullyParallel: true, use: at(8125) },
  ],
  webServer: [backend(8124), backend(8125)],
});
