import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';
import type { AxeResults } from 'axe-core';

export { expect };
export const TOKEN = 'e2e-token';
/** A page that is already connected. Anything the browser reports as an error fails the test. */
export const test = base.extend<{ theme: string; signedIn: void }>({
  theme: ['light', { option: true }],
  signedIn: [
    async ({ page, theme, baseURL }, use) => {
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('console', (m) => m.text().startsWith('Policy:') && problems.push(m.text()));
      page.on('request', (r) => {
        if (!r.url().startsWith(baseURL!) && !/^(data|blob):/.test(r.url()))
          problems.push(`Request to ${r.url()}`);
      });
      await page.addInitScript(
        ([address, token, look]) => {
          document.addEventListener('securitypolicyviolation', (e) =>
            console.info(`Policy: ${e.violatedDirective} ${e.blockedURI}`),
          );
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
/** Fails when axe finds anything in what is on screen right now, open windows included. */
export async function clean(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(RULES).analyze();
  expect(words(violations)).toEqual([]);
}
export const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
export const words = (found: AxeResults['violations']) =>
  found.map((v) => `${v.impact} ${v.id}: ${v.nodes.slice(0, 5).map((n) => `${n.target.join(' ')} ${n.any[0]?.message ?? ''}`).join(' | ')}`); // prettier-ignore
