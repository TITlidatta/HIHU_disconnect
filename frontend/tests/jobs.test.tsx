import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect, it } from 'vitest';
import type { Job, JobPage } from '@/features/jobs/api';
import Jobs from '@/features/jobs/Jobs';
import { Uploads } from '@/features/uploads/Uploads';
import { API, show, statusHandler } from './helpers';
import { server } from './setup';

const job = (over: Partial<Job>): Job => ({
  id: 1, kind: 'x', title: 'Import', detail: '', priority: 1, status: 'waiting', progress: 0, note: '', tries: 0, max_tries: 5, run_at: '2026-03-03T10:00:00Z',
  error: '', link: '', finished_at: null, wait_seconds: null, ...over,
}); // prettier-ignore

it('says why a job failed and when it runs again', async () => {
  const page: JobPage = {
    items: [job({ id: 7, status: 'running', progress: 0.62 }), job({ id: 8, status: 'failed', tries: 3, error: 'The disk is full', run_at: new Date(Date.now() + 39_500).toISOString() }), job({ id: 9, status: 'dead', tries: 5, error: 'No access' })],
    total: 3, page: 1, size: 50, counts: { running: 1, waiting: 0, failed: 1, dead: 1, finished: 0 }, finished_today: 12, limit: 2, paused: false, revision: 1,
  }; // prettier-ignore
  let retried = 0;
  server.use(
    statusHandler(),
    http.get(`${API}/jobs`, () => HttpResponse.json(page)),
    http.post(`${API}/jobs/9/retry`, () => HttpResponse.json(job({ id: ++retried }))),
  );
  const user = userEvent.setup();
  show(<Jobs />);
  expect(await screen.findByText('1 of 2 allowed')).toBeVisible();
  expect(screen.getByText(/The disk is full · Next try in \d\d s/)).toBeVisible();
  expect(screen.getByText(/Gave up after 5 tries/)).toBeVisible();
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '62');
  await user.click(screen.getByRole('button', { name: 'Retry job 9' }));
  await waitFor(() => expect(retried).toBe(1));
});

it('sends a file in pieces and goes on from where the backend is', async () => {
  const size = 2.5 * 1024 * 1024;
  const offsets: number[] = [];
  let status = 'uploading';
  const row = () => ({
    id: 'u1',
    name: 'notes.txt',
    size,
    received: 0,
    status,
    reason: '',
    at: '',
    progress: null,
    note: null,
  });
  server.use(
    statusHandler(),
    http.get(`${API}/uploads`, () => HttpResponse.json({ items: offsets.length ? [row()] : [], piece: 1 })),
    http.post(`${API}/uploads`, () => HttpResponse.json(row())),
    http.put(`${API}/uploads/u1`, async ({ request }) => {
      const at = Number(new URL(request.url).searchParams.get('offset'));
      offsets.push(at);
      if (offsets.length === 2)
        return HttpResponse.json(
          { error: { code: 'wrong_offset', message: '', hint: '', received: 512 } },
          { status: 409 },
        );
      const received = at + (await request.arrayBuffer()).byteLength;
      if (received === size) status = 'done';
      return HttpResponse.json({ ...row(), received });
    }),
  );
  const user = userEvent.setup();
  show(<Uploads />);
  await user.upload(screen.getByLabelText('Choose files'), new File([new Uint8Array(size)], 'notes.txt'));
  expect(await screen.findByText('Done', undefined, { timeout: 5000 })).toBeVisible();
  expect(offsets.slice(0, 3)).toEqual([0, 1024 * 1024, 512]);
});
