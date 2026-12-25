import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import Builder from '@/features/workflows/Builder';
import WorkflowHistory from '@/features/workflows/History';
import { weekly } from '@/features/workflows/Workflows';
import {
  addLink, addStep, history, knownAt, layers, linkProblem, numbers, removeStep, tidy, triggerWords, type Doc, type Graph, type History,
} from '@/features/workflows/graph'; // prettier-ignore
import { API, show, statusHandler } from './helpers';
import { server } from './setup';

const base = weekly('personal', '2026-03-03', 'Asia/Kolkata');
const doc = (name: string): Doc => ({ name, graph: base });
const typed = (name: string, key?: string) =>
  ({ type: 'do', change: () => doc(name), ...(key && { key }) }) as const;

describe('the graph', () => {
  it('builds the Friday routine: summary, condition, approval, then the email', () => {
    expect(base.steps.map((s) => s.type)).toEqual([
      'trigger',
      'assistant',
      'condition',
      'approval',
      'action',
    ]);
    expect(triggerWords(base.steps[0]!.triggers[0]!)).toBe('Every Friday 16:00');
    expect(base.steps[0]!.triggers[0]!.start_local).toBe('2026-03-06T16:00');
    expect(base.links.map((l) => l.port)).toEqual(['next', 'next', 'yes', 'next']);
    expect(knownAt(base, 's5')).toEqual(['today', 'started_by', 'summary']);
  });
  it('keeps the chain whole when a step in the middle goes, and never removes the trigger', () => {
    const g = removeStep(base, 's4');
    expect(g.links).toContainEqual({ source: 's3', target: 's5', port: 'yes' });
    expect(removeStep(base, 's1')).toBe(base);
  });
  it('refuses circles, links to itself, to the trigger and twice the same', () => {
    expect(linkProblem(base, { source: 's5', target: 's2', port: 'next' })).toMatch(/circle/);
    expect(linkProblem(base, { source: 's5', target: 's5', port: 'next' })).toMatch(/itself/);
    expect(linkProblem(base, { source: 's5', target: 's1', port: 'next' })).toMatch(/trigger/);
    expect(linkProblem(base, base.links[0]!)).toMatch(/already/);
    expect(addLink(base, base.links[0]!)).toBe(base);
  });
  it('gives a second step behind a condition the free way out, and never puts cards on each other', () => {
    let g: Graph = base;
    for (const type of ['end', 'variable', 'variable'] as const) g = addStep(g, type, 's3').graph;
    expect(g.links.at(-1)).toEqual({ source: 's3', target: 's6', port: 'no' });
    for (const graph of [g, tidy(g)])
      for (const a of graph.steps)
        for (const b of graph.steps)
          if (a.id < b.id) expect(Math.abs(a.x - b.x) >= 180 || Math.abs(a.y - b.y) >= 84).toBe(true);
  });
  it('counts steps in a circle too, so a damaged workflow can still be shown', () => {
    const g = { ...base, links: [...base.links, { source: 's5', target: 's2', port: 'next' as const }] };
    expect(layers(g).flat()).toHaveLength(5);
    expect(numbers(g).size).toBe(5);
  });
});

it('undo and redo: typing in one field is one step, a new change ends the redo list', () => {
  let h: History = { past: [], now: doc('a'), next: [], key: '' };
  for (const n of ['ab', 'abc', 'abcd']) h = history(h, typed(n, 'name'));
  h = history(h, typed('other', 'prompt'));
  expect(h.past.map((d) => d.name)).toEqual(['a', 'abcd']);
  h = history(history(h, { type: 'undo' }), { type: 'undo' });
  expect([h.now.name, h.next.length]).toEqual(['a', 2]);
  expect(history(h, { type: 'undo' })).toBe(h);
  h = history(h, { type: 'redo' });
  expect(h.now.name).toBe('abcd');
  // Typing in the same field after an undo is a new step back.
  h = history(h, typed('abcde', 'name'));
  expect([h.next.length, h.past.length]).toEqual([0, 2]);
});

