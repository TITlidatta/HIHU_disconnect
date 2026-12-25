import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { asProblem } from '@/api/http';
import { useToolsQuery } from '@/features/assistants/toolsApi';
import {
  isBusy,
  runWords,
  stepWords as statusWords,
  useRunQuery,
  type StepStatus,
} from '@/features/runs/api';
import { useDebounced } from '@/lib/hooks';
import { usd } from '@/lib/money';
import { useToast } from '@/store';
import { Dialog } from '@/ui/Dialog';
import { Icon } from '@/ui/Icon';
import { Badge, Button, Card, Field, IconButton, kit, LinkButton, Notice, PageHead } from '@/ui/kit';
import { Loaded } from '@/ui/states';
import {
  useCheckWorkflowQuery, useSaveWorkflowMutation, useSimulateWorkflowMutation, useWorkflowQuery, useWorkflowsQuery, type Workflow,
} from './api'; // prettier-ignore
import { Canvas } from './Canvas';
import { StepPanel } from './StepPanel';
import {
  addable, addLink, addStep, editStep, history, kinds, linkProblem, numbers, portNames, removeLink, removeStep, sameDoc, stepWords, tidy,
  type Doc, type Graph, type Link as Wire, type Step, type StepType,
} from './graph'; // prettier-ignore
import s from './workflows.module.scss';

const slot = (id: string) => `lumi.workflow.${id}`;
const docOf = (w: Workflow): Doc => ({ name: w.name, graph: w.graph });
type Kept = { version: number; doc: Doc };
/** Work that was not saved yet survives a reload and a look at another screen. */
function kept(id: string): Kept | null {
  try {
    return JSON.parse(sessionStorage.getItem(slot(id)) ?? 'null') as Kept | null;
  } catch {
    return null;
  }
}

function SaveDialog({
  next,
  busy,
  onSave,
  onClose,
}: {
  next: number;
  busy: boolean;
  onSave: (note: string) => void;
  onClose: () => void;
}) {
  const [note, setNote] = useState('');
  return (
    <Dialog
      title={`Save version ${next}`}
      sub="Older versions stay. You can compare them and go back."
      icon="history"
      tone="info"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy && 'Saving'} onClick={() => onSave(note)}>
            Save
          </Button>
        </>
      }
    >
      <Field label="What changed? (optional)">
        {(p) => (
          <input
            {...p}
            data-autofocus
            value={note}
            maxLength={120}
            placeholder="Moved to Thursday"
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && onSave(note)}
          />
        )}
      </Field>
    </Dialog>
  );
}

