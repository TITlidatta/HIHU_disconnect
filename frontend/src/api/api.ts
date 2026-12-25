import { createApi, type BaseQueryFn } from '@reduxjs/toolkit/query/react';
import { connectionSeen, saveTry } from '@/store/session';
import { asProblem, call, newKey, type Problem } from './http';

export type Args = {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  timeout?: number;
  /** Editors pass a key to show "Retrying 2 of 3" next to the record. */
  saveKey?: string;
};
export const MAX_TRIES = 3;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const baseQuery: BaseQueryFn<Args | string, unknown, Problem> = async (args, { signal, dispatch }) => {
  const a: Args = typeof args === 'string' ? { url: args } : args;
  const writes = a.method !== undefined && a.method !== 'GET';
  // One key for all tries of one save: the backend answers a repeat with the first result, so no duplicates.
  const idempotencyKey = writes ? newKey() : undefined;
  for (let n = 1; ; n++) {
    try {
      const r = await call(a.url, { ...a, signal, ...(idempotencyKey && { idempotencyKey }) });
      dispatch(connectionSeen('connected'));
      if (a.saveKey) dispatch(saveTry({ key: a.saveKey, n: 0 }));
      return { data: await r.json() };
    } catch (e) {
      const p = asProblem(e);
      if (p.kind === 'cancelled') return { error: p };
      if (p.kind === 'offline')
        dispatch(connectionSeen(writes && n < MAX_TRIES ? 'reconnecting' : 'offline'));
      else if (p.kind === 'token') dispatch(connectionSeen('token'));
      else if (p.status) dispatch(connectionSeen('connected'));
      const again = writes && n < MAX_TRIES && ['offline', 'slow', 'server'].includes(p.kind);
      if (!again) {
        if (a.saveKey) dispatch(saveTry({ key: a.saveKey, n: 0 }));
        return { error: p };
      }
      if (a.saveKey) dispatch(saveTry({ key: a.saveKey, n: n + 1 }));
      await wait(400 * 2 ** n);
    }
  }
};

export const api = createApi({
  reducerPath: 'api',
  baseQuery,
  tagTypes: [
    'Status', 'Settings', 'Tasks', 'Notes', 'Events', 'Folders', 'Files', 'Chats', 'Jobs', 'Reminders', 'Uploads', 'Models',
    'Usage', 'Documents', 'Assistants', 'Meetings', 'Presentations', 'Emails', 'Runs', 'Memory', 'Approvals', 'Rules', 'Audit',
    'Privacy', 'Workflows', 'Quality',
  ],
  keepUnusedDataFor: 300,
  endpoints: () => ({}),
}); // prettier-ignore

export const qs = (params: Record<string, string | number | boolean | undefined | null>) => {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== null && v !== '') out.set(k, String(v));
  const text = out.toString();
  return text ? `?${text}` : '';
};