const workflow = (over = {}) => ({
  id: 'w1', name: 'Weekly recap', version: 4, enabled: false, steps: 5, starts: ['Every Friday 16:00'], problems: 0, updated_at: '2026-03-03T10:00:00Z',
  next_at: null, last_run: null, graph: base, issues: [], simulated: false, ...over,
}); // prettier-ignore
const problem = { step: 's5', field: 'args.to', text: 'needs a value for “to”' };
const page = (path = '/workflows/w1') =>
  show(
    <Routes>
      <Route path="/workflows/:id" element={<Builder />} />
      <Route path="/workflows/:id/history" element={<WorkflowHistory />} />
      <Route path="/runs/:id" element={<p>The run</p>} />
    </Routes>,
    path,
  );
beforeEach(() => {
  sessionStorage.clear();
  server.use(
    statusHandler(),
    http.get(`${API}/workflows/w1`, () => HttpResponse.json(workflow())),
    http.get(`${API}/workflows`, () => HttpResponse.json({ items: [workflow()] })),
    http.get(`${API}/assistants`, () =>
      HttpResponse.json({
        items: [{ id: 'personal', name: 'Personal assistant', enabled: true, tools: [] }],
      }),
    ),
    http.get(`${API}/assistants/tools`, () =>
      HttpResponse.json({
        items: [{ name: 'send_email', label: 'Send email', kind: 'send', area: 'email', icon: 'send', own: false, fields: [{ name: 'to', help: 'Addresses', required: true, many: true }] }],
      }),
    ), // prettier-ignore
    http.get(`${API}/folders`, () => HttpResponse.json({ items: [] })),
    http.post(`${API}/workflows/check`, async ({ request }) => {
      const { graph } = (await request.json()) as { graph: Graph };
      const to = graph.steps.find((s) => s.id === 's5')?.args['to'];
      return HttpResponse.json({ issues: to ? [] : [problem] });
    }),
  );
});

it('shows the problem at the exact step, and Simulate waits until it is fixed', async () => {
  const user = userEvent.setup();
  page();
  const box = await screen.findByRole('status', { name: 'Problems' });
  expect(within(box).getByText('1 problem')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Simulate' })).toBeDisabled();
  await user.click(within(box).getByRole('button', { name: 'Action (step 5)' }));
  expect(screen.getByRole('button', { name: /^Step 5, Action: Send email.*1 problem/ })).toHaveFocus();
  const to = screen.getByRole('textbox', { name: 'To' });
  expect(to).toBeInvalid();
  await user.type(to, 'me@home.example');
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Problems' })).toBeNull());
  expect(screen.getByRole('button', { name: 'Simulate' })).toBeEnabled();
  expect(screen.getByText(/unsaved changes/)).toBeVisible();
  // All typed letters are one step back.
  await user.keyboard('{Control>}z{/Control}');
  expect(screen.getByRole('textbox', { name: 'To' })).toHaveValue('');
  expect(screen.queryByText(/unsaved changes/)).toBeNull();
});

it('works with the keyboard alone: add, move, link, remove, undo', async () => {
  const user = userEvent.setup();
  page();
  const condition = await screen.findByRole('button', { name: /^Step 3, Condition/ });
  condition.focus();
  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('button', { name: 'End' }));
  const end = screen.getByRole('button', { name: /^Step \d, End/ });
  expect(screen.getByRole('button', { name: /^Step 3, Condition.*yes step \d, no step \d/ })).toBeVisible();
  const at = () => end.parentElement!.style.left;
  const before = parseInt(at());
  end.focus();
  await user.keyboard('{ArrowRight}{ArrowRight}');
  expect(parseInt(at())).toBe(before + 20);
  await user.keyboard('{Delete}');
  expect(screen.queryByRole('button', { name: /^Step \d, End/ })).toBeNull();
  await user.keyboard('{Control>}z{/Control}');
  expect(await screen.findByRole('button', { name: /^Step \d, End/ })).toBeVisible();
  // Two moves right after each other are one step back.
  await user.keyboard('{Control>}z{/Control}');
  expect(parseInt(screen.getByRole('button', { name: /^Step \d, End/ }).parentElement!.style.left)).toBe(
    before,
  );
  const links = screen.getByRole('table');
  const n = within(links).getAllByRole('row').length;
  await user.click(within(links).getAllByRole('button', { name: /^Remove the link/ })[0]!);
  expect(within(links).getAllByRole('row')).toHaveLength(n - 1);
  await user.click(screen.getByRole('button', { name: /^Step 1, Trigger/ }));
  await user.selectOptions(screen.getByRole('combobox', { name: 'Then: connect to' }), 's2');
  expect(within(links).getAllByRole('row')).toHaveLength(n);
});

