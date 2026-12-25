import { test as plain } from '@playwright/test';
import { clean, expect, test, TOKEN } from './helpers';

plain(
  'connects only with the right token, and keeps the token out of the address',
  async ({ page, baseURL }) => {
    await page.goto('/tasks');
    await page.getByLabel(/Backend address/).fill(new URL(baseURL!).host);
    await page.getByLabel(/^Access token/).fill('wrong');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alert').first()).toContainText(/token/i);
    await clean(page);
    await page.getByLabel(/^Access token/).fill(TOKEN);
    await page.getByRole('button', { name: 'Connect' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();
    expect(page.url()).not.toContain(TOKEN);
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(TOKEN);
  },
);

test('adds a task and finds it again with the keyboard alone', async ({ page }) => {
  await page.goto('/chat');
  await expect(page.getByRole('heading', { name: /Meera/ })).toBeVisible();
  await page.locator('main').press('g');
  await page.keyboard.press('t');
  await expect(page).toHaveURL(/\/tasks/);
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('combobox', { name: 'Ask or search' })).toBeFocused();
  await page.keyboard.type('new task');
  await clean(page);
  await page.keyboard.press('Enter');
  const title = page.getByRole('complementary', { name: 'New task' }).getByLabel(/^Title/);
  await expect(title).toBeFocused();
  await page.keyboard.type('Water the balcony plants');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Task saved')).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('combobox', { name: 'Ask or search' })).toBeFocused();
  await page.keyboard.type('balcony');
  await expect(page.getByRole('option', { name: 'Water the balcony plants' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel(/^Title/)).toHaveValue('Water the balcony plants');
  await page.keyboard.press('Escape');
  await expect(page.getByLabel(/^Title/)).toHaveCount(0);
  // Opened from its row, closing brings the keyboard back to the row.
  const row = page.getByRole('button', { name: 'Water the balcony plants', exact: true });
  await row.press('Enter');
  await expect(page.getByLabel(/^Title/)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
});

test('every place Tab stops at can be seen', async ({ page }) => {
  await page.goto('/tasks');
  await expect(page.getByRole('table')).toBeVisible();
  const seen = new Set<string>();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const s = getComputedStyle(el);
      const around = getComputedStyle(el.parentElement!);
      const marked = s.outlineStyle !== 'none' || s.boxShadow !== 'none' || around.outlineStyle !== 'none' || around.boxShadow !== 'none';
      const box = el.getBoundingClientRect();
      return { name: `${el.tagName} ${el.getAttribute('aria-label') ?? el.textContent?.slice(0, 30)}`, ok: el === document.body || (marked && box.width > 0) };
    }); // prettier-ignore
    seen.add(at.name);
    expect(at.ok, `${at.name} shows no focus`).toBe(true);
  }
  expect(seen.size).toBeGreaterThan(25);
});

test('chat answers, does what was asked, and links to the result', async ({ page }) => {
  await page.goto('/chat');
  await page.getByLabel('Message', { exact: true }).fill('Add a task to check the rollback plan');
  await page.keyboard.press('Enter');
  const reply = page.getByRole('article');
  await expect(reply.getByText('I added the task.')).toBeVisible();
  await expect(reply.getByText('Done')).toBeVisible();
  await clean(page);
  await reply.getByRole('link').first().click();
  await expect(page.getByLabel(/^Title/)).toHaveValue('Check the rollback plan');
});

test('asks before deleting, soon, and Deny keeps the task', async ({ page }) => {
  await page.goto('/chat');
  await page.getByLabel('Message', { exact: true }).fill('Please delete the first task');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Needs your OK')).toBeVisible();
  const ask = page.getByRole('dialog');
  await expect(ask).toBeVisible({ timeout: 3000 });
  await expect(ask.getByRole('button', { name: 'Deny' })).toBeFocused();
  await clean(page);
  await page.keyboard.press('Enter');
  await expect(ask).toHaveCount(0);
  await expect(page.getByRole('article').getByText('Denied')).toBeVisible();
  await page.goto('/audit');
  await expect(page.getByRole('gridcell', { name: 'Denied by you' })).toBeVisible();
});

test('the ask box says who got the request', async ({ page }) => {
  await page.goto('/ask');
  await page.getByLabel('Ask anything').fill('Sort out my week');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Who got the request' })).toContainText(
    'Sent to 2 assistants',
  );
  await expect(page.getByRole('article')).toHaveCount(2);
  await clean(page);
});

test('builds a workflow with the mouse: add, pull, link, undo, save, run', async ({ page }) => {
  await page.goto('/workflows');
  await page.getByRole('button', { name: 'New workflow' }).click();
  await page.getByLabel(/^Name/).fill('Morning note');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Morning note' })).toBeVisible();
  await page.getByRole('button', { name: 'Action', exact: true }).click();
  const step = page.locator('[data-step]').nth(1);
  await expect(step).toBeVisible();
  await page.getByLabel('Action', { exact: true }).selectOption('create_note');
  await page.getByLabel('Title', { exact: true }).fill('Morning note');
  await page.getByLabel('Body', { exact: true }).fill('Water, coffee, plan.');

  // Pull the card, then take the move back.
  const card = step.getByRole('button').first();
  const from = (await card.boundingBox())!;
  await page.mouse.move(from.x + 60, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(from.x + 140, from.y + 100, { steps: 6 });
  await page.mouse.up();
  const moved = (await card.boundingBox())!;
  expect([moved.x - from.x, moved.y - from.y].every((d) => d > 50)).toBe(true);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => Math.round((await card.boundingBox())!.y)).toBe(Math.round(from.y));

  // Link the two steps: remove a link that is already there, then pull a new one from the circle.
  const links = page.getByRole('button', { name: /^Remove the link/ });
  await page.locator('[data-step]').first().getByRole('button').first().click();
  if (await links.count()) await links.first().click();
  await expect(page.getByText('No links yet.')).toBeVisible();
  const dot = (await page.locator('[data-step]').first().locator('[data-port]').boundingBox())!;
  const to = (await card.boundingBox())!;
  await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 30, to.y + 30, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByText('No links yet.')).toHaveCount(0);
  await expect(page.getByRole('status', { name: 'Problems' })).toHaveCount(0);
  await clean(page);

  await page.getByRole('button', { name: 'Save version' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Version 2 saved')).toBeVisible();
  await page.reload();
  await expect(page.locator('[data-step]')).toHaveCount(2);
});

test('the report explains next quarter and moves with the budget', async ({ page }) => {
  await page.goto('/usage/report');
  await expect(page.getByRole('heading', { name: /^Next quarter/ })).toBeVisible();
  const slider = page.getByRole('slider', { name: 'Monthly budget in dollars' });
  await slider.focus();
  await page.keyboard.press('Home');
  await expect(page.getByText(/go over|over budget/).first()).toBeVisible();
});

test('shows ? help and carries on after the backend was away', async ({ page, context }) => {
  await page.goto('/tasks');
  await expect(page.getByRole('table')).toBeVisible();
  await page.locator('main').press('?');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await clean(page);
  await page.keyboard.press('Escape');
  await context.setOffline(true);
  await page.getByRole('button', { name: /127\.0\.0\.1/ }).click();
  await page.getByRole('button', { name: 'Retry' }).last().click();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: /Reconnecting|Not reachable/ })
      .first(),
  ).toBeAttached();
  await expect(page.getByRole('table')).toBeVisible(); // what was loaded stays readable
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Retry' }).last().click();
  await expect(page.getByRole('status').filter({ hasText: 'Connected' }).first()).toBeAttached();
});
