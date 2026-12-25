import { Link, useSearchParams } from 'react-router';
import { whenWords } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { seconds, usd } from '@/lib/money';
import { Badge, kit, PageHead, Pagination, Select } from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import { isBusy, runWords, useRunsQuery } from './api';
import s from './runs.module.scss';

const kinds: Record<string, string> = {
  chat: 'Replies in Chat',
  meeting: 'Meeting notes',
  workflow: 'Workflows',
  ask: 'Ask box',
};

export default function Runs() {
  const [params, setParams] = useSearchParams();
  const args = {
    kind: params.get('kind') ?? '',
    status: params.get('status') ?? '',
    page: Number(params.get('page') ?? 1),
  };
  const first = useRunsQuery(args);
  const query = useRunsQuery(args, { pollingInterval: first.data?.items.some(isBusy) ? 2000 : 15_000 });
  const zone = useZone();
  const set = (key: string, value: string) =>
    setParams((old) => {
      const p = new URLSearchParams(old);
      if (key !== 'page') p.delete('page');
      if (value) p.set(key, value);
      else p.delete(key);
      return p;
    });
  return (
    <div className={s.col}>
      <PageHead title="Runs" sub="What the assistants and workflows did, step by step">
        <Select
          label="Kind"
          value={args.kind}
          onChange={(v) => set('kind', v)}
          options={[
            { value: '', label: 'All kinds' },
            ...(first.data?.kinds ?? []).map((k) => ({ value: k, label: kinds[k] ?? k })),
          ]}
        />
        <Select
          label="Status"
          value={args.status}
          onChange={(v) => set('status', v)}
          options={[
            { value: '', label: 'Any status' },
            ...Object.entries(runWords).map(([value, [, label]]) => ({ value, label })),
          ]}
        />
      </PageHead>
      <Loaded query={query} what="the runs" rows={8}>
        {(d) =>
          d.total === 0 ? (
            args.kind || args.status ? (
              <StatePanel
                art="search"
                title="No run fits these filters"
                text="Choose another kind or status."
              />
            ) : (
              <StatePanel
                art="list"
                title="No runs yet"
                text="Ask something in Chat, or let Lumi read a meeting. Every run shows up here."
              />
            )
          ) : (
            <div className={kit.tableWrap}>
              <table className={kit.table}>
                <thead>
                  <tr>
                    <th>Run</th>
                    <th>What</th>
                    <th>Started</th>
                    <th>Steps</th>
                    <th>Time</th>
                    <th>Cost</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {d.items.map((r) => (
                    <tr key={r.id}>
                      <td>#{r.id}</td>
                      <td>
                        <Link to={`/runs/${r.id}`}>{r.title}</Link>{' '}
                        {r.relation && (
                          <Badge tone="ai">
                            {r.relation === 'replay' ? 'Replay' : 'Branch'} of #{r.parent}
                          </Badge>
                        )}
                        <br />
                        <small>{r.assistant}</small>
                      </td>
                      <td>{whenWords(r.started_at, zone)}</td>
                      <td>
                        {r.steps_done} of {r.steps_total}
                      </td>
                      <td>{seconds(r.ms)}</td>
                      <td>{usd(r.cost_nano)}</td>
                      <td>
                        <Badge tone={runWords[r.status][0]}>{runWords[r.status][1]}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Pagination
                page={d.page}
                size={d.size}
                total={d.total}
                onPage={(p) => set('page', String(p))}
              />
            </div>
          )
        }
      </Loaded>
    </div>
  );
}
