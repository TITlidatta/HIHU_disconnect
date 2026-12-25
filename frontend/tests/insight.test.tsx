import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect, it } from 'vitest';
import Quality, { verdictWords } from '@/features/quality/Quality';
import type { Test } from '@/features/quality/api';
import Report, { chance, within as share } from '@/features/usage/Report';
import { rowsOf } from '@/features/usage/ForecastChart';
import type { ReportData } from '@/features/usage/api';
import { API, show, statusHandler } from './helpers';
import { server } from './setup';

const B = 1e9;
const span = (low: number, mid: number, high: number) => ({ low: low * B, mid: mid * B, high: high * B });
const early: ReportData = {
  days: [{ day: '2026-03-01', cost_nano: 2 * B }, { day: '2026-03-02', cost_nano: 3 * B }], so_far_nano: 5 * B, budget_nano: 40 * B, known_days: 2, needed_days: 5,
  month_end: '2026-03-31', month_days: 31, enough: false,
}; // prettier-ignore
const full: ReportData = {
  ...early, known_days: 9, enough: true, month: span(48, 61, 79), over_day: '2026-03-22', outcomes: Array.from({ length: 101 }, (_, i) => (40 + i * 0.4) * B),
  forecast: [{ day: '2026-03-02', ...span(3, 3, 4), total: span(5, 5, 6) }, { day: '2026-03-03', ...span(1, 2, 4), total: span(6, 7, 10) }],
  quarter: { name: 'April to June 2026', days: 91, ...span(140, 180, 230) }, per_day_nano: 2 * B, weekends_apart: false,
}; // prettier-ignore

it('says how likely a budget holds, without false certainty', () => {
  expect(share(full.outcomes!, 60 * B)).toBeCloseTo(0.505, 2);
  expect([0, 0.04, 0.51, 0.96, 1].map(chance)).toEqual([
    'in almost no likely outcome', 'in 1 of 10 likely outcomes', 'in 5 of 10 likely outcomes', 'in 9 of 10 likely outcomes', 'in nearly all likely outcomes',
  ]); // prettier-ignore
});

it('puts today into both parts of the chart: what is spent and how the day may end', () => {
  const rows = rowsOf(full, true);
  expect(rows.map((r) => r.day)).toEqual(['2026-03-01', '2026-03-02', '2026-03-03']);
  expect(rows[1]).toMatchObject({ known: 5 * B, may: { low: 5 * B, high: 6 * B } });
  expect(rows[2]).toMatchObject({ known: null });
});

it('gives no forecast from too little data', async () => {
  server.use(
    statusHandler(),
    http.get(`${API}/usage/report`, () => HttpResponse.json(early)),
  );
  show(<Report />);
  expect(await screen.findByText(/would be a guess/)).toBeVisible();
  expect(screen.getAllByText('Not known yet')).toHaveLength(2);
  expect(screen.queryByRole('slider')).toBeNull();
  expect(screen.queryByText(/Next quarter/)).toBeNull();
});