function Editor({ w }: { w: Workflow }) {
  const [start] = useState(() => kept(w.id));
  const [base, setBase] = useState<Kept>({ version: start?.version ?? w.version, doc: docOf(w) });
  const [h, act] = useReducer(history, null, () => ({
    past: start ? [docOf(w)] : [],
    now: start?.doc ?? docOf(w),
    next: [],
    key: '',
  }));
  const { name, graph } = h.now;
  const [chosen, setChosen] = useState(graph.steps[0]?.id ?? '');
  const [asking, setAsking] = useState<'save' | 'conflict' | null>(null);
  const [run, setRun] = useState<{ id: number; doc: Doc } | null>(null);
  const [save, saving] = useSaveWorkflowMutation();
  const [simulate, simulating] = useSimulateWorkflowMutation();
  const toast = useToast();
  const navigate = useNavigate();
  const dirty = !sameDoc(h.now, base.doc);

  // Someone saved elsewhere and nothing is unsaved here: show the newest version.
  if (w.version !== base.version && !dirty && !saving.isLoading) {
    setBase({ version: w.version, doc: docOf(w) });
    act({ type: 'reset', doc: docOf(w) });
  }
  useEffect(() => {
    if (dirty) sessionStorage.setItem(slot(w.id), JSON.stringify({ version: base.version, doc: h.now }));
    else sessionStorage.removeItem(slot(w.id));
  }, [dirty, h.now, base.version, w.id]);

  // Moving a card changes nothing that has to be checked.
  const calm = useDebounced(graph, 400);
  const still = useMemo(() => ({ ...calm, steps: calm.steps.map((x) => ({ ...x, x: 0, y: 0 })) }), [calm]);
  const check = useCheckWorkflowQuery({ graph: still, workflow_id: w.id });
  const issues = check.data?.issues ?? [];
  const seen = calm === graph && !check.isFetching;

  const firstRun = useRunQuery(run?.id ?? 0, { skip: !run });
  const result = useRunQuery(run?.id ?? 0, {
    skip: !run,
    pollingInterval: isBusy(firstRun.data) ? 1000 : 0,
  }).data;
  const results = useMemo(() => {
    if (!result) return null;
    const out = new Map<string, StepStatus>();
    for (const x of result.steps) {
      const id = x.key.split(/[./]/)[0]!;
      if (out.get(id) !== 'failed') out.set(id, x.status);
    }
    return out;
  }, [result]);

  const workflows = useWorkflowsQuery().data?.items;
  const tools = useToolsQuery().data?.items;
  const words = useMemo(() => {
    const names = {
      workflows: new Map(workflows?.map((x) => [x.id, x.name])),
      tools: new Map(tools?.map((x) => [x.name, x.label])),
    };
    return (x: Step) => stepWords(x, names);
  }, [workflows, tools]);

  const change = useCallback(
    (fn: (g: Graph) => Graph, key?: string) =>
      act({
        type: 'do',
        change: (d) => {
          const g = fn(d.graph);
          return g === d.graph ? d : { ...d, graph: g };
        },
        ...(key && { key }),
      }),
    [],
  );
  const step = graph.steps.find((x) => x.id === chosen) ?? graph.steps[0];
  const number = numbers(graph);
  const goTo = (id: string) => {
    setChosen(id);
    document.getElementById(`step-${id}`)?.focus();
  };
  const add = (type: StepType) => {
    const made = addStep(graph, type, step?.id ?? '');
    change(() => made.graph);
    setChosen(made.id);
  };
  const remove = (id: string) => {
    change((g) => removeStep(g, id));
    setChosen(graph.links.find((l) => l.target === id)?.source ?? graph.steps[0]!.id);
  };
  const link = (l: Wire) => {
    const why = linkProblem(graph, l);
    if (why) return toast('bad', why);
    change((g) => addLink(g, l));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || (e.target as HTMLElement).closest?.('[role="dialog"]')) return;
      const key = e.key.toLowerCase();
      if (key === 'z' || key === 'y') {
        e.preventDefault();
        act(key === 'y' || e.shiftKey ? { type: 'redo' } : { type: 'undo' });
      } else if (key === 's') {
        e.preventDefault();
        setAsking('save');
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const send = async (note: string, version = base.version) => {
    const doc = h.now;
    const r = await save({ id: w.id, name: doc.name, graph: doc.graph, version, note });
    if (r.error) {
      const p = asProblem(r.error);
      if (p.kind === 'conflict') return setAsking('conflict');
      return toast('bad', p.fields?.['name'] ?? `${p.message} ${p.hint}`);
    }
    // The backend fills in defaults, so its answer is what later changes are compared with.
    setBase({ version: r.data.version, doc: docOf(r.data) });
    if (!sameDoc(doc, docOf(r.data))) act({ type: 'reset', doc: docOf(r.data) });
    setAsking(null);
    toast('ok', `Version ${r.data.version} saved`);
  };
  const tryOut = async () => {
    const r = await simulate({ graph, workflow_id: w.id, name, version: dirty ? 0 : base.version });
    if (r.error) return toast('bad', `${asProblem(r.error).message} ${asProblem(r.error).hint}`);
    setRun({ id: r.data.run, doc: h.now });
  };
  const chosenRuns = result?.steps.filter((x) => step && x.key.split(/[./]/)[0] === step.id) ?? [];
  return (
    <div className={s.col}>
      <PageHead
        title={name}
        sub={
          <span role="status">
            Workflow · version {base.version}
            {dirty && ' · unsaved changes'}
          </span>
        }
      >
        <IconButton
          label="Undo (Ctrl Z)"
          icon="undo-2"
          disabled={!h.past.length}
          onClick={() => act({ type: 'undo' })}
        />
        <IconButton
          label="Redo (Ctrl Shift Z)"
          icon="redo-2"
          disabled={!h.next.length}
          onClick={() => act({ type: 'redo' })}
        />
        <Button
          icon="badge-check"
          onClick={async () => {
            const r = await check.refetch();
            const n = r.data?.issues.length;
            if (n === 0) toast('ok', 'No problems found');
            else if (n) goTo(r.data!.issues.find((i) => i.step)?.step ?? chosen);
            else toast('bad', asProblem(r.error).message);
          }}
        >
          Check
        </Button>
        <Button
          icon="eye"
          loading={simulating.isLoading && 'Starting'}
          disabled={issues.length > 0}
          onClick={() => void tryOut()}
        >
          Simulate
        </Button>
        <Button icon="history" onClick={() => void navigate(`/workflows/${w.id}/history`)}>
          History
        </Button>
        <Button variant="primary" disabled={!dirty} onClick={() => setAsking('save')}>
          Save version
        </Button>
      </PageHead>
      <div className={s.builder}>
        <div className={s.col}>
          <Canvas
            graph={graph}
            chosen={step?.id ?? ''}
            issues={issues}
            words={words}
            results={results}
            onChoose={setChosen}
            onMove={(id, x, y, key) => change((g) => editStep(g, id, { x, y }), key)}
            onLink={link}
            onRemove={remove}
          />
          <p className={s.muted}>
            Pull a card to move it, or use the arrow keys. Pull from a circle to link two steps, or use
            “Connect to…”. Delete removes a step.{' '}
            <LinkButton onClick={() => change(tidy)}>Tidy up</LinkButton>
          </p>
          <Card title="Links">
            {graph.links.length === 0 ? (
              <span className={s.muted}>No links yet.</span>
            ) : (
              <div className={kit.tableWrap}>
                <table className={kit.table}>
                  <thead>
                    <tr>
                      <th>From</th>
                      <th>When</th>
                      <th>To</th>
                      <th>
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...graph.links]
                      .sort(
                        (a, b) =>
                          number.get(a.source)! - number.get(b.source)! ||
                          number.get(a.target)! - number.get(b.target)!,
                      )
                      .map((l) => {
                        const names = [l.source, l.target].map((id) => {
                          const x = graph.steps.find((t) => t.id === id)!;
                          return (
                            <td key={id}>
                              <LinkButton onClick={() => goTo(id)}>
                                Step {number.get(id)} · {kinds[x.type].name}
                              </LinkButton>
                            </td>
                          );
                        });
                        return (
                          <tr key={`${l.source}-${l.port}-${l.target}`}>
                            {names[0]}
                            <td>{portNames[l.port]}</td>
                            {names[1]}
                            <td>
                              <IconButton
                                label={`Remove the link from step ${number.get(l.source)} to step ${number.get(l.target)}`}
                                icon="x"
                                onClick={() => change((g) => removeLink(g, l))}
                              />
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
        <div className={s.col}>
          <Card title="Add a step">
            <div className={s.palette}>
              {addable.map((t) => (
                <Button key={t} size="sm" icon={kinds[t].icon} onClick={() => add(t)}>
                  {kinds[t].name}
                </Button>
              ))}
            </div>
          </Card>
          {issues.length > 0 && (
            <section className={s.problems} aria-label="Problems" role="status">
              <strong>
                {issues.length} {issues.length === 1 ? 'problem' : 'problems'}
              </strong>
              <ul>
                {issues.map((i) => {
                  const x = graph.steps.find((t) => t.id === i.step);
                  return (
                    <li key={`${i.step} ${i.field} ${i.text}`}>
                      <Icon name="circle-alert" size={14} />
                      <span>
                        {x && (
                          <LinkButton onClick={() => goTo(x.id)}>
                            {kinds[x.type].name} (step {number.get(x.id)})
                          </LinkButton>
                        )}{' '}
                        {i.text}.
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {check.error && (
            <Notice tone="bad" icon="circle-x" boxed>
              The check did not work. {asProblem(check.error).message}
            </Notice>
          )}
          {!issues.length && check.data && seen && (
            <Notice tone="ok" icon="badge-check" boxed>
              No problems found.
            </Notice>
          )}
          {result && (
            <Card
              title="Simulation"
              actions={
                <span role="status">
                  <Badge tone={runWords[result.status][0]}>{runWords[result.status][1]}</Badge>
                </span>
              }
            >
              <p className={s.muted}>
                Nothing was changed, sent or asked. The assistants answered for real, for{' '}
                {usd(result.cost_nano)}.
                {run && !sameDoc(run.doc, h.now) && ' You changed the workflow since then.'}
              </p>
              {chosenRuns.map((x) => (
                <div key={x.key} className={s.result}>
                  <strong>
                    {x.label}: {statusWords[x.status][1]}
                  </strong>
                  {(x.error || x.text) && (
                    <p>{x.error || (x.text.length > 600 ? `${x.text.slice(0, 600)}…` : x.text)}</p>
                  )}
                </div>
              ))}
              <Link to={`/runs/${result.id}`}>See every step</Link>
            </Card>
          )}
          {step && (
            <StepPanel
              key={step.id}
              graph={graph}
              step={step}
              own={w.id}
              issues={issues}
              words={words}
              onEdit={(part, key) => change((g) => editStep(g, step.id, part), key && `${step.id} ${key}`)}
              onLink={link}
              onUnlink={(l) => change((g) => removeLink(g, l))}
              onRemove={() => remove(step.id)}
            />
          )}
          <Card title="Workflow">
            <Field label="Name">
              {(p) => (
                <input
                  {...p}
                  value={name}
                  maxLength={80}
                  onChange={(e) =>
                    act({ type: 'do', key: 'name', change: (d) => ({ ...d, name: e.target.value }) })
                  }
                />
              )}
            </Field>
          </Card>
        </div>
      </div>
      {asking === 'save' && dirty && (
        <SaveDialog
          next={base.version + 1}
          busy={saving.isLoading}
          onSave={(note) => void send(note)}
          onClose={() => setAsking(null)}
        />
      )}
      {asking === 'conflict' && (
        <Dialog
          title="This workflow was saved somewhere else"
          sub={`You started from version ${base.version}. Now there is version ${w.version}. Both stay in the history, whatever you choose.`}
          icon="git-branch"
          tone="warn"
          onClose={() => setAsking(null)}
          footer={
            <>
              <Button
                onClick={() => {
                  act({ type: 'reset', doc: docOf(w), from: h.now });
                  setBase({ version: w.version, doc: docOf(w) });
                  setAsking(null);
                }}
              >
                Show version {w.version} (Undo brings mine back)
              </Button>
              <Button
                variant="primary"
                loading={saving.isLoading && 'Saving'}
                onClick={() => void send('Saved over a newer version', w.version)}
              >
                Save mine as the newest
              </Button>
            </>
          }
        />
      )}
    </div>
  );
}

export default function Builder() {
  const id = useParams()['id']!;
  const query = useWorkflowQuery(id, { refetchOnMountOrArgChange: true });
  return (
    <Loaded query={query} what="this workflow" rows={8}>
      {(w) => <Editor key={w.id} w={w} />}
    </Loaded>
  );
}
