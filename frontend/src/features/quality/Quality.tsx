import { Fragment, useState } from 'react';
import { Link } from 'react-router';
import { asProblem } from '@/api/http';
import { useAssistantsQuery } from '@/features/chat/api';
import { useSaveAssistantMutation } from '@/features/assistants/toolsApi';
import { UsageTabs } from '@/features/usage/UsageTabs';
import { whenWords } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { useToast } from '@/store';
import { Dialog } from '@/ui/Dialog';
import {
  Badge,
  Button,
  Card,
  Field,
  IconButton,
  KeyValues,
  LinkButton,
  Notice,
  PageHead,
  Progress,
  Switch,
  type Tone,
} from '@/ui/kit';
import { Loaded } from '@/ui/states';
import {
  useBackUpMutation, useCompareMutation, useCrashReportsMutation, useDropTestMutation, useHealthQuery, useJudgedQuery, useMeasureMutation,
  type CrashReport, type Gap, type Kind, type QualityData, type Test,
} from './api'; // prettier-ignore
import s from './quality.module.scss';

const two = (n: number) => n.toFixed(2);
/** What the numbers allow to say, and not more. */
export function verdictWords(g: Gap, runs: number): { tone: Tone; title: string; text: string } {
  const gap = two(Math.abs(g.gap));
  if (g.verdict === 'few')
    return { tone: 'idle', title: 'Too few runs to say anything.', text: 'Run more tests.' };
  if (g.verdict === 'noise')
    return {
      tone: 'warn',
      title: 'Not a real difference yet.',
      text: `The gap of ${gap} is inside the noise (±${two(g.half!)}). ${
        g.needed && g.needed > runs
          ? g.needed > 500
            ? 'It is so small that it hardly matters.'
            : `If it is real, about ${g.needed} pairs would show it.`
          : 'Run more tests before changing the prompt.'
      }`,
    };
  return g.verdict === 'better'
    ? {
        tone: 'ok',
        title: 'A real improvement.',
        text: `The new prompt is better by ${gap} ±${two(g.half!)}.`,
      }
    : {
        tone: 'bad',
        title: 'It got worse.',
        text: `The new prompt loses ${gap} ±${two(g.half!)}. Keep the current one.`,
      };
}

