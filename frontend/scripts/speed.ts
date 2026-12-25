/* Measures the built app in a fresh browser each time, with a slower processor. Needs a running backend.
   node --experimental-strip-types scripts/speed.ts <address> <token> */
import { chromium } from '@playwright/test';

const [address, token] = process.argv.slice(2) as [string, string];
const browser = await chromium.launch({ channel: 'chrome' });
const middle = (x: number[]) => x.sort((a, b) => a - b)[Math.floor(x.length / 2)]!;
for (const path of ['/chat', '/tasks', '/calendar/week', '/usage/report', '/audit']) {
  const runs: { lcp: number; cls: number; ms: number }[] = [];
  for (let i = 0; i < 3; i++) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.addInitScript(
      ([a, t]) => {
        localStorage.setItem('lumi.address', a!);
        sessionStorage.setItem('lumi.token', t!);
        const seen = { lcp: 0, cls: 0 };
        Object.assign(window, { seen });
        new PerformanceObserver((l) => l.getEntries().forEach((e) => (seen.lcp = e.startTime))).observe({
          type: 'largest-contentful-paint',
          buffered: true,
        });
        new PerformanceObserver((l) =>
          (l.getEntries() as (PerformanceEntry & { value: number })[]).forEach((e) => (seen.cls += e.value)),
        ).observe({ type: 'layout-shift', buffered: true });
      },
      [address, token],
    );
    await page.goto(`http://${address}${path}`);
    await page.waitForLoadState('networkidle');
    await page.waitForFunction(() => (window as unknown as { seen: { lcp: number } }).seen.lcp > 0);
    const seen = await page.evaluate(
      () => (window as unknown as { seen: { lcp: number; cls: number } }).seen,
    );
    // How long one key press blocks the page: open the palette and type.
    const ms = await page.evaluate(
      () =>
        new Promise<number>((done) => {
          const start = performance.now();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
          requestAnimationFrame(() => setTimeout(() => done(performance.now() - start)));
        }),
    );
    runs.push({ ...seen, ms });
    await context.close();
  }
  process.stdout.write(
    `${path.padEnd(16)} largest paint ${middle(runs.map((r) => r.lcp)).toFixed(0)} ms · layout shift ${middle(runs.map((r) => r.cls)).toFixed(3)} · Ctrl K drawn in ${middle(runs.map((r) => r.ms)).toFixed(0)} ms\n`,
  );
}
await browser.close();