it('keeps unsaved work, and asks when another window saved in between', async () => {
  const user = userEvent.setup();
  const saves: { version: number; note: string }[] = [];
  let live = workflow();
  server.use(
    http.get(`${API}/workflows/w1`, () => HttpResponse.json(live)),
    http.put(`${API}/workflows/w1`, async ({ request }) => {
      const body = (await request.json()) as { version: number; note: string; name: string; graph: Graph };
      saves.push({ version: body.version, note: body.note });
      if (body.version !== live.version)
        return HttpResponse.json(
          { error: { code: 'conflict', message: 'Changed', hint: '', current: live } },
          { status: 409 },
        );
      live = workflow({ version: live.version + 1, name: body.name, graph: body.graph });
      return HttpResponse.json(live);
    }),
  );
  const first = page();
  const name = await screen.findByRole('textbox', { name: 'Name' });
  await user.clear(name);
  await user.type(name, 'My recap');
  first.unmount();
  live = workflow({ version: 5, name: 'Their recap' });
  page();
  expect(await screen.findByRole('heading', { name: 'My recap' })).toBeVisible();
  expect(screen.getByText(/version 4 · unsaved changes/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Save version' }));
  await user.type(screen.getByRole('textbox', { name: /What changed/ }), 'New name{Enter}');
  const box = await screen.findByRole('dialog', { name: /saved somewhere else/ });
  await user.click(within(box).getByRole('button', { name: 'Save mine as the newest' }));
  await waitFor(() => expect(screen.getByText(/version 6/)).toBeVisible());
  expect(saves).toEqual([
    { version: 4, note: 'New name' },
    { version: 5, note: 'Saved over a newer version' },
  ]);
  expect(sessionStorage.length).toBe(0);
});

it('compares versions, restores one, and shows what a failed run took back', async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  const version = (n: number, note: string, day: string) => ({
    n, note, at: '2026-03-03T10:00:00Z', current: n === 2, text: `trigger\n  Every ${day} 16:00\nstep 2 · assistant\n  Summarise my week`,
  }); // prettier-ignore
  server.use(
    http.get(`${API}/workflows/w1/versions`, () =>
      HttpResponse.json({
        items: [version(2, 'Moved to Thursday', 'Thursday'), version(1, 'First version', 'Friday')],
      }),
    ),
    http.get(`${API}/workflows/w1/runs`, () =>
      HttpResponse.json({
        items: [{ id: 96, status: 'undone', started_at: '2026-03-03T10:00:00Z', version: 1, trigger: 'a.md changed', simulated: false, note: 'Step 5 failed → steps 3–4 undone', cost_nano: 0, steps_done: 4 }],
      }),
    ), // prettier-ignore
    http.post(`${API}/workflows/w1/restore/1`, () => {
      calls.push('restore');
      return HttpResponse.json(workflow({ version: 3 }));
    }),
    http.post(`${API}/workflows/w1/run`, async ({ request }) => {
      const { anyway } = (await request.json()) as { anyway: boolean };
      calls.push(`run ${anyway}`);
      return anyway
        ? HttpResponse.json({ run: 97 }, { status: 201 })
        : HttpResponse.json(
            { error: { code: 'not_simulated', message: 'Never simulated', hint: '' } },
            { status: 409 },
          );
    }),
  );
  page('/workflows/w1/history');
  const diff = await screen.findByRole('region', { name: 'Version 1 compared with version 2' });
  expect(within(diff).getByText('Friday').tagName).toBe('DEL');
  expect(within(diff).getByText('Thursday').tagName).toBe('INS');
  expect(within(diff).queryByText(/Summarise/)).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Show everything' }));
  expect(within(diff).getByText(/Summarise/)).toBeVisible();
  expect(await screen.findByText(/Step 5 failed → steps 3–4 undone/)).toBeVisible();
  expect(screen.getByText('Undone')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Restore v1' }));
  await user.click(screen.getByRole('button', { name: 'Run Weekly recap now' }));
  await user.click(await screen.findByRole('button', { name: 'Run it anyway' }));
  expect(await screen.findByText('The run')).toBeVisible();
  expect(calls).toEqual(['restore', 'run false', 'run true']);
});
