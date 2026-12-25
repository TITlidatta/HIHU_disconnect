import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { asProblem } from '@/api/http';
import { useModelsQuery } from '@/features/models/api';
import { timeOf } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { seconds, usd } from '@/lib/money';
import { useToast } from '@/store';
import { Dialog } from '@/ui/Dialog';
import { Icon } from '@/ui/Icon';
import { Badge, Button, Card, Field, kit, PageHead } from '@/ui/kit';
import { Loaded } from '@/ui/states';
import {
  isBusy,
  runWords,
  stepWords,
  useBranchRunMutation,
  useReplayRunMutation,
  useResumeRunMutation,
  useRunQuery,
  type RunDetail,
  type RunStep,
} from './api';
import s from './runs.module.scss';

const time = (x: RunStep) =>
  x.copied
    ? 'taken from the earlier run'
    : x.status === 'done'
      ? `${seconds(x.ms)}${x.ai ? ` · ${usd(x.cost_nano)}` : ''}`
      : x.status === 'failed'
        ? `stopped after ${seconds(x.ms)}`
        : x.status === 'paused'
          ? 'waits for the failed step'
          : '';

/** Steps that do not wait for each other sit side by side. */
export function Timeline({
  steps,
  chosen,
  onChoose,
}: {
  steps: RunStep[];
  chosen: string;
  onChoose: (key: string) => void;
}) {
  const layers = [...new Set(steps.map((x) => x.layer))]
    .sort((a, b) => a - b)
    .map((n) => steps.filter((x) => x.layer === n));
  return (
    <ol className={s.timeline}>
      {layers.map((layer) => {
        const failed = layer.filter((x) => x.status === 'failed').length;
        return (
          <li key={layer[0]!.key}>
            <div
              className={s.layer}
              role={layer.length > 1 ? 'group' : undefined}
              aria-label={layer.length > 1 ? `${layer.length} steps in parallel` : undefined}
            >
              {layer.map((x) => (
                <button
                  key={x.key}
                  type="button"
                  className={s.step}
                  data-status={x.status}
                  aria-pressed={chosen === x.key}
                  onClick={() => onChoose(x.key)}
                >
                  <Icon name={x.status === 'failed' ? 'triangle-alert' : x.icon} />
                  <span>
                    <strong>{x.label}</strong>
                    <small>{time(x)}</small>
                  </span>
                  <Badge tone={stepWords[x.status][0]}>{stepWords[x.status][1]}</Badge>
                </button>
              ))}
            </div>
            {layer.length > 1 && failed > 0 && (
              <p className={s.note}>
                {layer.length} steps ran in parallel. {failed} failed; the others kept going.
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function BranchDialog({ run, step, onClose }: { run: RunDetail; step: RunStep; onClose: () => void }) {
  const [text, setText] = useState(run.options.instructions?.[step.key] ?? '');
  const [model, setModel] = useState('');
  const models = useModelsQuery();
  const [branch, busy] = useBranchRunMutation();
  const navigate = useNavigate();
  const toast = useToast();
  const send = async () => {
    const r = await branch({ id: run.id, step: step.key, instructions: text, model });
    if (r.error) return toast('bad', asProblem(r.error).message);
    onClose();
    void navigate(`/runs/${r.data.id}`);
  };
  return (
    <Dialog
      title={`Branch from “${step.label}”`}
      sub="Everything before this step is taken over. This step and what follows run again. The first run stays as it is."
      icon="git-branch"
      tone="ai"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy.isLoading && 'Starting'} onClick={() => void send()}>
            Start branch
          </Button>
        </>
      }
    >
      <div className={s.form}>
        {step.ai && (
          <Field label="What should be different?" help="Added to the instructions of this step">
            {(p) => (
              <textarea
                {...p}
                rows={4}
                value={text}
                maxLength={4000}
                placeholder="For example: name an owner for every action"
                onChange={(e) => setText(e.target.value)}
              />
            )}
          </Field>
        )}
        <Field label="Model">
          {(p) => (
            <select {...p} value={model} onChange={(e) => setModel(e.target.value)}>
              <option value="">Same as before</option>
              {models.data?.items.map((m) => (
                <option key={m.id}>{m.id}</option>
              ))}
            </select>
          )}
        </Field>
      </div>
    </Dialog>
  );
}

function StepPanel({ run, step }: { run: RunDetail; step: RunStep }) {
  const zone = useZone();
  const [branching, setBranching] = useState(false);
  const [resume, resuming] = useResumeRunMutation();
  const [replay, replaying] = useReplayRunMutation();
  const navigate = useNavigate();
  const toast = useToast();
  const goOn = async () => {
    const r = await resume(run.id);
    if (r.error) toast('bad', asProblem(r.error).message);
  };
  const again = async () => {
    const r = await replay(run.id);
    if (r.error) return toast('bad', asProblem(r.error).message);
    void navigate(`/runs/${r.data.id}`);
  };
  const busy = isBusy(run);
  return (
    <Card
      title={step.label}
      actions={<Badge tone={stepWords[step.status][0]}>{stepWords[step.status][1]}</Badge>}
    >
      <span>
        Run #{run.id} · {step.started_at ? `started ${timeOf(step.started_at, zone)}` : 'not started'} · step{' '}
        {step.n + 1} of {run.steps.length}
      </span>
      {step.error && (
        <>
          <span className={s.label}>Error</span>
          <div className={s.error}>{step.error}</div>
        </>
      )}
      {step.text && step.status !== 'failed' && (
        <>
          <span className={s.label}>Result</span>
          <div className={s.result} tabIndex={0}>
            {step.text}
          </div>
        </>
      )}
      {step.input && (
        <>
          <span className={s.label}>Input (first lines)</span>
          <pre className={s.input} tabIndex={0}>
            {step.input}
          </pre>
        </>
      )}
      <div className={kit.actions}>
        {run.can_replay ? (
          <>
            {!busy && run.status !== 'done' && (
              <Button
                variant="primary"
                icon="play"
                loading={resuming.isLoading && 'Starting'}
                onClick={() => void goOn()}
              >
                Resume from here
              </Button>
            )}
            <Button
              icon="rotate-ccw"
              disabled={busy}
              loading={replaying.isLoading && 'Starting'}
              onClick={() => void again()}
            >
              Replay run
            </Button>
            <Button icon="git-branch" disabled={busy} onClick={() => setBranching(true)}>
              Branch with changes
            </Button>
          </>
        ) : (
          run.link && <Link to={run.link}>Open where it ran</Link>
        )}
      </div>
      {branching && <BranchDialog run={run} step={step} onClose={() => setBranching(false)} />}
    </Card>
  );
}

export default function Run() {
  const id = Number(useParams()['id']);
  const first = useRunQuery(id);
  const query = useRunQuery(id, { pollingInterval: isBusy(first.data) ? 1000 : 0 });
  const [chosen, setChosen] = useState('');
  return (
    <div className={s.col} key={id}>
      <Loaded query={query} what="this run" rows={6}>
        {(run) => {
          const step =
            run.steps.find((x) => x.key === chosen) ??
            run.steps.find((x) => x.status === 'failed') ??
            run.steps.at(-1)!;
          return (
            <>
              <PageHead title="Runs" sub={`Run #${run.id} · ${run.title}`}>
                <Link to="/runs">All runs</Link>
                <span role="status">
                  <Badge tone={runWords[run.status][0]}>{runWords[run.status][1]}</Badge>
                </span>
              </PageHead>
              <div className={s.two}>
                <div className={s.col}>
                  <Card>
                    <Timeline steps={run.steps} chosen={step.key} onChoose={setChosen} />
                  </Card>
                  <Card>
                    <div className={s.totals}>
                      <span>
                        <small>Time</small>
                        <strong>{seconds(run.ms)}</strong>
                      </span>
                      <span>
                        <small>Cost</small>
                        <strong>{usd(run.cost_nano)}</strong>
                      </span>
                      <span>
                        <small>Model</small>
                        <strong>{run.models.join(', ') || 'None'}</strong>
                      </span>
                      {run.link && <Link to={run.link}>Open the result</Link>}
                    </div>
                  </Card>
                </div>
                <div className={s.col}>
                  <StepPanel key={step.key} run={run} step={step} />
                  {run.family.length > 1 && (
                    <Card title="Runs of the same work">
                      <div className={kit.rows}>
                        {run.family.map((f) => (
                          <div key={f.id}>
                            <div className={kit.main}>
                              {f.id === run.id ? (
                                <strong>#{f.id} (this one)</strong>
                              ) : (
                                <Link to={`/runs/${f.id}`}>#{f.id}</Link>
                              )}
                              <small>
                                {f.relation === 'branch'
                                  ? 'Branch'
                                  : f.relation === 'replay'
                                    ? 'Replay'
                                    : 'First run'}
                              </small>
                            </div>
                            {f.main === 1 && <Badge tone="ok">Main result</Badge>}
                            {f.id !== run.id && (
                              <Link
                                to={`/runs/${Math.min(f.id, run.id)}/compare/${Math.max(f.id, run.id)}`}
                                aria-label={`Compare with run ${f.id}`}
                              >
                                Compare
                              </Link>
                            )}
                          </div>
                        ))}
                      </div>
                    </Card>
                  )}
                </div>
              </div>
            </>
          );
        }}
      </Loaded>
    </div>
  );
}
