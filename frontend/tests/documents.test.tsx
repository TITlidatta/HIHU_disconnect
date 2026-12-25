import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect, it } from 'vitest';
import Ask, { markSpans } from '@/features/documents/Ask';
import Documents from '@/features/documents/Documents';
import Quality from '@/features/documents/Quality';
import { API, show, statusHandler } from './helpers';
import { server } from './setup';

const at = '2026-03-03T10:00:00Z';
const source = {
  number: 1,
  id: 7,
  name: 'plan.md',
  path: 'D:\\Work\\plan.md',
  folder: 'D:\\Work',
  place: '',
  modified: at,
  text: 'The window is Saturday night.',
  marks: [[14, 22]],
};
const answer = {
  id: 'a1',
  question: 'When?',
  at,
  found: true,
  claims: [
    { text: 'On **Saturday**.', source: 1 },
    { text: 'It is cheap.', source: null },
  ],
  sources: [source],
  clashes: ['x1'],
  why: 'Found by keyword.',
};

it('joins overlapping marks and keeps every letter', () => {
  const parts = markSpans('abcdefgh', [
    [4, 6],
    [1, 3],
    [2, 5],
  ]);
  expect(parts.map((p) => p.text).join('')).toBe('abcdefgh');
  expect(parts.filter((p) => p.on).map((p) => p.text)).toEqual(['bcdef']);
});

it('shows numbered sources, says what is unproven and opens the passage with the match marked', async () => {
  server.use(
    statusHandler(),
    http.get(`${API}/documents/answers`, () => HttpResponse.json({ items: [answer] })),
    http.get(`${API}/documents/passages/7`, () =>
      HttpResponse.json({
        parts: [
          { id: 6, text: 'Before. ' },
          { id: 7, text: source.text },
        ],
        chunk: 7,
        name: 'plan.md',
        path: source.path,
        parent: 'D:\\Work',
        modified: at,
        place: '',
      }),
    ),
  );
  const user = userEvent.setup();
  show(<Ask />);
  await user.click(await screen.findByRole('button', { name: 'Source 1' }));
  expect(screen.getByRole('article', { name: 'Source 1: plan.md' })).toHaveAttribute('data-on', 'true');
  expect(screen.getByText(/no matching text found/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Open the passage in plan.md' }));
  const dialog = await screen.findByRole('dialog', { name: 'plan.md' });
  expect(await within(dialog).findByText('Saturday', { selector: 'mark' })).toBeVisible();
});

it('says plainly when nothing was found, and keeps the question when the model fails', async () => {
  const items: unknown[] = [];
  let works = false;
  server.use(
    statusHandler(),
    http.get(`${API}/documents/answers`, () => HttpResponse.json({ items })),
    http.post(`${API}/documents/ask`, () => {
      if (!works)
        return HttpResponse.json(
          { error: { code: 'no_model', message: 'None of the models could answer.', hint: 'Try again.' } },
          { status: 400 },
        );
      const a = {
        ...answer,
        id: 'a2',
        question: 'Zebras?',
        found: false,
        claims: [],
        sources: [],
        clashes: [],
        why: 'No match.',
      };
      items.unshift(a);
      return HttpResponse.json(a);
    }),
  );
  const user = userEvent.setup();
  show(<Ask />);
  await user.type(await screen.findByLabelText('Ask about your documents'), 'Zebras?{Enter}');
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.getByLabelText('Ask about your documents')).toHaveValue('Zebras?');
  works = true;
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('I could not find this in your documents')).toBeVisible();
});

it('repairs a damaged index and says why a file could not be read', async () => {
  let sent: unknown;
  server.use(
    statusHandler(),
    http.get(`${API}/documents`, () =>
      HttpResponse.json({
        folders: [{ path: 'D:\\Work', status: 'ready', done: 3, total: 3, files: 3, damaged: true, note: 'Indexing was interrupted. It went on from file 1 of 3.', at }],
        not_indexed: [], failed: [{ path: 'D:\\Work\\old.pdf', name: 'old.pdf', error: 'scanned image, no text' }],
        last: { looked: 3, changed: 1, skipped: 2, failed: 1 }, meaning: '', revision: 1,
      })), // prettier-ignore
    http.post(`${API}/documents/index`, async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json({ job: 1 });
    }),
  );
  const user = userEvent.setup();
  show(<Documents />);
  expect(await screen.findByText(/went on from file 1 of 3/)).toBeVisible();
  expect(screen.getByText(/scanned image, no text/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Repair index' }));
  expect(sent).toEqual({ folder: 'D:\\Work', repair: true });
});

it('shows both sides of a contradiction and leaves the decision to the user', async () => {
  let choice = '';
  const side = (quote: string, name: string, modified: string) => ({
    quote,
    name,
    path: name,
    modified,
    chunk: 1,
  });
  server.use(
    statusHandler(),
    http.get(`${API}/documents/contradictions`, () =>
      HttpResponse.json({ items: [{ id: 'x1', topic: 'Budget', a: side('$1.4M', 'v3.xlsx', at), b: side('$1.2M', 'draft.docx', '2026-01-12T00:00:00Z'), choice, at }] })),
    http.put(`${API}/documents/contradictions/x1`, async ({ request }) => {
      choice = ((await request.json()) as { choice: string }).choice;
      return HttpResponse.json({ ok: true });
    }),
    http.get(`${API}/documents/quality`, () => HttpResponse.json({ questions: [], runs: [] })),
  ); // prettier-ignore
  const user = userEvent.setup();
  show(<Quality />);
  expect(await screen.findByText('$1.4M')).toBeVisible();
  expect(screen.getByText('$1.2M')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Mark B as correct' }));
  expect(await screen.findByText('Marked as correct')).toBeVisible();
});
