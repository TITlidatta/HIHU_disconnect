import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { Route, Routes } from 'react-router';
import type { Message } from '@/features/chat/api';
import Chat from '@/features/chat/Chat';
import { usdExact } from '@/lib/money';
import { waits } from '@/store/live';
import { API, show, statusHandler } from './helpers';
import { server } from './setup';

const message = (over: Partial<Message>): Message => ({
  id: 'r1', chat_id: 'c1', role: 'assistant', text: '', status: 'finished', assistant: 'personal', model: 'claude-opus-5-6', cards: [], files: [], error: null,
  extra: {}, resumed: false, tokens: 120, cost_nano: 800_000, at: '2026-03-03T15:40:00Z', ...over,
}); // prettier-ignore
const personal = {
  id: 'personal',
  name: 'Personal assistant',
  icon: 'user',
  description: '',
  instructions: '',
  tools: [],
  model: '',
  builtin: true,
  enabled: true,
  version: 1,
};
const chat = (messages: Message[]) => ({
  id: 'c1',
  title: 'Alpha',
  assistant: 'personal',
  created_at: '2026-03-03T15:00:00Z',
  updated_at: '2026-03-03T15:40:00Z',
  messages,
});
const sse = (...events: object[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');

function backend(messages: Message[]) {
  server.use(
    statusHandler(),
    http.get(`${API}/chats`, () => HttpResponse.json({ items: [chat([])] })),
    http.get(`${API}/chats/c1`, () => HttpResponse.json(chat(messages))),
    http.get(`${API}/assistants`, () => HttpResponse.json({ items: [personal] })),
  );
}
const open = (path = '/chat/c1') =>
  show(
    <Routes>
      <Route path="/chat/:id?" element={<Chat />} />
    </Routes>,
    path,
  );
beforeEach(() => waits.splice(0, waits.length, 10, 10, 10));

describe('streaming', () => {
  it('goes on from the last event after a break, without losing or repeating text', async () => {
    backend([message({ status: 'streaming', tokens: 0 })]);
    const asked: string[] = [];
    // The emoji is cut in the middle of its bytes on purpose.
    const first = new TextEncoder().encode(sse({ seq: 1, type: 'text', text: 'Rollback 🚀 ' }));
    server.use(
      http.get(`${API}/replies/r1/stream`, ({ request }) => {
        asked.push(new URL(request.url).searchParams.get('after')!);
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            if (asked.length === 1) {
              c.enqueue(first.slice(0, 47));
              c.enqueue(first.slice(47));
              setTimeout(() => c.error(new Error('gone')), 80);
            } else {
              c.enqueue(
                new TextEncoder().encode(
                  sse(
                    { seq: 2, type: 'text', text: 'reopens writes.' },
                    { seq: 3, type: 'end', message: message({ text: 'Rollback 🚀 reopens writes.' }) },
                  ),
                ),
              );
              c.close();
            }
          },
        });
        return new HttpResponse(body, { headers: { 'Content-Type': 'text/event-stream' } });
      }),
    );
    const { store } = open();
    expect(await screen.findByText('Rollback 🚀 reopens writes.')).toBeVisible();
    expect(asked).toEqual(['0', '1']);
    await waitFor(() => expect(store.getState().live).toEqual({}));
    expect(screen.getByRole('button', { name: 'Send' })).toBeVisible();
  });

  it('never shows a half message as finished when the connection stays away', async () => {
    backend([message({ status: 'streaming', text: 'Three things changed' })]);
    server.use(http.get(`${API}/replies/r1/stream`, () => HttpResponse.error()));
    open();
    expect(await screen.findByText('Connection lost.')).toBeVisible();
    expect(await screen.findByText(/This reply is incomplete/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Continue from here' })).toBeEnabled();
  });

  it('stops, and offers to continue', async () => {
    backend([message({ status: 'streaming' })]);
    let stopped = false;
    server.use(
      http.get(
        `${API}/replies/r1/stream`,
        () =>
          new HttpResponse(
            new ReadableStream({
              start: (c) =>
                c.enqueue(new TextEncoder().encode(sse({ seq: 1, type: 'text', text: 'One two' }))),
            }),
          ),
      ),
      http.post(`${API}/replies/r1/stop`, () => {
        stopped = true;
        return HttpResponse.json(message({ status: 'stopped', text: 'One two' }));
      }),
    );
    const user = userEvent.setup();
    open();
    expect(await screen.findByText('One two')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(await screen.findByText('Stopped by you')).toBeVisible();
    expect(stopped).toBe(true);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });

  it('updates the screen in batches', async () => {
    backend([message({ status: 'streaming' })]);
    const many = Array.from({ length: 2000 }, (_, i) => ({ seq: i + 1, type: 'text', text: `${i} ` }));
    server.use(
      http.get(
        `${API}/replies/r1/stream`,
        () =>
          new HttpResponse(sse(...many, { seq: 2001, type: 'end', message: message({ text: 'All here' }) })),
      ),
    );
    const { store } = open();
    let changes = 0;
    let before = store.getState().live;
    store.subscribe(() => {
      if (store.getState().live !== before) changes++;
      before = store.getState().live;
    });
    expect(await screen.findByText('All here')).toBeVisible();
    expect(changes).toBeLessThan(12);
  });
});

it('shows model text safely: formatting yes, scripts and outside links no', async () => {
  const text =
    '**Bold** <script>window.hacked=1</script><img src=x onerror="window.hacked=1">\n\n[site](https://evil.example) [js](javascript:alert(1)) [task](/tasks/t1)\n\n| a | b |\n|---|---|\n| 1 | 2 |';
  backend([message({ text })]);
  open();
  const reply = await screen.findByRole('article');
  expect(within(reply).getByText('Bold').tagName).toBe('STRONG');
  expect(within(reply).getByRole('table')).toBeVisible();
  expect(within(reply).getAllByText(/link blocked/)).toHaveLength(2);
  expect(
    within(reply)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href')),
  ).toEqual(['/tasks/t1']);
  expect(reply.querySelector('script, img')).toBeNull();
});

it('explains when every model failed, and collapses very long messages', async () => {
  backend([
    message({ id: 'u', role: 'user', text: 'प्रोजेक्ट '.repeat(500) }),
    message({
      status: 'failed',
      error: {
        code: 'all_models_failed',
        message: 'None of the models answered.',
        hint: 'Check.',
        tries: [{ model: 'claude-opus-5-6', reason: 'No answer within 60 s' }],
      },
    }),
  ]);
  const user = userEvent.setup();
  open();
  expect(await screen.findByText('claude-opus-5-6: No answer within 60 s')).toBeVisible();
  const more = screen.getByRole('button', { name: 'Show more (5,000 characters)' });
  await act(() => user.click(more));
  expect(screen.getByRole('button', { name: 'Show less' })).toBeVisible();
});

it('shows costs to the last digit', () => {
  expect([usdExact(1_600_000), usdExact(123_456_789), usdExact(0)]).toEqual([
    '$0.0016',
    '$0.123456789',
    '$0.00',
  ]);
});

it('starts a new chat with the first message, and keeps the text when sending fails', async () => {
  backend([message({ id: 'u', role: 'user', text: 'Hello Lumi' }), message({ text: 'Hi Meera' })]);
  let up = false;
  server.use(
    http.post(`${API}/chats`, () =>
      up
        ? HttpResponse.json(chat([]), { status: 201 })
        : HttpResponse.json({ error: { code: 'x', message: 'Not now.', hint: '' } }, { status: 400 }),
    ),
    http.post(`${API}/chats/c1/messages`, () =>
      HttpResponse.json(
        {
          message: message({ id: 'u', role: 'user', text: 'Hello Lumi' }),
          reply: message({ status: 'streaming' }),
        },
        { status: 201 },
      ),
    ),
    http.get(
      `${API}/replies/r1/stream`,
      () => new HttpResponse(sse({ seq: 1, type: 'end', message: message({ text: 'Hi Meera' }) })),
    ),
  );
  const user = userEvent.setup();
  open('/chat');
  const box = await screen.findByLabelText('Message');
  await user.type(box, 'Hello Lumi{Enter}');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  expect(box).toHaveValue('Hello Lumi');
  up = true;
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByText('Hi Meera')).toBeVisible();
  expect(screen.getByLabelText('Message')).toHaveValue('');
});
