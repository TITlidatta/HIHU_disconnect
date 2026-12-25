import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router';
import { expect, it } from 'vitest';
import Meetings from '@/features/assistants/Meetings';
import Present from '@/features/assistants/Present';
import Memory from '@/features/memory/Memory';
import type { MemoryItem } from '@/features/memory/api';
import CompareRuns from '@/features/runs/Compare';
import Run from '@/features/runs/Run';
import type { RunDetail, RunStep } from '@/features/runs/api';
import { API, show, statusHandler } from './helpers';
import { server } from './setup';

const at = '2026-03-03T10:00:00Z';
const step = (key: string, layer: number, status: RunStep['status'], more: Partial<RunStep> = {}): RunStep => ({
  key, n: layer, layer, label: key, icon: 'check', needs: [], ai: true, status, input: '', text: status === 'done' ? `${key} text` : '', error: '', ms: 1200,
  cost_nano: 6_000_000, copied: false, started_at: at, ...more,
}); // prettier-ignore
const run = (over: Partial<RunDetail> = {}): RunDetail => ({
  id: 812, kind: 'meeting', title: 'Notes', assistant: 'Meeting notes', status: 'partly', root: 812, parent: null, relation: '', link: '/assistants/meetings/m1',
  started_at: at, finished_at: at, main: true, ms: 9500, cost_nano: 11_000_000, steps_done: 3, steps_total: 5, can_replay: true, models: ['claude-opus-5-6'],
  options: {}, family: [],
  steps: [step('Split', 0, 'done'), step('Decisions', 1, 'done'), step('Actions', 1, 'failed', { error: 'No answer within 60 s', input: 'Rohan: hello' }), step('Trends', 1, 'done'), step('Summary', 2, 'paused')],
  ...over,
}); // prettier-ignore
const at812 = (
  <Routes>
    <Route path="/runs/:id" element={<Run />} />
    <Route path="/runs/:id/compare/:other" element={<CompareRuns />} />
  </Routes>
);

it('shows parallel steps together, opens the failed one and resumes', async () => {
  let now = run();
  server.use(
    statusHandler(),
    http.get(`${API}/runs/812`, () => HttpResponse.json(now)),
    http.post(`${API}/runs/812/resume`, () => {
      now = run({ status: 'done', steps: now.steps.map((x) => ({ ...x, status: 'done', error: '' })) });
      return HttpResponse.json(now);
    }),
  );
  const user = userEvent.setup();
  show(at812, '/runs/812');
  const group = await screen.findByRole('group', { name: '3 steps in parallel' });
  expect(within(group).getAllByRole('button')).toHaveLength(3);
  expect(screen.getByText(/1 failed; the others kept going/)).toBeVisible();
  expect(screen.getByText('No answer within 60 s')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Resume from here' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Resume from here' })).toBeNull());
  expect(screen.queryByText('No answer within 60 s')).toBeNull();
});

