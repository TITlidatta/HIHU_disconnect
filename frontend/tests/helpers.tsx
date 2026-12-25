import { render } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import type { Status } from '@/api/system';
import { makeStore } from '@/store';

export const API = 'http://127.0.0.1:8000/api';
export const status: Status = {
  version: '1.0.0', started_at: '2026-03-03T03:00:00Z', now: '2026-03-03T15:40:00Z', llm_key: true, user_name: 'Meera Iyer',
  timezone: 'Asia/Kolkata', week_start: 'monday', revisions: {}, dry_run: false, active_jobs: 0, pending_approvals: 0,
  cost_today_nano: 420_000_000, unseen: 0, notices: [],
}; // prettier-ignore
export const statusHandler = (over: Partial<Status> = {}) =>
  http.get(`${API}/status`, () => HttpResponse.json({ ...status, ...over }));

export function show(ui: ReactNode, path = '/') {
  localStorage.setItem('lumi.address', '127.0.0.1:8000');
  const store = makeStore();
  const view = render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </Provider>,
  );
  return { store, ...view };
}
