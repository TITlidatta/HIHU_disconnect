import { useState } from 'react';
import { asProblem } from '@/api/http';
import { compact, usd } from '@/lib/money';
import { useToast } from '@/store';
import { Dialog } from '@/ui/Dialog';
import { Icon } from '@/ui/Icon';
import { Badge, Button, Card, IconButton, kit, LinkButton, Notice, PageHead, type Tone } from '@/ui/kit';
import { Loaded } from '@/ui/states';
import {
  useMakeDefaultMutation,
  useModelsQuery,
  useRefreshModelsMutation,
  useSetOrderMutation,
  type DefaultCheck,
  type Model,
} from './api';
import s from './models.module.scss';

const states: Record<Model['status'], [Tone, string]> = {
  available: ['ok', 'Available'],
  unavailable: ['warn', 'Not available'],
  unknown: ['idle', 'Not checked'],
  no_key: ['idle', 'No key'],
};

function Failed({
  model,
  result,
  busy,
  onAgain,
  onClose,
}: {
  model: string;
  result: DefaultCheck;
  busy: boolean;
  onAgain: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title={`Cannot make ${model} the default`}
      sub={`The backend tried it just now and it did not work. The default stays ${result.default}.`}
      icon="circle-x"
      tone="bad"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button icon="refresh-cw" loading={busy && 'Checking'} onClick={onAgain}>
            Try again
          </Button>
        </>
      }
    >
      <div className={s.checks}>
        <strong>What was checked</strong>
        <ul>
          {result.checks.map((c) => (
            <li key={c.label}>
              <Icon name={c.ok ? 'check' : 'x'} />
              <span>
                <span className="sr-only">{c.ok ? 'Passed: ' : 'Failed: '}</span>
                {c.label}
                {c.detail && `: ${c.detail}`}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

export default function Models() {
  const query = useModelsQuery();
  const [makeDefault, making] = useMakeDefaultMutation();
  const [setOrder] = useSetOrderMutation();
  const [refresh, refreshing] = useRefreshModelsMutation();
  const [failed, setFailed] = useState<{ model: string; result: DefaultCheck } | null>(null);
  const toast = useToast();

  const choose = async (model: string) => {
    const r = await makeDefault(model);
    if (r.error) return toast('bad', asProblem(r.error).message);
    if (r.data.ok) {
      setFailed(null);
      toast('ok', `${model} is the default now`);
    } else setFailed({ model, result: r.data });
  };
  const reorder = async (ids: string[]) => {
    const r = await setOrder(ids);
    if (r.error) toast('bad', asProblem(r.error).message);
  };
  const reload = async () => {
    const r = await refresh();
    if (r.error) toast('bad', `${asProblem(r.error).message} ${asProblem(r.error).hint}`);
    else toast('ok', 'The list is up to date');
  };
  return (
    <div className={s.col}>
      <PageHead title="Models" sub="Prices, the default model and what happens when it does not answer">
        <Button
          variant="ghost"
          icon="refresh-cw"
          loading={refreshing.isLoading && 'Refreshing'}
          onClick={() => void reload()}
        >
          Refresh list
        </Button>
      </PageHead>
      <Loaded query={query} what="the models" rows={6}>
        {({ items, timeout }) => {
          const used = items.filter((m) => m.place !== null);
          const ids = used.map((m) => m.id);
          const swap = (i: number, by: number) => {
            const next = [...ids];
            [next[i], next[i + by]] = [next[i + by]!, next[i]!];
            void reorder(next);
          };
          return (
            <>
              {items[0]?.status === 'no_key' && (
                <Notice tone="warn" icon="key-round" boxed>
                  <strong>There is no API key yet.</strong> Add ANTHROPIC_API_KEY to the .env file and restart
                  Lumi.
                </Notice>
              )}
              <div className={kit.tableWrap}>
                <table className={kit.table}>
                  <thead>
                    <tr>
                      <th>Provider</th>
                      <th>Model</th>
                      <th>Input / 1M</th>
                      <th>Output / 1M</th>
                      <th>Context</th>
                      <th>Role</th>
                      <th>Status</th>
                      <th>
                        <span className="sr-only">Action</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((m) => (
                      <tr key={m.id}>
                        <td>{m.provider}</td>
                        <td>
                          <strong>{m.id}</strong>
                          {m.long_from > 0 && (
                            <small>
                              <br />
                              Above {compact(m.long_from)} tokens: {usd(m.long_input_nano, 2)} in,{' '}
                              {usd(m.long_output_nano, 2)} out
                            </small>
                          )}
                        </td>
                        <td className={s.mono}>{usd(m.input_nano, 2)}</td>
                        <td className={s.mono}>{usd(m.output_nano, 2)}</td>
                        <td>{compact(m.context)}</td>
                        <td>
                          {m.place === 0 ? (
                            <Badge tone="ok">Default</Badge>
                          ) : (
                            m.place !== null && <Badge tone="info">Fallback {m.place}</Badge>
                          )}
                        </td>
                        <td title={m.why}>
                          <Badge tone={states[m.status][0]}>{states[m.status][1]}</Badge>
                        </td>
                        <td>
                          {m.place !== 0 && (
                            <Button
                              size="sm"
                              aria-label={`Make ${m.id} the default`}
                              loading={making.isLoading && making.originalArgs === m.id && 'Checking'}
                              disabled={making.isLoading}
                              onClick={() => void choose(m.id)}
                            >
                              Make default
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Card title="Fallback order">
                <div className={kit.rows}>
                  {used.map((m, i) => (
                    <div key={m.id}>
                      <div className={kit.main}>
                        <strong>
                          {i + 1} · {m.id}
                        </strong>
                        <small>
                          {i === 0
                            ? 'Default'
                            : i === used.length - 1 && i > 1
                              ? 'Last resort'
                              : `After an error or ${timeout} s without an answer`}
                        </small>
                      </div>
                      {i > 0 && (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Move ${m.id} up`}
                            disabled={i < 2}
                            onClick={() => swap(i, -1)}
                          >
                            Up
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Move ${m.id} down`}
                            disabled={i === used.length - 1}
                            onClick={() => swap(i, 1)}
                          >
                            Down
                          </Button>
                          <IconButton
                            label={`Do not use ${m.id}`}
                            icon="x"
                            onClick={() => void reorder(ids.filter((x) => x !== m.id))}
                          />
                        </>
                      )}
                    </div>
                  ))}
                  {items
                    .filter((m) => m.place === null)
                    .map((m) => (
                      <div key={m.id}>
                        <div className={kit.main}>
                          <small>{m.id} is not used</small>
                        </div>
                        <LinkButton onClick={() => void reorder([...ids, m.id])}>
                          Add {m.label} as a fallback
                        </LinkButton>
                      </div>
                    ))}
                </div>
              </Card>
            </>
          );
        }}
      </Loaded>
      {failed && (
        <Failed
          {...failed}
          busy={making.isLoading}
          onAgain={() => void choose(failed.model)}
          onClose={() => setFailed(null)}
        />
      )}
    </div>
  );
}