it('compares a replay line by line and lets the user keep it', async () => {
  let kept = 0;
  const short = (status: string) => ({ status, ms: 1000, cost_nano: 0, copied: false });
  server.use(
    statusHandler(),
    http.get(`${API}/runs/812/compare/815`, () =>
      HttpResponse.json({
        a: { ...run(), text: 'Owner: unknown\nSame' }, b: { ...run({ id: 815, status: 'done', main: kept === 815, relation: 'replay' }), text: 'Owner: Rohan\nSame' },
        steps: [{ key: 'x', label: 'Find actions', a: short('failed'), b: short('done'), result: 'new' }],
      })), // prettier-ignore
    http.post(`${API}/runs/815/keep`, () => {
      kept = 815;
      return HttpResponse.json(run());
    }),
  );
  const user = userEvent.setup();
  show(at812, '/runs/812/compare/815');
  expect(await screen.findByText('unknown', { selector: 'del' })).toBeVisible();
  expect(screen.getByText('Rohan', { selector: 'ins' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Keep #815 as the main result' }));
  await waitFor(() => expect(screen.getByText('#815 is the main result')).toBeVisible());
});

it('shows what worked in a meeting next to the step that failed', async () => {
  const m = {
    id: 'm1',
    title: 'Alpha steering',
    held_at: at,
    path: '',
    minutes: 52,
    run_id: 812,
    people: ['Rohan', 'Meera'],
    status: 'partly',
  };
  server.use(
    statusHandler(),
    http.get(`${API}/meetings`, () => HttpResponse.json({ items: [m], trend: { meetings: [], topic: '', times: 0, of: 1 } })),
    http.get(`${API}/meetings/m1`, () =>
      HttpResponse.json({ ...m, summary: '', decisions: [{ text: 'Saturday it is', line: 1 }], actions: [], topics: [], quotes: [{ who: 'Rohan', at: '12:40', text: 'I can own the switch' }], failed: [{ label: 'Find actions', error: 'No answer.' }] })),
  ); // prettier-ignore
  show(
    <Routes>
      <Route path="/assistants/meetings/:id?" element={<Meetings />} />
    </Routes>,
    '/assistants/meetings',
  );
  expect(await screen.findByText('Saturday it is')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('Find actions did not work.');
  expect(screen.getByText('12:40')).toBeVisible();
});

it('locks the presentation in a frame without any rights, and mail has no send button', async () => {
  const p = {
    id: 'p1',
    topic: 'Alpha',
    template: 'clean',
    title: 'Alpha',
    slides: [{ title: 'One', bullets: [], notes: '' }],
    sources: [],
    can_undo: false,
    updated_at: at,
  };
  const mail = {
    id: 'e1',
    path: 'a.eml',
    name: 'Priya',
    address: 'p@x.y',
    subject: 'Slots',
    at,
    body: '<b>Can we meet?</b>',
    status: 'draft',
    draft: {
      id: 'd1',
      mail_id: 'e1',
      recipient: 'p@x.y',
      subject: 'Re: Slots',
      body: 'Yes.',
      version: 1,
      updated_at: at,
    },
  };
  server.use(
    statusHandler(),
    http.get(`${API}/presentations`, () => HttpResponse.json({ items: [p] })),
    http.get(
      `${API}/presentations/p1/page`,
      () => new HttpResponse('<h1>One</h1><script>parent.hacked=1</script>'),
    ),
    http.get(`${API}/emails`, () => HttpResponse.json({ items: [mail], drafts: [] })),
  );
  show(<Present />);
  const frame = await screen.findByTitle('Preview of Alpha, slide 1');
  expect(frame).toHaveAttribute('sandbox', '');
  await waitFor(() => expect(frame).toHaveAttribute('srcdoc', expect.stringContaining('<h1>One</h1>')));
  expect(await screen.findByText('<b>Can we meet?</b>')).toBeVisible();
  expect(screen.getByText(/Nothing is ever sent from here/)).toBeVisible();
  expect(screen.queryByRole('button', { name: /send/i })).toBeNull();
});

it('explains a memory, settles a conflict and deletes', async () => {
  const base: MemoryItem = {
    id: 'a',
    text: 'Prefers meetings after 11:00',
    status: 'active',
    reason: '',
    source: 'chat',
    source_title: 'Plan my week',
    link: '/chat/c1',
    quote: 'nothing before 11',
    merged: [],
    used_by: { 'Calendar assistant': 6 },
    uses: 6,
    used_at: at,
    conflict: null,
    version: 1,
    created_at: at,
    updated_at: at,
  };
  let items: MemoryItem[] = [
    base,
    {
      ...base,
      id: 'b',
      text: 'Short answers',
      status: 'conflict',
      conflict: { id: 'c', text: 'Long answers' },
      used_by: {},
      uses: 0,
    },
    {
      ...base,
      id: 'c',
      text: 'Long answers',
      status: 'conflict',
      conflict: { id: 'b', text: 'Short answers' },
      used_by: {},
      uses: 0,
    },
  ];
  server.use(
    statusHandler(),
    http.get(`${API}/memory`, () => HttpResponse.json({ items, revision: 1 })),
    http.post(`${API}/memory/b/choose`, () => {
      items = items.map((i) =>
        i.id === 'b'
          ? { ...i, status: 'active', conflict: null }
          : i.id === 'c'
            ? { ...i, status: 'dropped', conflict: null, reason: 'you chose the other one' }
            : i,
      );
      return HttpResponse.json(items[1]);
    }),
    http.delete(`${API}/memory/a`, () => {
      items = items.filter((i) => i.id !== 'a');
      return HttpResponse.json({ ok: true });
    }),
  );
  show(<Memory />);
  expect(await screen.findByText('“nothing before 11”')).toBeVisible();
  expect(screen.getByText(/Calendar assistant \(6 times\)/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Keep this: “Short answers”' }));
  expect(await screen.findByText(/you chose the other one/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Delete “Prefers meetings after 11:00”' }));
  await waitFor(() => expect(screen.queryByText('Prefers meetings after 11:00')).toBeNull());
});
