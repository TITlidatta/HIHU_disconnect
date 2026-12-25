import { useEffect, useState } from 'react';
import { asProblem, call } from '@/api/http';
import { whenWords } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { useToast } from '@/store';
import { Dialog } from '@/ui/Dialog';
import { Icon } from '@/ui/Icon';
import { Badge, Button, Card, Field, IconButton, Notice, PageHead, Select } from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import {
  useChangePresentationMutation, useDeleteDraftMutation, useDeletePresentationMutation, useEditDraftMutation, useEmailsQuery, useMakePresentationMutation,
  usePresentationsQuery, useStylePresentationMutation, useUndoPresentationMutation, useWriteDraftMutation,
  type Draft, type Mail, type Presentation, type Template,
} from './api'; // prettier-ignore
import { AssistantTabs } from './AssistantTabs';
import s from './assistants.module.scss';

const templates: { value: Template; label: string }[] = [
  { value: 'clean', label: 'Clean' },
  { value: 'dark', label: 'Dark' },
  { value: 'bold', label: 'Bold' },
];

/** The page is text until it is inside the frame. sandbox="" gives it no script, no forms, no links out and no access to Lumi. */
export function Frame({ p, slide }: { p: Presentation; slide: number }) {
  const [html, setHtml] = useState('');
  const [failed, setFailed] = useState('');
  useEffect(() => {
    const stop = new AbortController();
    call(`/presentations/${p.id}/page?slide=${slide}`, { signal: stop.signal })
      .then((r) => r.text())
      .then((text) => {
        setHtml(text);
        setFailed('');
      })
      .catch((e: unknown) => !stop.signal.aborted && setFailed(asProblem(e).message));
    return () => stop.abort();
  }, [p.id, p.updated_at, slide]);
  return (
    <div className={s.frame}>
      <p>
        <Icon name="shield-check" size={15} /> Runs in an isolated frame. It cannot read Lumi’s data or open
        other pages.
      </p>
      {failed ? (
        <Notice tone="bad">{failed}</Notice>
      ) : (
        <iframe title={`Preview of ${p.title}, slide ${slide}`} sandbox="" srcDoc={html} />
      )}
    </div>
  );
}

