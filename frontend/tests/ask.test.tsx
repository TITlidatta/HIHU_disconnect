import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect, it } from 'vitest';
import AskBox from '@/features/assistants/AskBox';
import Assistants from '@/features/assistants/Assistants';
import { API, show, statusHandler } from './helpers';
import { server } from './setup';

const at = '2026-03-03T10:00:00Z';
const assistant = (id: string, name: string, over = {}) => ({
  id, name, icon: 'bot', description: '', instructions: '', tools: [], model: '', builtin: true, enabled: true, version: 1, permissions: ['Read only'], ...over,
}); // prettier-ignore
const everyone = [assistant('calendar', 'Calendar assistant'), assistant('documents', 'Knowledge assistant'), assistant('tasks', 'Task assistant')]; // prettier-ignore
const reply = (id: string, text: string) => ({
  id, chat_id: `c${id}`, role: 'assistant', text, status: 'finished', assistant: '', model: 'claude-opus-5-6', cards: [], files: [], error: null, extra: {},
  resumed: false, tokens: 10, cost_nano: 1, at,
}); // prettier-ignore
const pick = (who: string, name: string, part: string, why: string) => ({
  assistant: who, name, icon: 'bot', part, why, chat_id: `c${who}`, reply_id: who, reply: reply(who, `From ${name}`),
}); // prettier-ignore

it('sends one request to two assistants, says why, and takes a correction', async () => {
  const user = userEvent.setup();
  let items: unknown[] = [];
  const moves: unknown[] = [];
  const two = {
    id: 'q1', text: 'Sort out my week and find the rollback page', missing: '', at,
    picks: [pick('calendar', 'Calendar assistant', 'Sort out my week', 'needs events'), pick('documents', 'Knowledge assistant', 'find the rollback page', 'needs your files')],
  }; // prettier-ignore
  server.use(
    statusHandler(),
    http.get(`${API}/assistants`, () => HttpResponse.json({ items: everyone })),
    http.get(`${API}/asks`, () => HttpResponse.json({ items, lessons: moves.length })),
    http.get(`${API}/chats/:id`, ({ params }) => {
      const who = String(params['id']).slice(1);
      const name = everyone.find((a) => a.id === who)!.name;
      return HttpResponse.json({
        id: params['id'],
        title: '',
        assistant: who,
        messages: [reply(who, `From ${name}`)],
      });
    }),
    http.post(`${API}/asks`, () => {
      items = [two];
      return HttpResponse.json(two, { status: 201 });
    }),
    http.post(`${API}/asks/q1/move`, async ({ request }) => {
      moves.push(await request.json());
      const moved = {
        ...two,
        picks: [pick('tasks', 'Task assistant', 'Sort out my week', 'You chose it'), two.picks[1]!],
      };
      items = [moved];
      return HttpResponse.json(moved);
    }),
  );
  show(<AskBox />);
  await user.type(await screen.findByRole('textbox', { name: 'Ask anything' }), `${two.text}{Enter}`);
  const card = await screen.findByRole('region', { name: 'Who got the request' });
  expect(within(card).getByText('Sent to 2 assistants')).toBeVisible();
  expect(within(card).getByText(/“Sort out my week”: needs events/)).toBeVisible();
  expect(await screen.findByText('From Calendar assistant')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Send to a different assistant' }));
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(moves).toEqual([{ wrong: 'calendar', right: 'tasks' }]));
  expect(await screen.findByText(/You chose it/)).toBeVisible();
  expect(await screen.findByText(/remembers 1 correction/)).toBeVisible();
});

