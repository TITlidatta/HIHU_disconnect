import { useState } from 'react';
import { Link } from 'react-router';
import { asProblem } from '@/api/http';
import { dayAndMonth, dayOf } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { Dialog } from '@/ui/Dialog';
import { Markdown } from '@/ui/Markdown';
import { Badge, Button, Card, Field, LinkButton, Notice, PageHead } from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import { useAnswersQuery, useAskMutation, usePassageQuery, type Answer, type Source } from './api';
import { DocumentTabs } from './DocumentTabs';
import s from './documents.module.scss';

/** Cuts text into plain and marked parts. Overlapping marks are joined. */
export function markSpans(text: string, marks: [number, number][]) {
  const out: { text: string; on: boolean }[] = [];
  let at = 0;
  for (const [from, to] of [...marks].sort((a, b) => a[0] - b[0])) {
    const start = Math.max(from, at);
    if (to <= start) continue;
    if (start > at) out.push({ text: text.slice(at, start), on: false });
    const last = out.at(-1);
    if (last?.on && start === at) last.text += text.slice(start, to);
    else out.push({ text: text.slice(start, to), on: true });
    at = to;
  }
  if (at < text.length) out.push({ text: text.slice(at), on: false });
  return out;
}
const Spans = ({ text, marks }: { text: string; marks: [number, number][] }) =>
  markSpans(text, marks).map((p, i) =>
    p.on ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>,
  );

/** The part of the passage around its first mark. */
function near(src: Source): [string, [number, number][]] {
  const first = Math.max(0, (src.marks[0]?.[0] ?? 0) - 90);
  const last = Math.min(src.text.length, (src.marks[0]?.[1] ?? 0) + 120);
  const marks = src.marks
    .filter(([a, b]) => a < last && b > first)
    .map(([a, b]): [number, number] => [Math.max(a, first) - first + 1, Math.min(b, last) - first + 1]);
  return [`${first ? '…' : ' '}${src.text.slice(first, last)}${last < src.text.length ? '…' : ''}`, marks];
}

function PassageDialog({ src, onClose }: { src: Source; onClose: () => void }) {
  const query = usePassageQuery(src.id);
  return (
    <Dialog
      title={src.name}
      sub={src.path}
      icon="file-text"
      tone="ai"
      wide
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <Loaded query={query} what="this passage">
        {(p) => (
          <>
            <div className={s.passage} tabIndex={0} role="region" aria-label={`Passage from ${p.name}`}>
              {p.parts.map((part) =>
                part.id === p.chunk ? (
                  <Spans key={part.id} text={part.text} marks={src.marks} />
                ) : (
                  <span key={part.id} data-near="true">
                    {part.text}
                  </span>
                ),
              )}
            </div>
            <Link to={`/files?path=${encodeURIComponent(p.parent)}`}>Open its folder in Files</Link>
          </>
        )}
      </Loaded>
    </Dialog>
  );
}

function Reply({ a, on, onCite }: { a: Answer; on: number | null; onCite: (n: number) => void }) {
  if (!a.found && a.claims.length === 0)
    return (
      <Card>
        <StatePanel
          art="search"
          title="I could not find this in your documents"
          text={`${a.why} Lumi does not guess. Try other words, or index the folder that has it.`}
        />
      </Card>
    );
  return (
    <Card>
      <div>
        {a.claims.map((c, i) => (
          <span key={i} className={s.claim}>
            <Markdown text={c.text} />
            {c.source === null ? (
              <span className={s.unproven}> (no matching text found for this) </span>
            ) : (
              <button
                type="button"
                className={s.cite}
                aria-label={`Source ${c.source}`}
                aria-pressed={on === c.source}
                onClick={() => onCite(c.source!)}
              >
                {c.source}
              </button>
            )}
          </span>
        ))}
      </div>
      <p className={s.muted}>{a.why}</p>
      {a.clashes.length > 0 && (
        <p>
          <Badge tone="warn">
            {a.clashes.length === 1 ? 'Contradiction found' : `${a.clashes.length} contradictions found`}
          </Badge>{' '}
          <Link to="/documents/quality">Compare the sources</Link>
        </p>
      )}
    </Card>
  );
}

