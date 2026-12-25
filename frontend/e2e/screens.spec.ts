import AxeBuilder from '@axe-core/playwright';
import { expect, RULES, test, words } from './helpers';

const paths = [
  '/chat', '/ask', '/tasks', '/tasks/new', '/notes', '/calendar/week', '/calendar/month', '/calendar/day', '/jobs', '/jobs/schedule', '/files',
  '/documents', '/documents/ask', '/documents/quality', '/runs', '/workflows', '/assistants', '/assistants/meetings', '/assistants/present',
  '/approvals', '/rules', '/audit', '/privacy', '/memory', '/usage', '/usage/report', '/quality', '/models', '/settings', '/nowhere',
]; // prettier-ignore

for (const path of paths)
  test(`${path} has no accessibility problems in any theme`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.locator('[aria-label="Loading"]')).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    const all = new AxeBuilder({ page }).withTags(RULES);
    const found: Record<string, string[]> = { light: words((await all.analyze()).violations) };
    // A theme only changes colours, so the other two need only the contrast check.
    for (const theme of ['dark', 'contrast']) {
      await page.evaluate((t) => (document.documentElement.dataset['theme'] = t), theme);
      found[theme] = words(
        (await new AxeBuilder({ page }).withRules(['color-contrast']).analyze()).violations,
      );
    }
    expect(found).toEqual({ light: [], dark: [], contrast: [] });
  });
