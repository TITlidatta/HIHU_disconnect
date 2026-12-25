/* Takes a picture of screens for review. Needs a running backend.
   node scripts/shots.ts <out folder> <address> <token> [theme] /path /path ... */
import { chromium } from '@playwright/test';

const [out, address, token, theme, ...paths] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  ...string[],
];
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const problems: string[] = [];
page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
page.on('pageerror', (e) => problems.push(e.message));
await page.addInitScript(
  ([a, t, th]) => {
    localStorage.setItem('lumi.address', a!);
    localStorage.setItem('lumi.token', t!);
    sessionStorage.setItem('lumi.token', t!);
    localStorage.setItem('lumi.theme', th!);
  },
  [address, token, theme],
);
for (const path of paths) {
  await page.goto(`http://${address}${path}`);
  await page.waitForTimeout(700);
  await page
    .locator('[aria-label="Loading"]')
    .first()
    .waitFor({ state: 'detached', timeout: 10_000 })
    .catch(() => problems.push(`${path} is still loading`));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/${path.replace(/[^a-z0-9]+/gi, '_') || 'home'}.png` });
}
process.stdout.write(problems.length ? problems.join('\n') : 'no console errors\n');
await browser.close();
