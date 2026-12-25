import { Link, useParams } from 'react-router';
import { asProblem } from '@/api/http';
import { seconds, usd } from '@/lib/money';
import { useToast } from '@/store';
import { SideBySide } from '@/ui/Diff';
import { Badge, Button, Card, kit, PageHead, type Tone } from '@/ui/kit';
import { Loaded } from '@/ui/states';
import { isBusy, stepWords, useCompareRunsQuery, useKeepRunMutation, type Comparison } from './api';
import s from './runs.module.scss';

const words: Record<Comparison['steps'][number]['result'], [Tone, string]> = {
  same: ['ok', 'Same'],
  changed: ['warn', 'Changed'],
  new: ['info', 'New'],
  missing: ['bad', 'Missing'],
};
const short = (x: Comparison['steps'][number]['a']) =>
  x.status === 'done'
    ? `${seconds(x.ms)}${x.copied ? ' (taken over)' : ''}`
    : stepWords[x.status][1].toLowerCase();
const name = (r: Comparison['a']) =>
  `${r.relation === 'branch' ? 'Branch' : r.relation === 'replay' ? 'Replay' : 'First run'} #${r.id}${r.models.length ? ` · ${r.models.join(', ')}` : ''}`;

export default function CompareRuns() {
  const p = useParams();
  const args = { a: Number(p['id']), b: Number(p['other']) };
  const first = useCompareRunsQuery(args);
  const busy = isBusy(first.data?.a) || isBusy(first.data?.b);
  const query = useCompareRunsQuery(args, { pollingInterval: busy ? 1500 : 0 });
  const [keep, keeping] = useKeepRunMutation();
  const toast = useToast();
  const choose = async (id: number) => {
    const r = await keep(id);
    if (r.error) toast('bad', asProblem(r.error).message);
    else toast('ok', `Run #${id} is the main result now`);
  };
  return (
    <div className={s.col}>
      <PageHead title="Compare replays" sub={`Run #${args.a} and #${args.b}, side by side`}>
        <Link to={`/runs/${args.b}`}>Back to run</Link>
      </PageHead>
      <Loaded query={query} what="the comparison" rows={6}>
        {({ a, b, steps }) => {
          const count = (r: string) => steps.filter((x) => x.result === r).length;
          return (
            <>
              <Card>
                <SideBySide before={a.text} after={b.text} labels={[name(a), name(b)]} />
              </Card>
              <Card>
                <div className={s.totals}>
                  <span>
                    <small>Time</small>
                    <strong>
                      {seconds(a.ms)} → {seconds(b.ms)}
                    </strong>
                  </span>
                  <span>
                    <small>Cost</small>
                    <strong>
                      {usd(a.cost_nano)} → {usd(b.cost_nano)}
                    </strong>
                  </span>
                  <span>
                    <small>Differences</small>
                    <strong>
                      {count('changed')} changed, {count('new')} new
                    </strong>
                  </span>
                  <span className={kit.actions}>
                    {[a, b].map((r) =>
                      r.main ? (
                        <Badge key={r.id} tone="ok">
                          #{r.id} is the main result
                        </Badge>
                      ) : (
                        <Button
                          key={r.id}
                          variant="primary"
                          disabled={r.status !== 'done'}
                          loading={keeping.isLoading && 'Saving'}
                          onClick={() => void choose(r.id)}
                        >
                          Keep #{r.id} as the main result
                        </Button>
                      ),
                    )}
                  </span>
                </div>
              </Card>
              <div className={kit.tableWrap}>
                <table className={kit.table}>
                  <thead>
                    <tr>
                      <th>Step</th>
                      <th>#{a.id}</th>
                      <th>#{b.id}</th>
                      <th>Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {steps.map((x) => (
                      <tr key={x.key}>
                        <td>
                          <strong>{x.label}</strong>
                        </td>
                        <td>{short(x.a)}</td>
                        <td>{short(x.b)}</td>
                        <td>
                          <Badge tone={words[x.result][0]}>{words[x.result][1]}</Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          );
        }}
      </Loaded>
    </div>
  );
}
