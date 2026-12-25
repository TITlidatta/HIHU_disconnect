import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import Palette, { rank, Shortcuts } from '@/app/Palette';
import { jumps, listen } from '@/app/shortcuts';
import { API, show, statusHandler } from './helpers';
import { server } from './setup';

const Where = () => {
  const at = useLocation();
  return <output aria-label="where">{at.pathname + at.search}</output>;
};
const where = () => screen.getByLabelText('where').textContent;
const close = vi.fn();
beforeEach(() => {
  close.mockClear();
  server.use(
    statusHandler(),
    http.get(`${API}/tasks`, ({ request }) => {
      const q = new URL(request.url).searchParams.get('q')!;
      const items = q.includes('roll') ? [{ id: 'T1', title: 'Check the rollback plan' }] : [];
      return HttpResponse.json({ items, total: items.length, counts: {}, projects: [] });
    }),
    http.get(`${API}/notes`, () => HttpResponse.json({ items: [], total: 0, counts: {} })),
    http.get(`${API}/chats`, () => HttpResponse.json({ items: [], total: 0 })),
    http.get(`${API}/workflows`, () => HttpResponse.json({ items: [] })),
  );
});
const open = () =>
  show(
    <>
      <Palette onClose={close} onHelp={() => {}} />
      <Where />
    </>,
  );

it('finds words by their beginning, and names that begin with them first', () => {
  expect([rank('no', 'Notes'), rank('cost', 'Usage & cost'), rank('night', 'Dark theme', 'night'), rank('ro', 'Approvals')]).toEqual([3, 2, 1, 0]);
}); // prettier-ignore

it('jumps to a screen with the keyboard alone', async () => {
  const user = userEvent.setup();
  open();
  const box = screen.getByRole('combobox', { name: 'Ask or search' });
  await waitFor(() => expect(box).toHaveFocus());
  await user.keyboard('note');
  const first = screen.getAllByRole('option')[0]!;
  expect(first).toHaveTextContent('Notes');
  expect(box).toHaveAttribute('aria-activedescendant', first.id);
  await user.keyboard('{Enter}');
  expect(close).toHaveBeenCalled();
  expect(where()).toBe('/notes');
});

it('finds a task, and can always ask instead', async () => {
  const user = userEvent.setup();
  open();
  await user.type(screen.getByRole('combobox'), 'rollback');
  expect(await screen.findByRole('option', { name: 'Check the rollback plan' })).toBeVisible();
  await user.keyboard('{ArrowUp}{Enter}'); // from the first row up to the last one
  expect(where()).toBe('/ask?q=rollback');
});

it('single keys do nothing while someone types, and work otherwise', async () => {
  const did = { palette: vi.fn(), help: vi.fn(), go: vi.fn() };
  const Page = () => {
    const [q, setQ] = useState('');
    useEffect(() => listen(did), []);
    return (
      <main>
        <input type="search" aria-label="Search tasks" value={q} onChange={(e) => setQ(e.target.value)} />
      </main>
    );
  };
  const user = userEvent.setup();
  show(<Page />);
  await user.keyboard('gt');
  expect(did.go).toHaveBeenCalledWith('/tasks');
  await user.keyboard('/');
  expect(screen.getByRole('searchbox')).toHaveFocus();
  await user.keyboard('gn?/');
  expect(screen.getByRole('searchbox')).toHaveValue('gn?/');
  expect(did.go).toHaveBeenCalledTimes(1);
  expect(did.help).not.toHaveBeenCalled();
  act(() => screen.getByRole('searchbox').blur());
  await user.keyboard('?');
  expect(did.help).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
  expect(did.palette).toHaveBeenCalledTimes(1);
});

it('lists every jump on the help screen', () => {
  show(<Shortcuts onClose={close} />);
  const all = within(screen.getByRole('dialog', { name: 'Keyboard shortcuts' }));
  for (const [, name] of Object.values(jumps)) expect(all.getByText(name)).toBeVisible();
});
