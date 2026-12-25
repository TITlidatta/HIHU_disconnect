import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';
import type { Note } from '@/features/notes/api';
import Notes from '@/features/notes/Notes';
import { combineTasks } from '@/features/tasks/TaskPanel';
import { merge3 } from '@/lib/merge';
import { pagesFor, visibleRange } from '@/lib/window';
import { diffRows } from '@/ui/Diff';
import { cleanMarkdown } from '@/ui/Markdown';
import { WindowedList } from '@/ui/WindowedList';
import { API, show, statusHandler } from './helpers';
import { server } from './setup';

describe('three-way merge', () => {
  const base = 'Window: 22:00\nFreeze at 21:30\nRollback: old';
  it('takes both changes when they do not touch', () => {
    const m = merge3(base, base.replace('old', 'mine'), base.replace('22:00', '23:00'));
    expect(m.text).toBe('Window: 23:00\nFreeze at 21:30\nRollback: mine');
    expect(m.checks).toBe(0);
  });
  it('keeps both texts and asks to check when they overlap', () => {
    const m = merge3(base, base.replace('old', 'mine'), base.replace('old', 'theirs'));
    expect(m.checks).toBe(1);
    expect(m.text).toContain('Rollback: mine\nRollback: theirs');
  });
  it('handles same edits, inserts and empty text', () => {
    expect(merge3(base, 'x', 'x')).toMatchObject({ text: 'x', checks: 0 });
    expect(merge3('a\nb', 'a\nm\nb', 'a\nb\nt').text).toBe('a\nm\nb\nt');
    expect(merge3('', 'mine', '').text).toBe('mine');
  });
  it('merges tasks field by field', () => {
    const t = { title: 'A', notes: '', project: 'Alpha', priority: 'low' as const, due_at: null };
    const r = combineTasks(t, { ...t, title: 'B' }, { ...t, priority: 'high' });
    expect(r.merged).toEqual({ ...t, title: 'B', priority: 'high' });
    expect(r.checks).toBe(0);
  });
});

it('pairs changed lines and counts them', () => {
  const d = diffRows('one\ntwo\nfour', 'one\n2\nthree\nfour');
  expect(d.rows.map((r) => r.kind)).toEqual(['same', 'edit', 'add', 'same']);
  expect([d.added, d.removed]).toEqual([2, 1]);
});

it('strips tags from text but shows them inside code', () => {
  expect(cleanMarkdown('Hi <img src=x onerror=alert(1)><script>alert(1)</script>there')).toBe('Hi there');
  expect(cleanMarkdown('`<b>` and a < b')).toContain('`<b>`');
});

describe('windowed list', () => {
  it('asks for the right rows and pages', () => {
    expect(visibleRange(5000, 500, 50, 10_000)).toEqual({ first: 90, last: 120 });
    expect(pagesFor(90, 120, 50)).toEqual([
      { page: 2, from: 40, to: 50 },
      { page: 3, from: 0, to: 20 },
    ]);
  });
  it('draws a small part of 10,000 rows, and End reaches the last one', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); // prettier-ignore
    const started = performance.now();
    render(
      <WindowedList
        label="Big"
        total={10_000}
        rowHeight={40}
        pageSize={100}
        Page={({ page, from, to, rowProps }) =>
          Array.from({ length: to - from }, (_, k) => (
            <div key={k + from} {...rowProps(from + k)}>
              Row {(page - 1) * 100 + from + k + 1}
            </div>
          ))
        }
      />,
    );
    expect(screen.getAllByRole('row').length).toBeLessThan(40);
    const row = screen.getAllByRole('row')[0]!;
    act(() => row.focus());
    fireEvent.keyDown(row, { key: 'End' });
    expect(screen.getByText('Row 10000')).toBeInTheDocument();
    expect(screen.getAllByRole('row').length).toBeLessThan(60);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

it('a save that fails is kept, retried, and a lost race can be combined', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); // prettier-ignore
  const note: Note = {
    id: 'n1',
    title: 'Plan',
    body: 'Window 22:00\nmiddle\nRollback',
    project: '',
    tags: [],
    pinned: false,
    version: 7,
    versions: 7,
    updated_at: '2026-03-03T15:40:00Z',
    deleted_at: null,
  };
  let stored = { ...note, body: 'Window 23:00\nmiddle\nRollback', version: 8 };
  const keys: string[] = [];
  let calls = 0;
  server.use(
    statusHandler(),
    http.get(`${API}/notes`, () =>
      HttpResponse.json({
        items: [],
        total: 0,
        page: 1,
        size: 50,
        counts: { all: 1, pinned: 0, trash: 0 },
        revision: 0,
      }),
    ),
    http.get(`${API}/notes/n1`, () => HttpResponse.json(calls ? stored : note)),
    http.put(`${API}/notes/n1`, async ({ request }) => {
      calls++;
      keys.push(request.headers.get('idempotency-key')!);
      if (calls === 1) return HttpResponse.error();
      const body = (await request.json()) as Note;
      if (body.version !== stored.version)
        return HttpResponse.json(
          { error: { code: 'conflict', message: '', hint: '', current: stored } },
          { status: 409 },
        );
      stored = { ...stored, ...body, version: 9 };
      return HttpResponse.json(stored);
    }),
  );
  const user = userEvent.setup();
  show(
    <Routes>
      <Route path="/notes/:id" element={<Notes />} />
    </Routes>,
    '/notes/n1',
  );
  await user.type(await screen.findByLabelText('Note text'), ' first');
  expect(await screen.findByText('Retrying 2 of 3', undefined, { timeout: 4000 })).toBeVisible();
  expect(
    await screen.findByRole('dialog', { name: /changed somewhere else/ }, { timeout: 4000 }),
  ).toBeVisible();
  // The retry carried the same key, so the backend can never store it twice.
  expect(keys[0]).toBe(keys[1]);
  await user.click(screen.getByRole('button', { name: 'Combine' }));
  await waitFor(() => expect(stored.body).toBe('Window 23:00\nmiddle\nRollback first'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}, 15_000);