it('says so when no assistant fits', async () => {
  server.use(
    statusHandler(),
    http.get(`${API}/assistants`, () => HttpResponse.json({ items: everyone })),
    http.get(`${API}/asks`, () =>
      HttpResponse.json({ items: [{ id: 'q1', text: 'Book a flight', picks: [], missing: 'It needs a tool that books flights.', at }], lessons: 0 }),
    ), // prettier-ignore
  );
  show(<AskBox />);
  expect(await screen.findByText('No assistant fits this request')).toBeVisible();
  expect(screen.getByText(/needs a tool that books flights/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Create an assistant' })).toBeVisible();
});

it('shows what each assistant, plug-in and outside tool may do, and makes a new assistant', async () => {
  const user = userEvent.setup();
  const made: Record<string, unknown>[] = [];
  const checked: unknown[] = [];
  server.use(
    statusHandler(),
    http.get(`${API}/assistants`, () => HttpResponse.json({ items: everyone })),
    http.get(`${API}/assistants/tools`, () =>
      HttpResponse.json({
        items: [
          { name: 'list_events', label: 'Look at the calendar', kind: 'read', area: 'calendar', icon: 'calendar', own: false, fields: [] },
          { name: 'create_task', label: 'Create task', kind: 'create', area: 'tasks', icon: 'plus', own: false, fields: [] },
        ],
      }),
    ),
    http.get(`${API}/models`, () => HttpResponse.json({ items: [], timeout: 1 })),
    http.get(`${API}/plugins`, () =>
      HttpResponse.json({
        items: [{ id: 'g1', name: 'Invoice checker', description: '', version: '1.0', source: '', folder: 'D:\\p', enabled: true, permissions: [], blocked_by: '', tools: [{ name: 'x', label: 'Check', kind: 'read' }] }],
        examples: [],
      }),
    ),
    http.get(`${API}/servers`, () =>
      HttpResponse.json({
        items: [{ id: 'm1', name: 'Shell commands', target: 'x', mode: 'ask', enabled: false, remote: false, error: '', usable: 0, decision: 'block', blocked_by: 'R6', tools: [{ name: 'run', description: '', read_only: false }] }],
        examples: [],
      }),
    ),
    http.post(`${API}/assistants`, async ({ request }) => {
      made.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(assistant('a9', 'Weekly planner', { builtin: false }), { status: 201 });
    }),
    http.post(`${API}/plugins/check`, async ({ request }) => {
      checked.push(await request.json());
      return HttpResponse.json({ path: 'D:\\new', name: 'Rain', description: 'Rain data', version: '2', files: 2, permissions: ['No network'], replaces: '', tools: [{ label: 'Read rain', description: '', kind: 'read' }] });
    }),
  ); // prettier-ignore
  show(<Assistants />);
  expect(await screen.findByText('Blocked by rule R6')).toBeVisible();
  expect(await screen.findByText('Read only · no network')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'New assistant' }));
  const box = screen.getByRole('dialog', { name: 'New assistant' });
  expect(within(box).getByRole('button', { name: 'Save assistant' })).toBeDisabled();
  expect(within(box).getByText('It can only read. It changes nothing.')).toBeVisible();
  await user.type(within(box).getByRole('textbox', { name: /^Name/ }), 'Weekly planner');
  await user.type(within(box).getByRole('textbox', { name: /How should it work/ }), 'Plan my week');
  await user.click(await within(box).findByRole('checkbox', { name: 'Create task' }));
  expect(within(box).getByText(/it can: create task/)).toBeVisible();
  await user.click(within(box).getByRole('button', { name: 'Save assistant' }));
  await waitFor(() => expect(made[0]).toMatchObject({ name: 'Weekly planner', tools: ['create_task'] }));
  // A plug-in shows its permissions before the button that adds it.
  await user.click(await screen.findByRole('button', { name: 'Add plug-in' }));
  await user.type(screen.getByRole('textbox', { name: /Folder of the plug-in/ }), 'D:\\new');
  expect(screen.queryByRole('button', { name: /Add with these/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Look at it first' }));
  expect(await screen.findByText('No network')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Add with these permissions' })).toBeVisible();
  expect(checked).toEqual([{ path: 'D:\\new' }]);
});
