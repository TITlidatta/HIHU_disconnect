import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { Route, Routes } from 'react-router';
import type { Occurrence } from '@/features/calendar/api';
import Calendar from '@/features/calendar/Calendar';
import { timeWords } from '@/features/calendar/EventBlock';
import { placeBars, placeDay } from '@/features/calendar/layout';
import { fromKey, repeatKey, repeatLabel } from '@/features/calendar/repeat';
import Files from '@/features/files/Files';
import { weekDays } from '@/lib/datetime';
import { API, show, statusHandler } from './helpers';
import { server } from './setup';

const IST = 'Asia/Kolkata';
const make = (title: string, start: string, end: string, over: Partial<Occurrence> = {}): Occurrence => ({
  event_id: title, day: start.slice(0, 10), title, start: `${start}:00Z`, end: `${end}:00Z`, start_local: start, end_local: end, tz: 'UTC', end_tz: 'UTC',
  all_day: false, repeats: false, exception: null, project: '', location: '', people: [], version: 1, clashes: [], ...over,
}); // prettier-ignore

describe('layout', () => {
  it('shares the width between events that overlap, and only those', () => {
    const p = placeDay(
      [
        make('A', '2026-03-03T04:30', '2026-03-03T05:30'),
        make('B', '2026-03-03T04:45', '2026-03-03T06:00'),
        make('C', '2026-03-03T05:30', '2026-03-03T06:00'),
        make('D', '2026-03-03T07:00', '2026-03-03T08:00'),
      ],
      '2026-03-03',
      IST,
    );
    expect(p.map((x) => [x.o.title, x.lane, x.lanes])).toEqual([['A', 0, 2], ['B', 1, 2], ['C', 0, 2], ['D', 0, 1]]); // prettier-ignore
  });
  it('draws a night flight over two days and cuts it at the edge of the week', () => {
    const flight = make('Flight', '2026-03-06T18:00', '2026-03-07T05:10');
    const week = weekDays('2026-03-03', 'monday');
    expect(placeBars([flight], week, IST)).toMatchObject([{ from: 4, span: 2, row: 0 }]);
    expect(placeBars([make('Trip', '2026-03-07T10:00', '2026-03-12T10:00')], week, IST)).toMatchObject([
      { from: 5, span: 2 },
    ]);
  });
  it('shows both times only when the zones differ', () => {
    const o = make('Helio', '2026-03-04T09:30', '2026-03-04T10:30', {
      tz: 'Europe/Zurich',
      end_tz: 'Europe/Zurich',
      start_local: '2026-03-04T10:30',
      end_local: '2026-03-04T11:30',
    });
    expect(timeWords(o, IST)).toBe('15:00 IST · 10:30 CET');
    expect(timeWords(o, 'Europe/Zurich')).toBe('10:30–11:30');
  });
  it('keeps repeats the same through the select', () => {
    const r = { freq: 'weekly' as const, interval: 2, days: ['monday', 'thursday'], until: '2026-05-01' };
    expect(fromKey(repeatKey(r), '2026-05-01')).toEqual(r);
    expect(repeatLabel(repeatKey(r), '2026-03-02')).toBe('Every 2 weeks on Monday and Thursday');
  });
});

const page = (path: string) =>
  show(
    <Routes>
      <Route path="/calendar/:view?" element={<Calendar />} />
    </Routes>,
    path,
  );

