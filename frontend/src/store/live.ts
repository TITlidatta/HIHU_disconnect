/* Replies that are being written right now. Text arrives in many small pieces; the screen is updated
   at most every 50 ms, so typing and scrolling stay smooth. */
import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { asProblem, type Problem } from '@/api/http';
import { readStream } from '@/api/sse';
import { chatApi, type ActionCard, type Message } from '@/features/chat/api';
import type { AppThunk } from './index';

export type LiveReply = {
  text: string;
  cards: ActionCard[];
  tokens: number;
  cost_nano: number;
  model: string;
  link: 'live' | 'reconnecting' | 'lost';
  /** The connection broke and came back without losing or repeating text. */
  reconnected: boolean;
};
type Event =
  | { seq: number; type: 'text'; text: string }
  | { seq: number; type: 'card'; card: ActionCard }
  | { seq: number; type: 'cost'; tokens: number; cost_nano: number; model: string }
  | { seq: number; type: 'end'; message: Message };

const live = createSlice({
  name: 'live',
  initialState: {} as Record<string, LiveReply>,
  reducers: {
    started(state, { payload: m }: PayloadAction<Message>) {
      state[m.id] = {
        text: m.text,
        cards: m.cards,
        tokens: m.tokens,
        cost_nano: m.cost_nano,
        model: m.model,
        link: 'live',
        reconnected: false,
      };
    },
    grew(
      state,
      {
        payload: p,
      }: PayloadAction<{ id: string; text: string; cards: ActionCard[]; cost: Partial<LiveReply> | null }>,
    ) {
      const r = state[p.id];
      if (!r) return;
      r.text += p.text;
      for (const c of p.cards) {
        const at = r.cards.findIndex((x) => x.key === c.key);
        if (at < 0) r.cards.push(c);
        else r.cards[at] = c;
      }
      Object.assign(r, p.cost);
    },
    linked(state, { payload: p }: PayloadAction<{ id: string; link: LiveReply['link'] }>) {
      const r = state[p.id];
      if (!r) return;
      if (r.link === 'reconnecting' && p.link === 'live') r.reconnected = true;
      r.link = p.link;
    },
    ended(state, a: PayloadAction<string>) {
      delete state[a.payload];
    },
  },
});
export const { started, grew, linked, ended } = live.actions;
export default live.reducer;

const FRAME = 50;
const open = new Map<string, AbortController>();
export const waits = [500, 1000, 2000, 4000, 8000];

/** Follows one reply to its end. After a break it goes on from the last event it has seen. */
export const follow =
  (m: Message): AppThunk<Promise<void>> =>
  async (dispatch, getState) => {
    if (open.has(m.id)) return;
    const control = new AbortController();
    open.set(m.id, control);
    dispatch(started(m));
    let seq = 0;
    let end: Message | null = null;
    let text = '';
    let cards: ActionCard[] = [];
    let cost: Partial<LiveReply> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      if (text || cards.length || cost) dispatch(grew({ id: m.id, text, cards, cost }));
      [text, cards, cost] = ['', [], null];
    };
    const on = (e: Event) => {
      if (e.seq <= seq && e.type !== 'end') return;
      seq = e.seq;
      if (e.type === 'text') text += e.text;
      else if (e.type === 'card') cards.push(e.card);
      else if (e.type === 'cost') cost = { tokens: e.tokens, cost_nano: e.cost_nano, model: e.model };
      else end = e.message;
      timer ??= setTimeout(flush, FRAME);
    };
    try {
      for (let tries = 0; !end;) {
        const before = seq;
        try {
          await readStream<Event>(`/replies/${m.id}/stream?after=${seq}`, control.signal, (e) => {
            if (getState().live[m.id]?.link !== 'live') dispatch(linked({ id: m.id, link: 'live' }));
            on(e);
          });
          if (end) break;
          throw { kind: 'offline', code: 'stream_lost', message: '', hint: '' } satisfies Problem;
        } catch (e) {
          if (asProblem(e).kind !== 'offline' && asProblem(e).kind !== 'slow') throw e;
          flush();
          tries = seq > before ? 1 : tries + 1;
          if (tries > waits.length) throw e;
          dispatch(linked({ id: m.id, link: 'reconnecting' }));
          await new Promise((r) => setTimeout(r, waits[tries - 1]));
          if (control.signal.aborted) return;
        }
      }
      flush();
      if (end) finish(end);
    } catch {
      flush();
      dispatch(linked({ id: m.id, link: 'lost' }));
    } finally {
      open.delete(m.id);
    }
    function finish(message: Message) {
      dispatch(put(message));
      dispatch(ended(m.id));
      dispatch(
        chatApi.util.invalidateTags([
          'Status',
          'Tasks',
          'Notes',
          'Events',
          'Files',
          'Usage',
          { type: 'Chats', id: 'list' },
        ]),
      );
    }
  };

/** Puts one message into the open chat without loading the chat again. */
export const put =
  (message: Message): AppThunk =>
  (dispatch) => {
    dispatch(
      chatApi.util.updateQueryData('chat', message.chat_id, (chat) => {
        const at = chat.messages.findIndex((x) => x.id === message.id);
        if (at < 0) chat.messages.push(message);
        else chat.messages[at] = message;
      }),
    );
  };
export const stopFollowing = (id: string) => open.get(id)?.abort();
