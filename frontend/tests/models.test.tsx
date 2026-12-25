import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect, it } from 'vitest';
import Models from '@/features/models/Models';
import { LineChart, ticks } from '@/ui/Chart';
import { API, show, statusHandler } from './helpers';
import { server } from './setup';

const model = (id: string, place: number | null) => ({
  id,
  label: id,
  provider: 'Anthropic',
  input_nano: 4e9,
  output_nano: 2e10,
  context: 1_000_000,
  long_from: 0,
  long_input_nano: 0,
  long_output_nano: 0,
  place,
  status: 'available',
  why: '',
  at: null,
});

it('keeps the default and says what was checked when the new model does not work', async () => {
  server.use(
    statusHandler(),
    http.get(`${API}/models`, () =>
      HttpResponse.json({ items: [model('claude-opus-5-6', 0), model('claude-haiku-5-5', 1)], timeout: 60 }),
    ),
    http.post(`${API}/models/default`, () =>
      HttpResponse.json({
        ok: false,
        default: 'claude-opus-5-6',
        checks: [
          { label: 'Model exists in the list', ok: true, detail: '' },
          { label: 'Test call', ok: false, detail: 'No answer after 20 s' },
        ],
      }),
    ),
  );
  const user = userEvent.setup();
  show(<Models />);
  expect(await screen.findAllByText('$20.00')).toHaveLength(2);
  await user.click(screen.getByRole('button', { name: 'Make claude-haiku-5-5 the default' }));
  const dialog = await screen.findByRole('dialog', { name: 'Cannot make claude-haiku-5-5 the default' });
  expect(dialog).toHaveTextContent('The default stays claude-opus-5-6');
  expect(dialog).toHaveTextContent('Test call: No answer after 20 s');
});

it('draws a chart that can be read with the keyboard and as a table', async () => {
  expect([ticks(0), ticks(7), ticks(0.42)].map((t) => t.length)).toEqual([2, 5, 4]);
  const user = userEvent.setup();
  show(
    <LineChart
      title="Cost"
      summary="Sum."
      points={[
        { label: 'Mon', value: 1 },
        { label: 'Tue', value: 3 },
      ]}
      format={(n) => `$${n}`}
    />,
  );
  await user.tab();
  await user.tab();
  await user.keyboard('{ArrowRight}{ArrowRight}');
  expect(screen.getByText('Tue: $3')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Show table' }));
  expect(screen.getByRole('cell', { name: '$3' })).toBeVisible();
});
