import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { getAddress, getToken } from '@/api/connection';

export type Link = 'connected' | 'reconnecting' | 'offline' | 'token';
export type Theme = 'light' | 'dark' | 'system' | 'contrast';
export type Toast = {
  id: number;
  tone: 'ok' | 'warn' | 'bad' | 'info';
  text: string;
  link?: string;
  action?: string;
};

const savedTheme = localStorage.getItem('lumi.theme');
const initialState = {
  signedIn: Boolean(getToken()),
  address: getAddress(),
  link: 'connected' as Link,
  since: Date.now(),
  theme: (['light', 'dark', 'system', 'contrast'].includes(savedTheme ?? '') ? savedTheme : 'light') as Theme,
  toasts: [] as Toast[],
  tries: {} as Record<string, number>,
};
let nextToast = 1;

const session = createSlice({
  name: 'session',
  initialState,
  reducers: {
    signedIn(state, a: PayloadAction<string>) {
      Object.assign(state, { signedIn: true, address: a.payload, link: 'connected', since: Date.now() });
    },
    signedOut(state) {
      state.signedIn = false;
    },
    connectionSeen(state, a: PayloadAction<Link>) {
      if (state.link === a.payload) return;
      if (a.payload === 'connected') state.since = Date.now();
      state.link = a.payload;
    },
    saveTry(state, a: PayloadAction<{ key: string; n: number }>) {
      if (a.payload.n) state.tries[a.payload.key] = a.payload.n;
      else delete state.tries[a.payload.key];
    },
    setTheme(state, a: PayloadAction<Theme>) {
      state.theme = a.payload;
    },
    toast: {
      reducer(state, a: PayloadAction<Toast>) {
        state.toasts = [...state.toasts.slice(-3), a.payload];
      },
      prepare: (t: Omit<Toast, 'id'>) => ({ payload: { ...t, id: nextToast++ } }),
    },
    toastDone(state, a: PayloadAction<number>) {
      state.toasts = state.toasts.filter((t) => t.id !== a.payload);
    },
  },
});
export const { signedIn, signedOut, connectionSeen, saveTry, setTheme, toast, toastDone } = session.actions;
export default session.reducer;
