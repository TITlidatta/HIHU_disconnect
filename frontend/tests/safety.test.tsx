import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect, it } from 'vitest';
import ApprovalPopup from '@/features/safety/ApprovalDialog';
import Approvals from '@/features/safety/Approvals';
import Audit from '@/features/safety/Audit';
import Privacy from '@/features/safety/Privacy';
import Rules, { placeProblem } from '@/features/safety/Rules';
import type { Approval, Approvals as Data, Rule } from '@/features/safety/api';
import { API, show, statusHandler } from './helpers';
import { server } from './setup';

const at = '2026-03-03T10:00:00Z';
const request = (over: Partial<Approval> = {}): Approval => ({
  id: 'o1', title: 'Send 3 calendar invites', who: 'Calendar assistant', asked: 'Invite the Alpha team', icon: 'send',
  lines: [['Rohan Mehta', 'Thu 5 Mar · 15:00'], ['Neha Rao', 'Thu 5 Mar · 15:00']], rule: 'R3', rule_words: 'Sending needs approval', risk: 'Medium',
  risk_words: 'it is meant for other people', link: '', status: 'waiting', at, expires_at: new Date(Date.now() + 272_000).toISOString(), decided_at: null, ...over,
}); // prettier-ignore
const data = (over: Partial<Data> = {}): Data => ({
  waiting: [],
  past: [],
  dry_run: false,
  planned: [],
  now: at,
  outbox: [],
  folder: 'C:\\Lumi\\outbox',
  ...over,
});

it('shows a request with a countdown, starts on Deny, and Esc decides nothing', async () => {
  const answers: unknown[] = [];
  server.use(
    statusHandler({ pending_approvals: 1 }),
    http.get(`${API}/approvals`, () => HttpResponse.json(data({ waiting: [request()] }))),
    http.post(`${API}/approvals/o1`, async ({ request: r }) => {
      answers.push(await r.json());
      return HttpResponse.json(request({ status: 'denied' }));
    }),
  );
  const user = userEvent.setup();
  const first = show(<ApprovalPopup />);
  const box = await screen.findByRole('dialog', { name: 'Lumi wants to send 3 calendar invites' });
  expect(within(box).getByText(/Expires in 4:3\d/)).toBeVisible();
  expect(within(box).getByText('Neha Rao')).toBeVisible();
  expect(within(box).getByText(/you asked: “Invite the Alpha team”/)).toBeVisible();
  expect(within(box).getByRole('button', { name: 'Deny' })).toHaveFocus();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(answers).toEqual([]);
  first.unmount();
  show(<ApprovalPopup />);
  await user.click(await screen.findByRole('button', { name: 'Approve this time' }));
  await waitFor(() => expect(answers).toEqual([{ approve: true, dry: false }]));
});

