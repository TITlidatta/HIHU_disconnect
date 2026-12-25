import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { asProblem } from '@/api/http';
import { isBusy, runWords } from '@/features/runs/api';
import { whenWords } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { usd } from '@/lib/money';
import { useToast } from '@/store';
import { WordDiff } from '@/ui/Diff';
import { Icon } from '@/ui/Icon';
import { Badge, Button, Card, kit, PageHead, Select, Switch } from '@/ui/kit';
import { Loaded } from '@/ui/states';
import {
  useRestoreVersionMutation, useSwitchTriggerMutation, useSwitchWorkflowMutation, useVersionsQuery, useWorkflowQuery, useWorkflowRunsQuery,
  useWorkflowsQuery, type Version, type Workflow,
} from './api'; // prettier-ignore
import { triggerKinds, triggerWords } from './graph';
import { RunButton } from './RunButton';
import s from './workflows.module.scss';

function Compare({ id, items }: { id: string; items: Version[] }) {
  const newest = items[0]!.n;
  const [a, setA] = useState(0);
  const [b, setB] = useState(0);
  const [restore, busy] = useRestoreVersionMutation();
  const toast = useToast();
  const zone = useZone();
  const old = items.find((v) => v.n === a) ?? items[1] ?? items[0]!;
  const now = items.find((v) => v.n === b) ?? items[0]!;
  const options = items.map((v) => ({
    value: String(v.n),
    label: `v${v.n}${v.current ? ' (current)' : ''}`,
  }));
  return (
    <>
      <Card title="Versions" className={s.inVersions}>
        <ul className={s.versions}>
          {items.map((v) => (
            <li key={v.n}>
              <button
                type="button"
                aria-pressed={v.n === old.n || v.n === now.n}
                onClick={() => {
                  // Clicking a version compares it with the newest; the newest is compared with the one before.
                  setA(v.n === newest ? (items[1]?.n ?? v.n) : v.n);
                  setB(newest);
                }}
              >
                <b>v{v.n}</b>
                <span>
                  <strong>{v.note}</strong>
                  <small>{whenWords(v.at, zone)}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Card>
      <Card
        title="Compare"
        className={s.inCompare}
        actions={
          <span className={s.line}>
            <Select label="From" value={String(old.n)} onChange={(v) => setA(Number(v))} options={options} />
            <Icon name="arrow-right" size={16} />
            <Select label="To" value={String(now.n)} onChange={(v) => setB(Number(v))} options={options} />
            {!old.current && (
              <Button
                size="sm"
                icon="undo-2"
                loading={busy.isLoading && 'Restoring'}
                onClick={async () => {
                  const r = await restore({ id, n: old.n });
                  if (r.error) return toast('bad', asProblem(r.error).message);
                  setA(0);
                  setB(0);
                  toast('ok', `Version ${old.n} is back, as version ${r.data.version}`);
                }}
              >
                Restore v{old.n}
              </Button>
            )}
          </span>
        }
      >
        {old.text === now.text ? (
          <span className={s.muted}>The steps are the same in both.</span>
        ) : (
          <WordDiff
            before={old.text}
            after={now.text}
            label={`Version ${old.n} compared with version ${now.n}`}
          />
        )}
      </Card>
    </>
  );
}

function Runs({ id }: { id: string }) {
  const first = useWorkflowRunsQuery(id);
  const query = useWorkflowRunsQuery(id, { pollingInterval: first.data?.items.some(isBusy) ? 2000 : 15_000 });
  const zone = useZone();
  return (
    <Card title="Run history" className={s.inRuns}>
      <Loaded query={query} what="the runs" rows={3}>
        {({ items }) =>
          items.length ? (
            <div className={kit.tableWrap}>
              <table className={kit.table}>
                <thead>
                  <tr>
                    <th>Run</th>
                    <th>Version</th>
                    <th>Result</th>
                    <th>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <Link to={`/runs/${r.id}`}>#{r.id}</Link>
                        <br />
                        <small>{whenWords(r.started_at, zone)}</small>
                      </td>
                      <td>
                        {r.version ? `v${r.version}` : 'Not saved'} · {r.trigger}
                      </td>
                      <td>
                        <Badge tone={runWords[r.status][0]}>{runWords[r.status][1]}</Badge>{' '}
                        {r.simulated && <Badge tone="ai">Simulation</Badge>}
                      </td>
                      <td>
                        {r.note || `${r.steps_done} ${r.steps_done === 1 ? 'step' : 'steps'}`} ·{' '}
                        {usd(r.cost_nano)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <span className={s.muted}>It did not run yet.</span>
          )
        }
      </Loaded>
    </Card>
  );
}

function Starts({ w }: { w: Workflow }) {
  const [turn, turning] = useSwitchTriggerMutation();
  const [all] = useSwitchWorkflowMutation();
  const toast = useToast();
  const zone = useZone();
  const names = new Map(useWorkflowsQuery().data?.items.map((x) => [x.id, x.name]));
  const triggers = w.graph.steps.flatMap((x) => x.triggers);
  return (
    <Card
      title="What starts it"
      className={s.inStarts}
      actions={
        <Switch
          label="Workflow on"
          on={w.enabled}
          onChange={async (on) => {
            const r = await all({ id: w.id, on });
            if (r.error) toast('bad', `${asProblem(r.error).message} ${asProblem(r.error).hint}`);
          }}
        />
      }
    >
      <p className={s.muted}>
        {w.enabled
          ? w.next_at
            ? `On. Next: ${whenWords(w.next_at, zone)}.`
            : 'On.'
          : 'The workflow is off. Nothing starts it but you.'}
      </p>
      {triggers.map((t) => (
        <div key={t.id} className={s.start}>
          <Icon name={triggerKinds[t.kind].icon} />
          <span>
            <strong>{triggerKinds[t.kind].name}</strong>
            <small>{triggerWords(t, { workflows: names, tools: new Map() })}</small>
          </span>
          <Switch
            label={`${triggerKinds[t.kind].name} on`}
            on={t.on}
            disabled={turning.isLoading}
            onChange={async (on) => {
              const r = await turn({ id: w.id, trigger: t.id, on });
              if (r.error) toast('bad', asProblem(r.error).message);
            }}
          />
        </div>
      ))}
      {triggers.length === 0 && <span className={s.muted}>No starts yet. Add them on the trigger step.</span>}
    </Card>
  );
}

export default function History() {
  const id = useParams()['id']!;
  const query = useWorkflowQuery(id);
  const versions = useVersionsQuery(id);
  const navigate = useNavigate();
  return (
    <div className={s.col}>
      <Loaded query={query} what="this workflow" rows={6}>
        {(w) => (
          <>
            <PageHead
              title={`${w.name} · versions, triggers & history`}
              sub="How this routine changed, what starts it, and what it did"
            >
              <RunButton id={w.id} name={w.name} />
              <Button icon="workflow" onClick={() => void navigate(`/workflows/${w.id}`)}>
                Open builder
              </Button>
            </PageHead>
            <div className={s.history}>
              <Loaded query={versions} what="the versions" rows={4}>
                {({ items }) => <Compare id={w.id} items={items} />}
              </Loaded>
              <Runs id={w.id} />
              <Starts w={w} />
            </div>
          </>
        )}
      </Loaded>
    </div>
  );
}
