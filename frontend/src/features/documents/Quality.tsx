import { useState } from 'react';
import { asProblem } from '@/api/http';
import { dayAndMonth, dayOf, whenWords } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { useToast } from '@/store';
import { LineChart } from '@/ui/Chart';
import { Badge, Button, Card, Field, IconButton, kit, LinkButton, PageHead } from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import {
  useAddQuestionMutation, useContradictionsQuery, useDecideMutation, useDropQuestionMutation, useQualityQuery, useRunQuestionsMutation,
  type Contradiction, type Quality as QualityData, type Side,
} from './api'; // prettier-ignore
import { DocumentTabs } from './DocumentTabs';
import s from './documents.module.scss';

function Clash({ c }: { c: Contradiction }) {
  const zone = useZone();
  const [decide] = useDecideMutation();
  const toast = useToast();
  const choose = async (choice: Contradiction['choice']) => {
    const r = await decide({ id: c.id, choice });
    if (r.error) toast('bad', asProblem(r.error).message);
  };
  const side = (x: Side, letter: 'A' | 'B') => (
    <div className={s.side} data-newer={letter === 'A'} title={x.path}>
      <header>
        <strong>
          {letter} · {x.name}
        </strong>
        <span className={s.muted}>
          {dayAndMonth(dayOf(x.modified, zone))}
          {letter === 'A' && x.modified !== c.b.modified && ' · newer'}
        </span>
      </header>
      <span>
        <mark>{x.quote}</mark>
      </span>
      {c.choice === letter.toLowerCase() && <Badge tone="ok">Marked as correct</Badge>}
    </div>
  );
  return (
    <Card
      title={
        <>
          <Badge tone={c.choice ? 'idle' : 'warn'}>
            {c.choice === 'ignored' ? 'Ignored' : c.choice ? 'Decided' : 'Contradiction'}
          </Badge>{' '}
          {c.topic}
        </>
      }
      actions={<span className={s.muted}>Found while answering · {dayAndMonth(dayOf(c.at, zone))}</span>}
    >
      <div className={s.sides}>
        {side(c.a, 'A')}
        {side(c.b, 'B')}
      </div>
      {c.choice ? (
        <LinkButton onClick={() => void choose('')}>Decide again</LinkButton>
      ) : (
        <>
          <p className={s.muted}>
            Lumi does not pick one. It shows both and tells you which is newer. <strong>You</strong> decide.
          </p>
          <div className={kit.actions}>
            <Button onClick={() => void choose('a')}>Mark A as correct</Button>
            <Button onClick={() => void choose('b')}>Mark B as correct</Button>
            <Button variant="ghost" onClick={() => void choose('ignored')}>
              Ignore
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

function Score({ q }: { q: QualityData }) {
  const zone = useZone();
  const [add, adding] = useAddQuestionMutation();
  const [drop] = useDropQuestionMutation();
  const [question, setQuestion] = useState('');
  const [expected, setExpected] = useState('');
  const toast = useToast();
  const last = q.runs.at(-1);
  const before = q.runs.at(-2);
  const change = last && before ? last.score - before.score : 0;
  const changed = q.runs.filter((r) => r.changed).at(-1);
  const send = async () => {
    const r = await add({ question, expected });
    if (r.error) return toast('bad', asProblem(r.error).message);
    setQuestion('');
    setExpected('');
  };
  return (
    <Card
      title="Retrieval quality over time"
      actions={
        last && (
          <strong>
            {last.score.toFixed(2)} latest{' '}
            {before && (change === 0 ? '(same)' : `${change > 0 ? '▲' : '▼'} ${Math.abs(change).toFixed(2)}`)}
          </strong>
        )
      }
    >
      {q.runs.length > 0 ? (
        <LineChart
          title="Share of questions found"
          summary={`Latest ${last!.score.toFixed(2)} on ${q.questions.length} questions.`}
          points={q.runs.map((r) => ({
            label: `${r.id}`,
            name: `Run ${r.id}, ${whenWords(r.at, zone)}`,
            value: r.score,
          }))}
          format={(n) => n.toFixed(2)}
          unit="Run"
        />
      ) : (
        <p className={s.muted}>No run yet. Run your question set to see the first score. It costs nothing.</p>
      )}
      <p className={s.muted}>
        Score on your own {q.questions.length} questions: is the expected text in the first five passages?
        {changed && ` Run ${changed.id} changed the setup: ${changed.changed}.`}
      </p>
      {q.questions.length > 0 && (
        <table className={kit.table}>
          <thead>
            <tr>
              <th>Question in your set</th>
              <th>Found?</th>
              <th>
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {q.questions.map((x) => {
              const found = last?.results[x.id];
              return (
                <tr key={x.id}>
                  <td title={`Expected: ${x.expected}`}>{x.question}</td>
                  <td>
                    {found === undefined ? (
                      <Badge>Not run</Badge>
                    ) : (
                      <Badge tone={found ? 'ok' : 'bad'}>{found ? 'Yes' : 'No'}</Badge>
                    )}
                  </td>
                  <td>
                    <IconButton label={`Remove “${x.question}”`} icon="x" onClick={() => void drop(x.id)} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <form
        className={s.form}
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <Field label="New question">
          {(p) => (
            <input {...p} value={question} maxLength={2000} onChange={(e) => setQuestion(e.target.value)} />
          )}
        </Field>
        <Field label="Words the passage must have">
          {(p) => (
            <input {...p} value={expected} maxLength={500} onChange={(e) => setExpected(e.target.value)} />
          )}
        </Field>
        <Button
          type="submit"
          icon="plus"
          disabled={question.trim().length < 2 || !expected.trim()}
          loading={adding.isLoading && 'Adding'}
        >
          Add
        </Button>
      </form>
    </Card>
  );
}

export default function Quality() {
  const clashes = useContradictionsQuery();
  const quality = useQualityQuery();
  const [run, running] = useRunQuestionsMutation();
  const toast = useToast();
  const start = async () => {
    const r = await run();
    if (r.error) toast('bad', asProblem(r.error).fields?.['questions'] ?? asProblem(r.error).message);
  };
  return (
    <div className={s.col}>
      <PageHead
        title="Contradictions & quality"
        sub="Where the documents disagree, and how good retrieval is"
      >
        <DocumentTabs at="quality" />
        <Button icon="play" loading={running.isLoading && 'Running'} onClick={() => void start()}>
          Run my question set
        </Button>
      </PageHead>
      <div className={s.two}>
        <div className={s.col}>
          <Loaded query={clashes} what="the contradictions">
            {({ items }) =>
              items.length === 0 ? (
                <Card>
                  <StatePanel
                    art="success"
                    title="No contradictions found"
                    text="When two documents disagree about something you ask, both show up here."
                  />
                </Card>
              ) : (
                items.map((c) => <Clash key={c.id} c={c} />)
              )
            }
          </Loaded>
        </div>
        <Loaded query={quality} what="your question set">
          {(q) => <Score q={q} />}
        </Loaded>
      </div>
    </div>
  );
}