function Presentations() {
  const query = usePresentationsQuery();
  const [topic, setTopic] = useState('');
  const [template, setTemplate] = useState<Template>('clean');
  const [chosen, setChosen] = useState('');
  const [slide, setSlide] = useState(1);
  const [wish, setWish] = useState<string | null>(null);
  const [make, making] = useMakePresentationMutation();
  const [change, changing] = useChangePresentationMutation();
  const [undo] = useUndoPresentationMutation();
  const [style] = useStylePresentationMutation();
  const [remove] = useDeletePresentationMutation();
  const toast = useToast();
  const wrong = (e: unknown) => toast('bad', `${asProblem(e).message} ${asProblem(e).hint}`);

  const create = async () => {
    const r = await make({ topic, template });
    if (r.error) return wrong(r.error);
    setChosen(r.data.id);
    setSlide(1);
    setTopic('');
  };
  const save = async (p: Presentation) => {
    try {
      const file = await (await call(`/presentations/${p.id}/page`)).blob();
      const link = Object.assign(document.createElement('a'), {
        href: URL.createObjectURL(file),
        download: `${p.title.replace(/[^\w -]+/g, '').trim() || 'presentation'}.html`,
      });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (e) {
      wrong(e);
    }
  };
  return (
    <Card title="Presentation" actions={<Badge tone="ai">Sandboxed preview</Badge>}>
      <form
        className={s.go}
        onSubmit={(e) => {
          e.preventDefault();
          if (topic.trim().length > 2) void create();
        }}
      >
        <Field label="Topic or document" hideLabel icon="presentation">
          {(p) => (
            <input
              {...p}
              value={topic}
              maxLength={2000}
              placeholder="Topic or document: Alpha steering update"
              onChange={(e) => setTopic(e.target.value)}
            />
          )}
        </Field>
        <Select
          label="Template"
          prefix="Template"
          value={template}
          options={templates}
          onChange={(v) => setTemplate(v as Template)}
        />
        <Button
          type="submit"
          variant="primary"
          disabled={topic.trim().length < 3}
          loading={making.isLoading && 'Writing slides'}
        >
          Create
        </Button>
      </form>
      <Loaded query={query} what="your presentations">
        {({ items }) => {
          const p = items.find((i) => i.id === chosen) ?? items[0];
          if (!p)
            return (
              <StatePanel
                art="list"
                title="No presentation yet"
                text="Name a topic. Lumi looks in your indexed documents and builds the slides."
              />
            );
          const n = Math.min(slide, p.slides.length);
          return (
            <>
              <div className={s.go}>
                <Select
                  label="Presentation"
                  value={p.id}
                  options={items.map((i) => ({ value: i.id, label: i.title }))}
                  onChange={(v) => {
                    setChosen(v);
                    setSlide(1);
                  }}
                />
                <Select
                  label="Template of this presentation"
                  prefix="Template"
                  value={p.template}
                  options={templates}
                  onChange={(v) => void style({ id: p.id, template: v as Template })}
                />
                <IconButton label={`Delete ${p.title}`} icon="trash-2" onClick={() => void remove(p.id)} />
              </div>
              <Frame p={p} slide={n} />
              <div className={s.pager}>
                <IconButton
                  label="Previous slide"
                  icon="chevron-left"
                  bordered
                  disabled={n < 2}
                  onClick={() => setSlide(n - 1)}
                />
                <span aria-live="polite">
                  Slide {n} / {p.slides.length}
                </span>
                <IconButton
                  label="Next slide"
                  icon="chevron-right"
                  bordered
                  disabled={n >= p.slides.length}
                  onClick={() => setSlide(n + 1)}
                />
              </div>
              {p.slides[n - 1]?.notes && (
                <p className={s.muted}>
                  <strong>What to say:</strong> {p.slides[n - 1]!.notes}
                </p>
              )}
              <p className={s.muted}>
                {p.sources.length
                  ? `Made from ${p.sources.join(', ')}`
                  : 'No document matched the topic, so check every fact.'}
              </p>
              <div className={s.pager} style={{ justifyContent: 'flex-start' }}>
                <Button variant="primary" icon="download" onClick={() => void save(p)}>
                  Download HTML file
                </Button>
                <Button onClick={() => setWish('')}>Make changes</Button>
                {p.can_undo && (
                  <Button variant="ghost" icon="undo-2" onClick={() => void undo(p.id)}>
                    Undo last change
                  </Button>
                )}
              </div>
              {wish !== null && (
                <Dialog
                  title="Make changes"
                  sub="Say what should be different. You can undo it."
                  icon="pencil"
                  tone="ai"
                  onClose={() => setWish(null)}
                  footer={
                    <>
                      <Button variant="ghost" onClick={() => setWish(null)}>
                        Cancel
                      </Button>
                      <Button
                        variant="primary"
                        disabled={wish.trim().length < 2}
                        loading={changing.isLoading && 'Changing'}
                        onClick={async () => {
                          const r = await change({ id: p.id, wish });
                          if (r.error) wrong(r.error);
                          else setWish(null);
                        }}
                      >
                        Change it
                      </Button>
                    </>
                  }
                >
                  <Field label="What should change?">
                    {(x) => (
                      <textarea
                        {...x}
                        rows={3}
                        value={wish}
                        maxLength={2000}
                        placeholder="For example: make slide 2 shorter"
                        onChange={(e) => setWish(e.target.value)}
                      />
                    )}
                  </Field>
                </Dialog>
              )}
            </>
          );
        }}
      </Loaded>
    </Card>
  );
}

function DraftBox({ d, onAgain, busy }: { d: Draft; onAgain?: () => void; busy?: boolean }) {
  const [mine, setMine] = useState<{ subject: string; body: string; version: number } | null>(null);
  const [edit, saving] = useEditDraftMutation();
  const [remove] = useDeleteDraftMutation();
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${d.subject}\n\n${d.body}`);
      toast('ok', 'Copied. Paste it into your mail app.');
    } catch {
      toast('bad', 'The browser did not allow copying. Select the text and copy it.');
    }
  };
  const save = async () => {
    const r = await edit({ id: d.id, ...mine! });
    if (!r.error) return setMine(null);
    const p = asProblem(r.error);
    toast(
      'bad',
      p.kind === 'conflict'
        ? 'This draft changed somewhere else. Copy your text, then cancel to see the new version.'
        : p.message,
    );
  };
  if (mine)
    return (
      <div className={s.draft}>
        <Field label="Subject">
          {(x) => (
            <input
              {...x}
              value={mine.subject}
              onChange={(e) => setMine({ ...mine, subject: e.target.value })}
            />
          )}
        </Field>
        <Field label="Text">
          {(x) => (
            <textarea
              {...x}
              rows={8}
              value={mine.body}
              onChange={(e) => setMine({ ...mine, body: e.target.value })}
            />
          )}
        </Field>
        <div className={s.pager}>
          <Button variant="primary" loading={saving.isLoading && 'Saving'} onClick={() => void save()}>
            Save draft
          </Button>
          <Button variant="ghost" onClick={() => setMine(null)}>
            Cancel
          </Button>
        </div>
      </div>
    );
  return (
    <>
      <div className={s.draft}>
        <strong>{d.subject}</strong>
        <div>{d.body}</div>
      </div>
      <div className={s.pager} style={{ justifyContent: 'flex-start' }}>
        <Button variant="primary" icon="copy" onClick={() => void copy()}>
          Copy draft
        </Button>
        <Button onClick={() => setMine({ subject: d.subject, body: d.body, version: d.version })}>
          Edit
        </Button>
        {onAgain && (
          <Button variant="ghost" icon="refresh-cw" loading={busy && 'Writing'} onClick={onAgain}>
            Regenerate
          </Button>
        )}
        <IconButton
          label={`Delete the draft “${d.subject}”`}
          icon="trash-2"
          onClick={() => void remove(d.id)}
        />
      </div>
    </>
  );
}

const states: Record<Mail['status'], ['ai' | 'warn' | 'idle', string]> = {
  draft: ['ai', 'Draft ready'],
  needs_reply: ['warn', 'Needs reply'],
  read: ['idle', 'No question'],
};

function Emails() {
  const query = useEmailsQuery();
  const [chosen, setChosen] = useState('');
  const [wish, setWish] = useState('');
  const [write, writing] = useWriteDraftMutation();
  const toast = useToast();
  const zone = useZone();
  const draft = async (id: string) => {
    const r = await write({ id, wish });
    if (r.error) toast('bad', `${asProblem(r.error).message} ${asProblem(r.error).hint}`);
    else setWish('');
  };
  return (
    <Card title="Email assistant" actions={<Badge tone="info">Drafts only</Badge>}>
      <Notice tone="warn" icon="info" boxed>
        <strong>Nothing is ever sent from here.</strong> Copy the draft into your mail app.
      </Notice>
      <Loaded query={query} what="your mails">
        {({ items, drafts }) => {
          const m = items.find((i) => i.id === chosen) ?? items[0];
          return (
            <>
              {items.length === 0 && drafts.length === 0 && (
                <StatePanel
                  art="inbox"
                  title="No mails found"
                  text="Lumi reads mails saved as .eml files in your allowed folders."
                />
              )}
              <ul className={s.pick}>
                {items.map((i) => (
                  <li key={i.id}>
                    <button
                      type="button"
                      aria-current={i.id === m?.id || undefined}
                      onClick={() => setChosen(i.id)}
                    >
                      <span>
                        <strong>{i.name}</strong>
                        <small>
                          {i.subject} · {whenWords(i.at, zone)}
                        </small>
                      </span>
                      <Badge tone={states[i.status][0]}>{states[i.status][1]}</Badge>
                    </button>
                  </li>
                ))}
              </ul>
              {m && (
                <>
                  <pre className={s.mail} tabIndex={0} aria-label={`Mail from ${m.name}`}>
                    {m.body}
                  </pre>
                  <Field label="What should the reply say?" help="Optional">
                    {(x) => (
                      <input
                        {...x}
                        value={wish}
                        maxLength={2000}
                        placeholder="For example: 16:00 works for me"
                        onChange={(e) => setWish(e.target.value)}
                      />
                    )}
                  </Field>
                  {m.draft ? (
                    <DraftBox
                      key={m.draft.id}
                      d={m.draft}
                      busy={writing.isLoading}
                      onAgain={() => void draft(m.id)}
                    />
                  ) : (
                    <Button
                      variant="primary"
                      icon="sparkles"
                      loading={writing.isLoading && 'Writing'}
                      onClick={() => void draft(m.id)}
                    >
                      Write a draft
                    </Button>
                  )}
                </>
              )}
              {drafts.length > 0 && <strong>Drafts from Chat</strong>}
              {drafts.map((d) => (
                <div key={d.id} className={s.col}>
                  <span className={s.muted}>To {d.recipient}</span>
                  <DraftBox d={d} />
                </div>
              ))}
            </>
          );
        }}
      </Loaded>
    </Card>
  );
}

export default function Present() {
  return (
    <div className={s.col}>
      <PageHead title="Presentation & email" sub="Two assistants that prepare things for you to review">
        <AssistantTabs at="present" />
      </PageHead>
      <div className={s.two} data-even="true">
        <Presentations />
        <Emails />
      </div>
    </div>
  );
}
