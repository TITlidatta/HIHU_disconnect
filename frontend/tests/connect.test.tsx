import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { bannersFor } from '@/app/Banner';
import { Connect } from '@/features/connect/Connect';
import { API, show, statusHandler } from './helpers';
import { server } from './setup';

async function fill(address: string, token: string) {
  const user = userEvent.setup();
  const box = screen.getByLabelText(/Backend address/);
  await user.clear(box);
  await user.type(box, address);
  await user.type(screen.getByLabelText(/Access token/), token);
  await user.click(screen.getByRole('button', { name: 'Connect' }));
  return user;
}

describe('Connect', () => {
  it('explains a wrong port', async () => {
    server.use(http.get('http://127.0.0.1:8001/api/status', () => HttpResponse.error()));
    show(<Connect />);
    await fill('127.0.0.1:8001', 'abc');
    expect(await screen.findByText('Nothing answered at 127.0.0.1:8001.')).toBeVisible();
    expect(screen.getByText(/Start the backend/)).toBeVisible();
  });
  it('finds the space at the end of a pasted token and fixes it', async () => {
    server.use(statusHandler());
    const { store } = show(<Connect />);
    const user = await fill('127.0.0.1:8000', 'abc ');
    expect(await screen.findByText(/There is a space/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Remove the space' }));
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(store.getState().session.signedIn).toBe(true));
    expect(sessionStorage.getItem('lumi.token')).toBe('abc');
    expect(JSON.stringify(store.getState())).not.toContain('abc');
    expect(location.href).not.toContain('abc');
  });
  it('shows a rejected token differently from an unreachable backend', async () => {
    server.use(
      http.get(`${API}/status`, () =>
        HttpResponse.json({ error: { code: 'bad_token', message: 'x', hint: '' } }, { status: 401 }),
      ),
    );
    show(<Connect />);
    await fill('127.0.0.1:8000', 'wrong');
    expect(await screen.findByText('The token was rejected.')).toBeVisible();
    expect(screen.queryByText(/Start the backend/)).toBeNull();
  });
  it('refuses any address that is not this computer', async () => {
    show(<Connect />);
    await fill('evil.example:80', 'abc');
    expect(await screen.findByText(/Use this computer/)).toBeVisible();
  });
});

it('puts the most serious banner first', () => {
  const nothing = () => undefined;
  const list = bannersFor({
    link: 'offline',
    llmKey: false,
    dryRun: true,
    retry: nothing,
    updateToken: nothing,
    howToFix: nothing,
    dryRunOff: nothing,
  });
  expect(list.map((b) => b.id)).toEqual(['offline', 'key', 'dry']);
});