it('explains the month and the next quarter, answers the budget slider, and finds a run', async () => {
  const user = userEvent.setup();
  const saved: unknown[] = [];
  server.use(
    statusHandler(),
    http.get(`${API}/usage/report`, () => HttpResponse.json(full)),
    http.put(`${API}/settings`, async ({ request }) => {
      saved.push(await request.json());
      return HttpResponse.json({ items: [] });
    }),
    http.get(`${API}/lookup/:id`, ({ params }) =>
      params['id'] === 'run-812'
        ? HttpResponse.json({
            id: 812, kind: 'meeting', assistant: 'Meeting notes', status: 'done', started_at: '2026-03-03T10:00:00Z', ms: 11200, cost_nano: 11_000_000, steps_done: 1,
            steps_total: 1, models: ['claude-opus-5-6'], calls: 1, tokens: 900, steps: [{ n: 1, label: 'Find decisions', icon: 'check', ai: true, status: 'done', ms: 900, cost_nano: 5 }],
          })
        : HttpResponse.json({ error: { code: 'not_found', message: 'This run does not exist.', hint: 'Check the id.' } }, { status: 404 }),
    ), // prettier-ignore
  );
  show(<Report />);
  expect(await screen.findByText('range $48 to $79')).toBeVisible();
  expect(screen.getByText('$21')).toBeVisible();
  expect(screen.getByText(/used up around .*22.*9 days early/)).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Next quarter: April to June 2026' })).toBeVisible();
  expect(screen.getByRole('img', { name: /likely end between \$48.00 and \$79.00/ })).toBeVisible();
  const slider = screen.getByRole('slider', { name: 'Monthly budget in dollars' });
  expect(slider).toHaveAttribute('aria-valuetext', expect.stringContaining('go over budget in nearly all'));
  fireEvent.change(slider, { target: { value: '72' } });
  expect(screen.getByText(/in 8 of 10 likely outcomes/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Make $72 my budget' }));
  await waitFor(() => expect(saved).toEqual([{ values: { monthly_budget: '72' } }]));
  await user.click(screen.getByRole('button', { name: 'Show table' }));
  expect(within(screen.getByRole('region', { name: 'The same numbers' })).getAllByRole('row')).toHaveLength(
    4,
  );
  await user.type(screen.getByRole('textbox', { name: 'Run id' }), '9{Enter}');
  expect(await screen.findByText(/does not exist/)).toBeVisible();
  await user.clear(screen.getByRole('textbox', { name: 'Run id' }));
  await user.type(screen.getByRole('textbox', { name: 'Run id' }), 'run-812{Enter}');
  expect(await screen.findByText('Run 812 · Meeting notes')).toBeVisible();
  expect(screen.getByText(/Private text is hidden here/)).toBeVisible();
});

const test: Test = {
  id: 'q1', at: '2026-03-03T10:00:00Z', assistant: 'calendar', name: 'Calendar assistant', version: 3, current: 'Old', proposed: 'New', requests: [], runs: 30,
  status: 'done', error: '', pairs: 30, sides: [{ score: 0.88, half: 0.04 }, { score: 0.91, half: 0.04 }], gap: 0.03, half: 0.05, verdict: 'noise', needed: 90,
}; // prettier-ignore

it('only calls a prompt better when the gap is bigger than the noise', () => {
  expect(verdictWords({ gap: 0.03, half: 0.05, verdict: 'noise', needed: 90 }, 30)).toEqual({
    tone: 'warn', title: 'Not a real difference yet.', text: 'The gap of 0.03 is inside the noise (±0.05). If it is real, about 90 pairs would show it.',
  }); // prettier-ignore
  expect(verdictWords({ gap: 0.2, half: 0.05, verdict: 'better', needed: null }, 30).tone).toBe('ok');
  expect(verdictWords({ gap: -0.2, half: 0.05, verdict: 'worse', needed: null }, 30).text).toMatch(
    /Keep the current/,
  );
});

it('shows scores with their range, the comparison, and crash reports that are off', async () => {
  const user = userEvent.setup();
  let on = false;
  const report = { at: 'x', part: 'backend', error: 'ValueError', step: 'features/calendar.py:12', screen: '/calendar', lumi: '1.0.0', system: 'Windows 11', python: '3.12' }; // prettier-ignore
  const health = () => ({
    state: 'ok', last_backup: null, backups: 0, last_recovery: null, crash_reports: on, last_crash: null, crash_folder: 'D:\\Lumi\\crash-reports', crash_files: 0, example: report,
  }); // prettier-ignore
  server.use(
    statusHandler(),
    http.get(`${API}/assistants`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/quality`, () =>
      HttpResponse.json({
        kinds: [
          { kind: 'calendar', name: 'Calendar requests', assistant: 'calendar', cases: 6, score: 0.91, low: 0.86, high: 0.96, n: 6, at: '2026-03-03T10:00:00Z', marks: [{ n: 0, score: 0.9, request: 'What is tomorrow?', why: 'Right and short.' }] },
          { kind: 'documents', name: 'Document questions', assistant: '', cases: 0, score: null },
        ],
        measuring: null, comparing: null, tests: [test],
      }),
    ),
    http.get(`${API}/health`, () => HttpResponse.json(health())),
    http.put(`${API}/health/crash-reports`, async ({ request }) => {
      on = ((await request.json()) as { on: boolean }).on;
      return HttpResponse.json(health());
    }),
  ); // prettier-ignore
  show(<Quality />);
  expect(await screen.findByText(/likely 0.86 to 0.96/)).toBeInTheDocument();
  expect(screen.getByText(/Needs your own questions/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Calendar requests' }));
  expect(screen.getByText('Right and short.')).toBeVisible();
  expect(screen.getByText('Not a real difference yet.')).toBeVisible();
  const reports = await screen.findByRole('switch', { name: 'Crash reports' });
  expect(reports).not.toBeChecked();
  await user.click(screen.getByRole('button', { name: 'See an example report' }));
  const box = screen.getByRole('dialog', { name: 'An example of a report' });
  expect(within(box).getByText('ValueError')).toBeVisible();
  await user.click(within(box).getByRole('button', { name: 'Close' }));
  await user.click(reports);
  expect(await screen.findByText(/Reports are in D:\\Lumi\\crash-reports/)).toBeVisible();
  expect(on).toBe(true);
});