it('says that no answer in time is a Deny', async () => {
  server.use(
    statusHandler(),
    http.get(`${API}/approvals`, () => HttpResponse.json(data({ waiting: [request({ expires_at: at })] }))),
  );
  show(<ApprovalPopup />);
  expect(await screen.findByText(/No answer in time counts as Deny/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Approve this time' })).toBeNull();
});

it('lists what a dry run would do and runs it only when dry run is off', async () => {
  let now = data({
    dry_run: true,
    planned: [{ id: 7, at, who: 'Task assistant', title: 'Add task “Notes”', icon: 'list-checks', note: '' }],
  });
  const ran: unknown[] = [];
  server.use(
    statusHandler(),
    http.get(`${API}/approvals`, () => HttpResponse.json(now)),
    http.put(`${API}/dry-run`, () => {
      now = { ...now, dry_run: false };
      return HttpResponse.json({ on: false });
    }),
    http.post(`${API}/planned/run`, async ({ request: r }) => {
      ran.push(await r.json());
      now = { ...now, planned: [] };
      return HttpResponse.json({ results: [{ id: 7, ok: true, text: '' }] });
    }),
  );
  const user = userEvent.setup();
  show(<Approvals />);
  expect(await screen.findByText('Would do')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Run it for real' })).toBeDisabled();
  await user.click(screen.getByRole('switch', { name: 'Dry run' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Run it for real' })).toBeEnabled());
  await user.click(screen.getByRole('button', { name: 'Run it for real' }));
  await waitFor(() => expect(screen.queryByText('Would do')).toBeNull());
  expect(ran).toEqual([{ ids: [7] }]);
});

it('explains a wrong pattern at the field and tests a rule before saving', async () => {
  const rule: Rule = {
    id: 3, name: 'R3', words: '', who: '*', action: 'send', area: 'any', place: '*', decision: 'ask', enabled: true, version: 1, updated_at: at,
  }; // prettier-ignore
  const saved: unknown[] = [];
  server.use(
    statusHandler(),
    http.get(`${API}/rules`, () =>
      HttpResponse.json({
        items: [rule], who: ['Calendar assistant'], areas: ['any', 'files'], daily_limit: 2, folders_rw: 2, folders_ro: 1, changed_at: at,
      })), // prettier-ignore
    http.post(`${API}/rules/test`, () =>
      HttpResponse.json({ decision: 'ask', rule: 'R3', words: '', matches: true }),
    ),
    http.put(`${API}/rules/3`, async ({ request: r }) => {
      saved.push(await r.json());
      return HttpResponse.json(rule);
    }),
  );
  const user = userEvent.setup();
  show(<Rules />);
  await user.click(await screen.findByRole('button', { name: 'Edit rule R3' }));
  const where = screen.getByLabelText('Where');
  await user.clear(where);
  await user.type(where, 'D:\\Work\\[[');
  expect(await screen.findByText(/Close the bracket or remove it/)).toBeVisible();
  expect(where).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByRole('button', { name: 'Save rule' })).toBeDisabled();
  await user.type(where, '{Backspace}*');
  await user.click(screen.getByRole('button', { name: 'Run test' }));
  expect(await screen.findByText('Result: Ask first (R3)')).toBeVisible();
  expect(saved).toEqual([]);
  await user.click(screen.getByRole('button', { name: 'Save rule' }));
  await waitFor(() => expect(saved).toMatchObject([{ place: 'D:\\Work\\*', version: 1 }]));
  expect(placeProblem('a]')).toMatch(/Open the bracket/);
});

it('filters the log from the address and says plainly when it was changed', async () => {
  const asked: string[] = [];
  server.use(
    statusHandler(),
    http.get(`${API}/audit`, ({ request: r }) => {
      asked.push(new URL(r.url).searchParams.get('decision') ?? '');
      return HttpResponse.json({
        items: [{ id: 902, at, who: 'Task assistant', what: 'Delete task “Call dentist”', decision: 'Blocked', rule: 'R4', detail: '', link: '' }],
        total: 1, page: 1, size: 100, all: 1284, people: ['Task assistant'], decisions: ['Allowed', 'Blocked'], revision: 1,
      }); // prettier-ignore
    }),
    http.post(`${API}/audit/verify`, () =>
      HttpResponse.json({
        ok: false,
        checked: 901,
        bad_id: 902,
        message: 'Entry 902 was changed after it was written.',
        at,
      }),
    ),
  );
  const user = userEvent.setup();
  show(<Audit />, '/audit?decision=Blocked');
  expect(await screen.findByText('Delete task “Call dentist”')).toBeVisible();
  expect(new Set(asked)).toEqual(new Set(['Blocked']));
  expect(screen.getByRole('grid', { name: 'Audit log' })).toHaveAttribute('aria-rowcount', '1');
  await user.click(screen.getByRole('button', { name: 'Verify log' }));
  expect(await screen.findByText('Problem found')).toBeVisible();
  expect(screen.getByText(/Entry 902 was changed/)).toBeVisible();
});

it('hides personal details until asked, and erases only after the exact word', async () => {
  const erased: unknown[] = [];
  server.use(
    statusHandler(),
    http.get(`${API}/privacy`, () =>
      HttpResponse.json({
        items: [{ id: 'l1', at, purpose: 'chat', assistant: 'Personal assistant', text: 'Ask [PERSON_1]', counts: { PERSON: 1 } }],
        total: 1, page: 1, size: 5, people: [], allow_reveal: true,
      })), // prettier-ignore
    http.get(`${API}/alerts`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/privacy/counts`, () => HttpResponse.json({ tasks: 143, notes: 0 })),
    http.post(`${API}/privacy/l1/reveal`, () => HttpResponse.json({ text: 'Ask Ahmed Khan' })),
    http.post(`${API}/privacy/erase`, async ({ request: r }) => {
      erased.push(await r.json());
      return HttpResponse.json({ ok: true });
    }),
  );
  const user = userEvent.setup();
  show(<Privacy />);
  expect(await screen.findByText('[PERSON_1]')).toBeVisible();
  expect(screen.queryByText('Ask Ahmed Khan')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Show' }));
  expect(await screen.findByText('Ask Ahmed Khan')).toBeVisible();

  await user.click(screen.getByRole('button', { name: 'Erase everything...' }));
  const box = screen.getByRole('dialog');
  expect(await within(box).findByText(/143 tasks from this computer/)).toBeVisible();
  const go = within(box).getByRole('button', { name: 'Erase everything' });
  await user.type(within(box).getByRole('textbox'), 'ERAS');
  expect(go).toBeDisabled();
  await user.type(within(box).getByRole('textbox'), 'E');
  await user.click(go);
  await waitFor(() => expect(erased).toEqual([{ word: 'ERASE' }]));
});
