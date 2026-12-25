import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './helpers';

const paths = [
  '/chat', '/ask', '/tasks', '/tasks/new', '/notes', '/calendar/week', '/calendar/month', '/calendar/day', '/jobs', '/jobs/schedule', '/files',
  '/documents', '/documents/ask', '/documents/quality', '/runs', '/workflows', '/assistants', '/assistants/meetings', '/assistants/present',
  '/approvals', '/rules', '/audit', '/privacy', '/memory', '/usage', '/usage/report', '/quality', '/models', '/settings', '/nowhere',
]; // prettier-ignore

for (const theme of ['light', 'dark', 'contrast'])
  test.describe(theme, () => {
    test.use({ theme });
    for (const path of paths)
      test(`${path} has no accessibility problems`, async ({ page }) => {
        await page.goto(path);
        await expect(page.getByRole('main')).toBeVisible();
        await expect(page.locator('[aria-label="Loading"]')).toHaveCount(0);
        await page.waitForLoadState('networkidle');
        const { violations } = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
          .analyze();
        const found = violations.map((v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${n.any[0]?.message ?? ''}`).slice(0, 4).join(' | ')}`); // prettier-ignore
        expect(found).toEqual([]);
      });
  });
