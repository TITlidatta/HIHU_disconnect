import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { asProblem } from '@/api/http';
import { isBusy, runWords } from '@/features/runs/api';
import { useLazyTaskQuery, useSaveTaskMutation } from '@/features/tasks/api';
import { dayAndMonth, dayOf, dayText, today, toInstant } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { useToast } from '@/store';
import { LineChart } from '@/ui/Chart';
import { Dialog } from '@/ui/Dialog';
import { Avatar, Badge, Button, Card, Field, IconButton, kit, Notice, PageHead } from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import {
  useAddMeetingMutation, useDeleteMeetingMutation, useMeetingQuery, useMeetingsQuery, useRunMeetingMutation, useTranscriptsQuery,
  type Meeting, type Trend,
} from './api'; // prettier-ignore
import { AssistantTabs } from './AssistantTabs';
import s from './assistants.module.scss';

function AddMeeting({ onDone }: { onDone: (id?: string) => void }) {
  const zone = useZone();
  const found = useTranscriptsQuery();
  const [title, setTitle] = useState('');
  const [path, setPath] = useState('');
  const [text, setText] = useState('');
  const [day, setDay] = useState('');
  const [add, adding] = useAddMeetingMutation();
  const p = adding.error ? asProblem(adding.error) : null;
  const send = async () => {
    const r = await add({
      title,
      path,
      text: path ? '' : text,
      held_at: day ? toInstant(`${day}T12:00`, zone).toISOString() : '',
    });
    if (r.data) onDone(r.data.id);
  };
  return (
    <Dialog
      title="Choose a transcript"
      sub="A text file from an allowed folder, or text you paste. Each line starts with a name, like “Rohan: I can own the switch.”"
      icon="upload"
      tone="info"
      onClose={() => onDone()}
      footer={
        <>
          <Button variant="ghost" onClick={() => onDone()}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!path && !text.trim()}
            loading={adding.isLoading && 'Reading'}
            onClick={() => void send()}
          >
            Make notes
          </Button>
        </>
      }
    >
      <div className={s.form}>
        <Field
          label="File"
          error={p?.fields?.['path']}
          help={
            found.data?.items.length === 0 ? 'No transcript was found in your allowed folders' : undefined
          }
        >
          {(x) => (
            <select {...x} value={path} onChange={(e) => setPath(e.target.value)}>
              <option value="">None, I paste the text</option>
              {found.data?.items.map((f) => (
                <option key={f.path} value={f.path} title={f.path}>
                  {f.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        {!path && (
          <Field label="Transcript" error={p?.fields?.['text']}>
            {(x) => (
              <textarea
                {...x}
                rows={6}
                value={text}
                placeholder={'Meera: Do we cut over on Saturday?\nRohan: Yes.'}
                onChange={(e) => setText(e.target.value)}
              />
            )}
          </Field>
        )}
        <Field label="Title" help={path ? 'Empty uses the name of the file' : undefined}>
          {(x) => <input {...x} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />}
        </Field>
        <Field
          label="Day of the meeting"
          help="Dates such as “by Friday” are counted from it"
          error={p && !p.fields ? p.message : p?.fields?.['held_at']}
        >
          {(x) => (
            <input
              {...x}
              type="date"
              max={today(zone)}
              value={day}
              onChange={(e) => setDay(e.target.value)}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}

function TrendCard({ t }: { t: Trend }) {
  const zone = useZone();
  if (t.meetings.length < 2) return null;
  return (
    <Card>
      <LineChart
        title={`Open topics over ${t.meetings.length} meetings`}
        summary={
          t.topic
            ? `${t.topic} came up in ${t.times} of ${t.of} meetings without a decision.`
            : 'No topic came back without a decision.'
        }
        points={t.meetings.map((m) => ({
          label: dayAndMonth(dayOf(m.held_at, zone)),
          name: m.title,
          value: m.open,
        }))}
        format={(n) => (Number.isInteger(n) ? String(n) : '')}
        unit="Meeting"
      />
      <p>
        {t.topic ? (
          <>
            {t.topic} came up in{' '}
            <strong>
              {t.times} of {t.of}
            </strong>{' '}
            meetings without a decision.
          </>
        ) : (
          'No topic came back without a decision.'
        )}
      </p>
    </Card>
  );
}

function Result({ m }: { m: Meeting }) {
  const zone = useZone();
  const [again, starting] = useRunMeetingMutation();
  const [getTask] = useLazyTaskQuery();
  const [saveTask] = useSaveTaskMutation();
  const [remove] = useDeleteMeetingMutation();
  const navigate = useNavigate();
  const toast = useToast();
  const busy = isBusy(m);
  const run = async () => {
    const r = await again(m.id);
    if (r.error) toast('bad', asProblem(r.error).message);
  };
  const tick = async (id: string, done: boolean) => {
    const task = await getTask(id);
    const r = task.data ? await saveTask({ ...task.data, done }) : task;
    if (r.error) toast('bad', asProblem(r.error).message);
  };
  const drop = async () => {
    const r = await remove(m.id);
    if (r.error) return toast('bad', asProblem(r.error).message);
    toast('ok', 'Meeting deleted. Its tasks stay.');
    void navigate('/assistants/meetings');
  };
  return (
    <div className={s.col}>
      {busy && (
        <Notice tone="info" icon="loader" boxed>
          <span role="status">Lumi is reading “{m.title}”. You can leave this page.</span>{' '}
          <Link to={`/runs/${m.run_id}`}>Watch the steps</Link>
        </Notice>
      )}
      {m.failed.map((f) => (
        <Notice
          key={f.label}
          tone="bad"
          icon="circle-alert"
          boxed
          action={<Link to={`/runs/${m.run_id}`}>Open the run</Link>}
        >
          <strong>{f.label} did not work.</strong> {f.error} What did work is shown below.
        </Notice>
      ))}
      <Card
        title="Summary"
        actions={
          <>
            <Link to={`/runs/${m.run_id}`}>Run #{m.run_id}</Link>
            <Button
              variant="ghost"
              icon="refresh-cw"
              disabled={busy}
              loading={starting.isLoading && 'Starting'}
              onClick={() => void run()}
            >
              Run again
            </Button>
            <IconButton
              label={`Delete ${m.title}`}
              icon="trash-2"
              disabled={busy}
              onClick={() => void drop()}
            />
          </>
        }
      >
        <p>{m.summary || (busy ? 'Being written…' : 'There is no summary yet.')}</p>
      </Card>
      <Card title="Decisions and actions">
        {m.decisions.length + m.actions.length === 0 && (
          <p className={s.muted}>{busy ? 'Being read…' : 'Nothing was decided and nobody took an action.'}</p>
        )}
        <div className={kit.rows}>
          {m.decisions.map((d) => (
            <div key={d.text}>
              <div className={kit.main}>
                <strong>{d.text}</strong>
              </div>
              <Badge tone="ai">Decision</Badge>
            </div>
          ))}
          {m.actions.map((a) => (
            <div key={a.title}>
              <input
                type="checkbox"
                aria-label={`Done: ${a.title}`}
                checked={a.done}
                disabled={!a.task_id}
                onChange={(e) => void tick(a.task_id, e.target.checked)}
              />
              <div className={kit.main}>
                {a.task_id ? <Link to={`/tasks/${a.task_id}`}>{a.title}</Link> : <strong>{a.title}</strong>}
                <small>
                  {a.owner || 'Nobody took it'}
                  {a.due && ` · due ${dayText(a.due.slice(0, 10))}`}
                </small>
              </div>
              <Badge tone={a.task_id ? 'ok' : 'idle'}>{a.task_id ? 'Added to Tasks' : 'Not in Tasks'}</Badge>
            </div>
          ))}
        </div>
      </Card>
      {m.quotes.length > 0 && (
        <Card title="Who said what">
          {m.quotes.map((q, i) => (
            <div key={i} className={s.quote}>
              <Avatar name={q.who} />
              <div>
                <strong>{q.who}</strong> <small>{q.at}</small>
                <br />“{q.text}”
              </div>
            </div>
          ))}
        </Card>
      )}
      <p className={s.muted}>
        {dayText(dayOf(m.held_at, zone))} · {m.people.join(', ')}
        {m.path && ` · ${m.path}`}
      </p>
    </div>
  );
}

function Chosen({ id }: { id: string }) {
  const first = useMeetingQuery(id);
  const query = useMeetingQuery(id, { pollingInterval: isBusy(first.data) ? 1500 : 0 });
  return (
    <Loaded query={query} what="this meeting" rows={6}>
      {(m) => <Result m={m} />}
    </Loaded>
  );
}

export default function Meetings() {
  const id = useParams()['id'];
  const first = useMeetingsQuery();
  const query = useMeetingsQuery(undefined, { pollingInterval: first.data?.items.some(isBusy) ? 2000 : 0 });
  const [adding, setAdding] = useState(false);
  const navigate = useNavigate();
  const zone = useZone();
  return (
    <div className={s.col}>
      <PageHead title="Meeting notes" sub="Turn a transcript into decisions, actions and trends">
        <AssistantTabs at="meetings" />
        <Button icon="upload" onClick={() => setAdding(true)}>
          Choose transcript
        </Button>
      </PageHead>
      <Loaded query={query} what="your meetings">
        {({ items, trend }) =>
          items.length === 0 ? (
            <Card>
              <StatePanel
                art="list"
                title="No meetings yet"
                text="Choose a transcript. Lumi finds the decisions, adds the actions to Tasks and shows who said what."
              >
                <Button variant="primary" icon="upload" onClick={() => setAdding(true)}>
                  Choose transcript
                </Button>
              </StatePanel>
            </Card>
          ) : (
            <div className={s.two}>
              <div className={s.col}>
                <Card title="Pick a meeting">
                  <ul className={s.pick}>
                    {items.map((m) => (
                      <li key={m.id}>
                        <Link
                          to={`/assistants/meetings/${m.id}`}
                          aria-current={(id ?? items[0]!.id) === m.id || undefined}
                        >
                          <span>
                            <strong>
                              {m.title} · {dayAndMonth(dayOf(m.held_at, zone))}
                            </strong>
                            <small>
                              {[m.minutes && `${m.minutes} min`, `${m.people.length} people`]
                                .filter(Boolean)
                                .join(' · ')}
                            </small>
                          </span>
                          {m.status && m.status !== 'done' && (
                            <Badge tone={runWords[m.status][0]}>{runWords[m.status][1]}</Badge>
                          )}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </Card>
                <TrendCard t={trend} />
              </div>
              <Chosen key={id ?? items[0]!.id} id={id ?? items[0]!.id} />
            </div>
          )
        }
      </Loaded>
      {adding && (
        <AddMeeting
          onDone={(made) => {
            setAdding(false);
            if (made) void navigate(`/assistants/meetings/${made}`);
          }}
        />
      )}
    </div>
  );
}