function Scores({ d }: { d: QualityData }) {
  const [open, setOpen] = useState('');
  const [measure, starting] = useMeasureMutation();
  const toast = useToast();
  const zone = useZone();
  const at = d.kinds.map((k) => k.at ?? '').sort().at(-1); // prettier-ignore
  const calls = d.kinds.reduce((n, k) => n + k.cases, 0);
  const trend = (k: Kind) =>
    !k.change || k.change.verdict === 'few'
      ? ''
      : { better: 'better than last time', worse: 'worse than last time', noise: 'no real change' }[
          k.change.verdict
        ];
  return (
    <Card
      title="Judge score by request type"
      actions={
        <Button
          size="sm"
          icon="play"
          disabled={Boolean(d.measuring)}
          loading={starting.isLoading && 'Starting'}
          onClick={async () => {
            const r = await measure();
            if (r.error) toast('bad', `${asProblem(r.error).message} ${asProblem(r.error).hint}`);
          }}
        >
          Measure now
        </Button>
      }
    >
      {d.measuring && (
        <div role="status" className={s.busy}>
          <Progress value={d.measuring.progress} label="Measuring" />{' '}
          {d.measuring.error || d.measuring.note || 'Waiting for its turn'}
        </div>
      )}
      <table className={s.scores}>
        <caption>line = score · bar = likely range · from 0 to 1</caption>
        <tbody>
          {d.kinds.map((k) => (
            <Fragment key={k.kind}>
              <tr>
                <th scope="row">
                  {k.score !== null ? (
                    <LinkButton
                      aria-expanded={open === k.kind}
                      onClick={() => setOpen(open === k.kind ? '' : k.kind)}
                    >
                      {k.name}
                    </LinkButton>
                  ) : (
                    k.name
                  )}
                  {trend(k) && <small>{trend(k)}</small>}
                </th>
                <td>
                  {k.score !== null ? (
                    <div className={s.track} title={`${two(k.low!)} to ${two(k.high!)}, ${k.n} tests`}>
                      <i style={{ left: `${k.low! * 100}%`, width: `${(k.high! - k.low!) * 100}%` }} />
                      <b style={{ left: `${k.score * 100}%` }} />
                    </div>
                  ) : k.cases === 0 ? (
                    <span className={s.muted}>
                      Needs your own questions. <Link to="/documents/quality">Add some</Link>
                    </span>
                  ) : (
                    <span className={s.muted}>Not measured yet</span>
                  )}
                </td>
                <td>
                  {k.score !== null && (
                    <>
                      <strong>{two(k.score)}</strong>
                      <span className="sr-only">
                        , likely {two(k.low!)} to {two(k.high!)}
                      </span>
                    </>
                  )}
                </td>
              </tr>
              {open === k.kind && k.marks && (
                <tr>
                  <td colSpan={3}>
                    <ul className={s.marks}>
                      {k.marks.map((m) => (
                        <li key={m.n}>
                          <strong>{two(m.score)}</strong>
                          <span>
                            {m.request}
                            <small>{m.why}</small>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      <span className={s.muted}>
        {at ? `Last measured ${whenWords(at, zone)}. ` : ''}Measuring sends {calls} test requests to your
        assistants as a dry run, and a second model call marks each answer. It costs like {calls} normal
        requests and changes nothing.
      </span>
    </Card>
  );
}

function CompareDialog({ onClose }: { onClose: () => void }) {
  const assistants = useAssistantsQuery().data?.items ?? [];
  const [who, setWho] = useState('');
  const a =
    assistants.find((x) => x.id === who) ?? assistants.find((x) => x.id === 'calendar') ?? assistants[0];
  const [text, setText] = useState<string | null>(null);
  const [requests, setRequests] = useState('');
  const [runs, setRuns] = useState(10);
  const [compare, starting] = useCompareMutation();
  const problem = starting.error ? asProblem(starting.error) : null;
  const proposed = text ?? a?.instructions ?? '';
  return (
    <Dialog
      wide
      title="Compare two versions of a prompt"
      sub="Both versions get the same requests, as a dry run. The judge does not know which version wrote an answer."
      icon="sliders-horizontal"
      tone="info"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!a || proposed.trim() === a.instructions.trim()}
            loading={starting.isLoading && 'Starting'}
            onClick={async () => {
              const r = await compare({
                assistant: a!.id,
                proposed,
                requests: requests.split('\n').filter((x) => x.trim()),
                runs,
              });
              if (!r.error) onClose();
            }}
          >
            Run comparison
          </Button>
        </>
      }
    >
      <div className={s.form}>
        <Field label="Assistant" icon="bot">
          {(p) => (
            <select
              {...p}
              value={a?.id ?? ''}
              onChange={(e) => {
                setWho(e.target.value);
                setText(null);
              }}
            >
              {assistants.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field
          label="Proposed prompt"
          help="Starts as the current one. Change what you want to try"
          error={problem?.fields?.['proposed']}
        >
          {(p) => (
            <textarea
              {...p}
              rows={6}
              maxLength={8000}
              value={proposed}
              onChange={(e) => setText(e.target.value)}
            />
          )}
        </Field>
        <Field
          label="Test requests, one per line"
          help="Empty uses Lumi's own set for this kind of assistant"
        >
          {(p) => <textarea {...p} rows={3} value={requests} onChange={(e) => setRequests(e.target.value)} />}
        </Field>
        <Field label="How many pairs?" help="More pairs show smaller differences and cost more">
          {(p) => (
            <select {...p} value={runs} onChange={(e) => setRuns(Number(e.target.value))}>
              {[5, 10, 20, 30, 60].map((n) => (
                <option key={n} value={n}>
                  {n} pairs, about {n * 4} model calls or more
                </option>
              ))}
            </select>
          )}
        </Field>
        {problem && !problem.fields && (
          <Notice tone="bad" icon="circle-x" boxed>
            {problem.message} {problem.hint}
          </Notice>
        )}
      </div>
    </Dialog>
  );
}

function Comparison({ t, d }: { t: Test; d: QualityData }) {
  const [drop] = useDropTestMutation();
  const [save] = useSaveAssistantMutation();
  const a = useAssistantsQuery().data?.items.find((x) => x.id === t.assistant);
  const toast = useToast();
  const [show, setShow] = useState(false);
  const words = t.sides && t.status !== 'running' ? verdictWords(t as Gap, t.pairs) : null;
  const side = (i: 0 | 1, name: string) => (
    <div className={s.side}>
      <span>
        {i === 0 ? `Version ${t.version}` : `Version ${t.version + 1}`} ({name})
      </span>
      <strong>{t.sides ? two(t.sides[i].score) : '…'}</strong>
      <small>
        {t.pairs} runs{t.sides?.[i].half != null && ` · ±${two(t.sides[i].half)}`}
      </small>
    </div>
  );
  return (
    <div className={s.test}>
      <div className={s.head}>
        <strong>{t.name}</strong>
        <LinkButton aria-expanded={show} onClick={() => setShow(!show)}>
          {show ? 'Hide the prompts' : 'Show the prompts'}
        </LinkButton>
        <IconButton
          label={`Delete the comparison of ${t.name}`}
          icon="trash-2"
          onClick={() => void drop(t.id)}
        />
      </div>
      <div className={s.sides}>
        {side(0, 'current')}
        {side(1, 'proposed')}
        <div role="status">
          {t.status === 'running' && (
            <Notice tone="info" icon="loader" boxed>
              <strong>Running.</strong> {d.comparing?.error || d.comparing?.note || 'Waiting for its turn'}
            </Notice>
          )}
          {t.status === 'failed' && (
            <Notice tone="bad" icon="circle-x" boxed>
              <strong>The comparison stopped.</strong> {t.error}
            </Notice>
          )}
          {words && t.status === 'done' && (
            <Notice tone={words.tone} icon={words.tone === 'ok' ? 'circle-check' : 'circle-help'} boxed>
              <strong>{words.title}</strong> {words.text}
            </Notice>
          )}
        </div>
      </div>
      {t.verdict === 'better' && t.status === 'done' && a && !a.builtin && a.version === t.version && (
        <Button
          size="sm"
          icon="check"
          onClick={async () => {
            const r = await save({ id: a.id, version: a.version, draft: { ...a, instructions: t.proposed } });
            if (r.error) toast('bad', asProblem(r.error).message);
            else toast('ok', `${a.name} uses the new prompt now`);
          }}
        >
          Use the new prompt
        </Button>
      )}
      {show && (
        <div className={s.prompts}>
          <pre>{t.current}</pre>
          <pre>{t.proposed}</pre>
        </div>
      )}
    </div>
  );
}

const reportLines = (r: CrashReport): [string, string][] => [
  ['Error', r.error],
  ['Step that failed', r.step],
  ['Area', `${r.part}, ${r.screen}`],
  ['Lumi', r.lumi],
  ['System', `${r.system}, Python ${r.python}`],
  ['Time', r.at],
];

function HealthCards() {
  const query = useHealthQuery();
  const [turn] = useCrashReportsMutation();
  const [backUp, copying] = useBackUpMutation();
  const [seen, setSeen] = useState(false);
  const toast = useToast();
  const zone = useZone();
  return (
    <Loaded query={query} what="the health of Lumi" rows={3}>
      {(h) => (
        <>
          <Card title="Crash reports">
            <div className={s.head}>
              <Switch
                label="Crash reports"
                on={h.crash_reports}
                onChange={async (on) => {
                  const r = await turn(on);
                  if (r.error) toast('bad', asProblem(r.error).message);
                }}
              />
              <span>
                <strong>{h.crash_reports ? 'On' : 'Off'}</strong> ·{' '}
                {h.crash_reports ? 'saved as files for you to send' : 'stays on this computer'}
              </span>
            </div>
            <div className={s.would}>
              <strong>
                {h.crash_reports ? 'A report contains:' : 'If you turn it on, a report would contain:'}
              </strong>
              <ul>
                <li>error type and the step that failed</li>
                <li>app version and system type</li>
                <li>
                  <strong>No</strong> chat text, file names or personal details
                </li>
              </ul>
            </div>
            <span className={s.muted}>
              Lumi has no server and sends nothing by itself.{' '}
              {h.crash_reports && `Reports are in ${h.crash_folder} (${h.crash_files}).`}
            </span>
            <LinkButton onClick={() => setSeen(true)}>
              {h.last_crash ? 'See the last report (kept locally)' : 'See an example report'}
            </LinkButton>
          </Card>
          <Card title="Health and recovery">
            <KeyValues
              items={[
                [
                  'Backend',
                  <Badge key="s" tone={h.state === 'ok' ? 'ok' : 'bad'}>
                    {h.state === 'ok' ? 'Healthy' : 'Database damaged'}
                  </Badge>,
                ],
                ['Last backup', h.last_backup ? whenWords(h.last_backup, zone) : 'None yet'],
                [
                  'Last recovery',
                  h.last_recovery
                    ? `${whenWords(h.last_recovery.at, zone)}, fixed in ${(h.last_recovery.ms / 1000).toFixed(1)} s`
                    : 'Never needed',
                ],
              ]}
            />
            <Button
              size="sm"
              icon="copy"
              loading={copying.isLoading && 'Copying'}
              onClick={async () => {
                const r = await backUp();
                if (r.error) toast('bad', asProblem(r.error).message);
                else toast('ok', 'The database was copied');
              }}
            >
              Back up now
            </Button>
          </Card>
          {seen && (
            <Dialog
              title={h.last_crash ? 'The last crash report' : 'An example of a report'}
              sub="This is everything in it."
              icon="shield-check"
              tone="info"
              onClose={() => setSeen(false)}
              footer={
                <Button data-autofocus onClick={() => setSeen(false)}>
                  Close
                </Button>
              }
            >
              <KeyValues items={reportLines(h.last_crash ?? h.example)} />
            </Dialog>
          )}
        </>
      )}
    </Loaded>
  );
}

export default function Quality() {
  const first = useJudgedQuery();
  const busy = Boolean(first.data?.measuring || first.data?.comparing);
  const query = useJudgedQuery(undefined, { pollingInterval: busy ? 2000 : 0 });
  const [asking, setAsking] = useState(false);
  return (
    <div className={s.col}>
      <PageHead title="Quality & reliability" sub="Is it getting better or worse, and is it safe to run">
        <UsageTabs at="quality" />
      </PageHead>
      <div className={s.two}>
        <div className={s.col}>
          <Loaded query={query} what="the scores" rows={5}>
            {(d) => (
              <>
                <Scores d={d} />
                <Card
                  title="Prompt version comparison"
                  actions={
                    <Button
                      size="sm"
                      icon="play"
                      disabled={Boolean(d.comparing)}
                      onClick={() => setAsking(true)}
                    >
                      New comparison
                    </Button>
                  }
                >
                  {d.tests.length === 0 && (
                    <span className={s.muted}>
                      Before you change what an assistant is told, compare both versions on the same requests.
                      Lumi says if the difference is real or just noise.
                    </span>
                  )}
                  {d.tests.map((t) => (
                    <Comparison key={t.id} t={t} d={d} />
                  ))}
                </Card>
              </>
            )}
          </Loaded>
        </div>
        <div className={s.col}>
          <HealthCards />
        </div>
      </div>
      {asking && <CompareDialog onClose={() => setAsking(false)} />}
    </div>
  );
}
