import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

/* The real backend with demo data and a scripted model: no key, no internet. Build the app first. */
const port = 8124;
const python = ['../backend/.venv/Scripts/python.exe', '../backend/.venv/bin/python'].find((p) =>
  existsSync(p),
);
if (!python) throw new Error('Run "python start.py" once first: it creates the Python environment.');

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: 3,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: 'chrome',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `"${python.replace('../backend/', '')}" -m tests.e2e_server ${port}`,
    cwd: '../backend',
    url: `http://127.0.0.1:${port}/`,
    timeout: 60_000,
  },
});
