import { test as base, expect } from '@playwright/test';

export { expect };
export const TOKEN = 'e2e-token';
/** A page that is already connected. Anything the browser reports as an error fails the test. */
export const test = base.extend<{ theme: string; signedIn: void }>({
  theme: ['light', { option: true }],
  signedIn: [
    async ({ page, theme, baseURL }, use) => {
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('request', (r) => {
        if (!r.url().startsWith(baseURL!) && !/^(data|blob):/.test(r.url()))
          problems.push(`Request to ${r.url()}`);
      });
      await page.addInitScript(
        ([address, token, look]) => {
          localStorage.setItem('lumi.address', address!);
          localStorage.setItem('lumi.theme', look!);
          sessionStorage.setItem('lumi.token', token!);
        },
        [new URL(baseURL!).host, TOKEN, theme],
      );
      await use();
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