export default function Ask() {
  const query = useAnswersQuery();
  const [ask, asking] = useAskMutation();
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState('');
  const [on, setOn] = useState<number | null>(null);
  const [open, setOpen] = useState<Source | null>(null);
  const zone = useZone();
  const problem = asking.error ? asProblem(asking.error) : null;

  const send = async (question = text.trim()) => {
    if (question.length < 2 || asking.isLoading) return;
    const r = await ask(question);
    if (r.data) {
      setText('');
      setChosen(r.data.id);
      setOn(null);
    }
  };
  return (
    <div className={s.col}>
      <PageHead title="Ask your documents" sub="Answers always show where they came from">
        <DocumentTabs at="ask" />
      </PageHead>
      <Loaded query={query} what="your questions">
        {({ items }) => {
          const a = items.find((i) => i.id === chosen) ?? items[0];
          return (
            <div className={s.two}>
              <div className={s.col}>
                {asking.isLoading ? (
                  <>
                    <div className={s.question}>{asking.originalArgs}</div>
                    <p role="status">Searching your documents and checking the sources…</p>
                  </>
                ) : a ? (
                  <>
                    <div className={s.question}>{a.question}</div>
                    <div aria-live="polite">
                      <Reply
                        a={a}
                        on={on}
                        onCite={(n) => {
                          setOn(n);
                          document.getElementById(`source-${n}`)?.scrollIntoView?.({ block: 'nearest' });
                        }}
                      />
                    </div>
                  </>
                ) : (
                  <Card>
                    <StatePanel
                      art="search"
                      title="Ask your first question"
                      text="For example: who owns the rollback?"
                    />
                  </Card>
                )}
                {problem && (
                  <Notice
                    tone="bad"
                    icon="circle-alert"
                    boxed
                    action={<Button onClick={() => void send(asking.originalArgs)}>Try again</Button>}
                  >
                    <strong>{problem.message}</strong> {problem.hint}
                  </Notice>
                )}
                <form
                  className={s.ask}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void send();
                  }}
                >
                  <Field label="Ask about your documents" hideLabel icon="search">
                    {(p) => (
                      <input
                        {...p}
                        value={text}
                        maxLength={2000}
                        placeholder="Ask about your documents…"
                        onChange={(e) => setText(e.target.value)}
                      />
                    )}
                  </Field>
                  <Button type="submit" variant="primary" loading={asking.isLoading && 'Asking'}>
                    Ask
                  </Button>
                </form>
                {items.length > 1 && (
                  <Card title="Earlier questions">
                    {items
                      .filter((i) => i.id !== a?.id)
                      .map((i) => (
                        <div key={i.id}>
                          <LinkButton
                            onClick={() => {
                              setChosen(i.id);
                              setOn(null);
                            }}
                          >
                            {i.question}
                          </LinkButton>
                        </div>
                      ))}
                  </Card>
                )}
              </div>
              <Card title="Sources" actions={<span className={s.muted}>{a?.sources.length ?? 0} used</span>}>
                {a?.sources.map((src) => {
                  const [part, marks] = near(src);
                  return (
                    <article
                      key={src.id}
                      id={`source-${src.number}`}
                      className={s.source}
                      data-on={on === src.number}
                      aria-label={`Source ${src.number}: ${src.name}`}
                    >
                      <header>
                        <Badge tone="ai" square>
                          {src.number}
                        </Badge>
                        <strong>{src.name}</strong>
                      </header>
                      <span className={s.muted}>
                        {[src.folder, src.place, `changed ${dayAndMonth(dayOf(src.modified, zone))}`]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      <p>
                        <Spans text={part} marks={marks} />
                      </p>
                      <LinkButton aria-label={`Open the passage in ${src.name}`} onClick={() => setOpen(src)}>
                        Open the passage
                      </LinkButton>
                    </article>
                  );
                })}
                <p className={s.muted}>Only files inside your allowed folders can appear here.</p>
              </Card>
            </div>
          );
        }}
      </Loaded>
      {open && <PassageDialog src={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