it('understands words, warns about a clash, and saves what is shown', async () => {
  let saved: Record<string, unknown> | undefined;
  server.use(
    statusHandler(),
    http.get(`${API}/events`, () => HttpResponse.json({ items: [], revision: 0 })),
    http.post(`${API}/events/understand`, () =>
      HttpResponse.json({
        start: '2026-03-04T15:00',
        end: '2026-03-04T16:00',
        repeat: { freq: 'weekly', interval: 1, days: ['wednesday'] },
        tz: IST,
        words: 'every Wednesday at 15:00 IST, starting Wed 4 Mar 2026',
      }),
    ),
    http.post(`${API}/events/check`, () =>
      HttpResponse.json({
        clashes: [{ title: 'Beacon review', start: '2026-03-11T10:00:00Z' }],
        clash_count: 1,
        user_time: '',
        clock_change: null,
        skipped_hour: null,
      }),
    ),
    http.post(`${API}/events`, async ({ request }) => {
      saved = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...saved, id: 'e1' }, { status: 201 });
    }),
  );
  const user = userEvent.setup();
  page('/calendar/day?d=2026-03-03');
  await user.click(await screen.findByRole('button', { name: 'New event' }));
  await user.type(screen.getByLabelText(/Title/), 'Helio');
  await user.click(screen.getByLabelText('When (type it in words)'));
  await user.paste('every wednesday 3pm');
  expect(await screen.findByText(/starting Wed 4 Mar 2026/)).toBeVisible();
  expect(await screen.findByText('Clashes with Beacon review')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Save event' }));
  await waitFor(() =>
    expect(saved).toMatchObject({
      title: 'Helio',
      start_local: '2026-03-04T15:00',
      repeat: { freq: 'weekly', days: ['wednesday'] },
    }),
  );
});

it('asks which events change, and the keyboard reaches an event', async () => {
  const item = make('Helio', '2026-03-04T09:30', '2026-03-04T10:30', {
    event_id: 'e1',
    repeats: true,
    tz: IST,
    end_tz: IST,
    start_local: '2026-03-04T15:00',
    end_local: '2026-03-04T16:00',
  });
  const detail = {
    ...item,
    id: 'e1',
    repeat: { freq: 'weekly', interval: 1, days: ['wednesday'], until: null },
    repeat_words: 'every Wednesday',
    exceptions: [{ day: '2026-03-25', kind: 'skipped', title: null, start_local: null, reason: 'travel' }],
    clock_change: null,
    updated_at: '',
    deleted_at: null,
  };
  let body: Record<string, unknown> | undefined;
  server.use(
    statusHandler(),
    http.get(`${API}/events`, () => HttpResponse.json({ items: [item], revision: 0 })),
    http.get(`${API}/events/e1`, () => HttpResponse.json(detail)),
    http.post(`${API}/events/check`, () =>
      HttpResponse.json({
        clashes: [],
        clash_count: 0,
        user_time: '',
        clock_change: null,
        skipped_hour: null,
      }),
    ),
    http.put(`${API}/events/e1`, async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(detail);
    }),
  );
  const user = userEvent.setup();
  page('/calendar/month?d=2026-03-03');
  (await screen.findByRole('gridcell', { name: /\b3 March 2026/ })).focus();
  await user.keyboard('{ArrowRight}');
  await waitFor(() =>
    expect(screen.getByRole('gridcell', { name: /\b4 March 2026, 1 event/ })).toHaveFocus(),
  );
  await user.keyboard('{Enter}');
  expect(await screen.findByText('Skipped (travel)')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  await user.type(screen.getByLabelText(/Title/), ' weekly');
  await user.click(screen.getByRole('button', { name: 'Save event' }));
  expect(await screen.findByRole('dialog', { name: 'Edit repeating event' })).toBeVisible();
  await user.click(screen.getByLabelText(/This and following/));
  await user.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() =>
    expect(body).toMatchObject({ scope: 'following', day: '2026-03-04', title: 'Helio weekly' }),
  );
});

it('explains clearly when a folder is outside', async () => {
  server.use(
    statusHandler(),
    http.get(`${API}/folders`, () =>
      HttpResponse.json({
        items: [{ id: 'f', path: 'D:\\Work', mode: 'rw', added_at: '2026-01-12T00:00:00Z', exists: true }],
      }),
    ),
    http.get(`${API}/files`, () =>
      HttpResponse.json({ error: { code: 'outside_folder', message: 'x', hint: 'y' } }, { status: 403 }),
    ),
  );
  const user = userEvent.setup();
  show(<Files />, '/files?path=C%3A%5CPictures');
  expect(await screen.findByText('That folder is outside the folders you allowed.')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Add this folder' }));
  expect(screen.getByLabelText(/Folder path/)).toHaveValue('C:\\Pictures');
});
