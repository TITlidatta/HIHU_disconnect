import { useNavigate, useSearchParams } from 'react-router';
import { asProblem } from '@/api/http';
import { useNow } from '@/lib/hooks';
import { useToast } from '@/store';
import {
  Badge,
  Button,
  kit,
  LinkButton,
  Notice,
  PageHead,
  Pagination,
  Progress,
  Segmented,
  Tabs,
  type Tone,
} from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import {
  useCancelJobMutation,
  useJobsQuery,
  usePauseJobsMutation,
  useRetryJobMutation,
  type Job,
  type JobStatus,
} from './api';
import s from './jobs.module.scss';

const words: Record<JobStatus, [Tone, string]> = {
  running: ['info', 'Running'],
  waiting: ['idle', 'Waiting'],
  failed: ['bad', 'Failed'],
  dead: ['bad', 'Gave up'],
  finished: ['ok', 'Finished'],
  cancelled: ['idle', 'Cancelled'],
};
const priorities = ['Low', 'Normal', 'High'];
const tabs = ['all', 'running', 'waiting', 'failed', 'finished', 'dead'] as const;

export function JobsSwitch({ at }: { at: 'queue' | 'schedule' }) {
  const navigate = useNavigate();
  return (
    <Segmented
      label="Jobs area"
      value={at}
      onChange={(v) => void navigate(v === 'queue' ? '/jobs' : '/jobs/schedule')}
      items={[
        { value: 'queue', label: 'Queue' },
        { value: 'schedule', label: 'Reminders & uploads' },
      ]}
    />
  );
}

function Why({ job, now }: { job: Job; now: number }) {
  if (job.status === 'failed') {
    const left = Math.max(0, Math.ceil((Date.parse(job.run_at) - now) / 1000));
    return (
      <em>
        {job.error} · {left ? `Next try in ${left} s` : 'Trying again now'}
      </em>
    );
  }
  if (job.status === 'dead')
    return (
      <em>
        {job.error} · Gave up after {job.tries} {job.tries === 1 ? 'try' : 'tries'}. Moved to the dead list.
      </em>
    );
  return <>{job.note}</>;
}

export default function Jobs() {
  const [params, setParams] = useSearchParams();
  const status = tabs.find((t) => t === params.get('status')) ?? 'all';
  const page = Number(params.get('page') ?? 1);
  const first = useJobsQuery({ status, page });
  const busy = first.data && first.data.counts.running + first.data.counts.failed > 0;
  // While something runs the list is fresh every 2 seconds.
  const query = useJobsQuery({ status, page }, { pollingInterval: busy ? 2000 : 15_000 });
  const [cancel] = useCancelJobMutation();
  const [retry] = useRetryJobMutation();
  const [pause] = usePauseJobsMutation();
  const toast = useToast();
  const now = useNow();
  const act = async (what: Promise<{ error?: unknown }>, done: string) => {
    const r = await what;
    if (r.error) toast('bad', asProblem(r.error).message);
    else toast('ok', done);
  };
  return (
    <div className={s.col}>
      <PageHead title="Jobs" sub="Background work. You can keep using Lumi while it runs.">
        <JobsSwitch at="queue" />
        {query.data && (
          <Button
            icon={query.data.paused ? 'play' : 'pause'}
            onClick={() =>
              void act(
                pause(!query.data!.paused),
                query.data!.paused ? 'New jobs start again' : 'New jobs wait. Running jobs finish.',
              )
            }
          >
            {query.data.paused ? 'Start new jobs' : 'Pause new jobs'}
          </Button>
        )}
      </PageHead>
      <Loaded query={query} what="jobs" rows={8}>
        {(d) => (
          <>
            {d.paused && (
              <Notice tone="warn" icon="pause">
                <strong>New jobs are paused.</strong> They stay in line until you start them again.
              </Notice>
            )}
            <div className={s.stats}>
              {[
                ['Running', `${d.counts.running} of ${d.limit} allowed`],
                ['Waiting', d.counts.waiting],
                ['Failed', `${d.counts.failed} retrying · ${d.counts.dead} gave up`],
                ['Finished today', d.finished_today],
              ].map(([k, v]) => (
                <div key={k} className={s.stat}>
                  <small>{k}</small>
                  <strong>{v}</strong>
                </div>
              ))}
            </div>
            <Tabs
              label="Show"
              value={status}
              onChange={(v) => setParams(v === 'all' ? {} : { status: v })}
              items={tabs.map((t) => ({
                value: t,
                label: t === 'all' ? 'All' : t === 'dead' ? 'Dead list' : words[t][1],
              }))}
            />
            <div className={kit.tableWrap}>
              {d.items.length === 0 ? (
                <StatePanel
                  art="success"
                  title="Nothing here"
                  text={
                    status === 'dead'
                      ? 'No job has given up.'
                      : 'Imports, reminders and longer work show up here.'
                  }
                />
              ) : (
                <>
                  <table className={kit.table}>
                    <thead>
                      <tr>
                        <th>Job</th>
                        <th>What</th>
                        <th>Priority</th>
                        <th>Status</th>
                        <th>Progress</th>
                        <th>Tries</th>
                        <th>
                          <span className="sr-only">Action</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.items.map((j) => (
                        <tr key={j.id}>
                          <td className={s.id}>#{j.id}</td>
                          <td className={s.what}>
                            <strong>{j.title}</strong>
                            <small>
                              {j.detail}
                              {j.detail && (j.error || j.note) && ' · '}
                              <Why job={j} now={now} />
                            </small>
                          </td>
                          <td>{priorities[j.priority] ?? 'Normal'}</td>
                          <td>
                            <Badge tone={words[j.status][0]}>{words[j.status][1]}</Badge>
                          </td>
                          <td>
                            {j.status === 'running' ? (
                              <div className={s.bar}>
                                <Progress value={j.progress} label={j.title} />
                                <small>{Math.round(j.progress * 100)}%</small>
                              </div>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td>
                            {j.tries} of {j.max_tries}
                          </td>
                          <td>
                            {['running', 'waiting'].includes(j.status) && (
                              <LinkButton
                                aria-label={`Cancel job ${j.id}`}
                                onClick={() => void act(cancel(j.id), 'Cancelled')}
                              >
                                Cancel
                              </LinkButton>
                            )}
                            {['failed', 'dead', 'cancelled'].includes(j.status) && (
                              <Button
                                size="sm"
                                aria-label={`Retry job ${j.id}`}
                                onClick={() => void act(retry(j.id), 'It runs again')}
                              >
                                Retry
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {d.total > d.size && (
                    <Pagination
                      page={d.page}
                      size={d.size}
                      total={d.total}
                      onPage={(p) => setParams({ status, page: String(p) })}
                    />
                  )}
                </>
              )}
            </div>
          </>
        )}
      </Loaded>
    </div>
  );
}
