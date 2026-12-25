/* The settings of the chosen step. */
import { useRef } from 'react';
import { useAssistantsQuery } from '@/features/chat/api';
import { useToolsQuery } from '@/features/assistants/toolsApi';
import { repeatKey, repeatOptions, fromKey } from '@/features/calendar/repeat';
import { useFoldersQuery } from '@/features/files/api';
import { today } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { Icon } from '@/ui/Icon';
import { Card, Field, IconButton, Switch } from '@/ui/kit';
import { useWorkflowsQuery } from './api';
import {
  after, kinds, knownAt, linkProblem, newTrigger, numbers, ops, portNames, portsOf, triggerKinds, type Graph, type Issue, type Link, type Step, type Trigger,
  type TriggerKind,
} from './graph'; // prettier-ignore
import s from './workflows.module.scss';

type Edit = (part: Partial<Step>, key?: string) => void;

/** A text that may hold {{variables}}, with buttons to put them in. */
function VarText({
  label,
  value,
  error,
  help,
  rows = 1,
  known,
  onChange,
}: {
  label: string;
  value: string;
  error?: string | undefined;
  help?: string;
  rows?: number;
  known: string[];
  onChange: (v: string) => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const put = (name: string) => {
    const [a, b] = [box.current?.selectionStart ?? value.length, box.current?.selectionEnd ?? value.length];
    onChange(`${value.slice(0, a)}{{${name}}}${value.slice(b)}`);
    box.current?.focus();
  };
  return (
    <div>
      <Field label={label} error={error} {...(help && { help })}>
        {(p) => (
          <textarea {...p} ref={box} rows={rows} value={value} onChange={(e) => onChange(e.target.value)} />
        )}
      </Field>
      {known.length > 0 && (
        <div className={s.vars} role="group" aria-label={`Put a variable into “${label}”`}>
          {known.map((v) => (
            <button key={v} type="button" onClick={() => put(v)}>
              {v}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function VarSelect({
  label,
  value,
  known,
  error,
  onChange,
}: {
  label: string;
  value: string;
  known: string[];
  error?: string | undefined;
  onChange: (v: string) => void;
}) {
  return (
    <Field label={label} icon="tag" error={error}>
      {(p) => (
        <select {...p} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Pick a variable</option>
          {[...new Set([...known, ...(value ? [value] : [])])].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      )}
    </Field>
  );
}

function TriggerFields({
  t,
  own,
  error,
  onEdit,
  onRemove,
}: {
  t: Trigger;
  own: string;
  error: string | undefined;
  onEdit: (part: Partial<Trigger>, key?: string) => void;
  onRemove: () => void;
}) {
  const folders = useFoldersQuery().data?.items ?? [];
  const workflows = useWorkflowsQuery().data?.items ?? [];
  const day = t.start_local.slice(0, 10);
  const kind = triggerKinds[t.kind];
  return (
    <fieldset className={s.trigger}>
      <legend className="sr-only">{kind.name}</legend>
      <div className={s.line}>
        <strong>
          <Icon name={kind.icon} size={15} /> {kind.name}
        </strong>
        <span className={s.line}>
          <Switch label={`${kind.name} on`} on={t.on} onChange={(on) => onEdit({ on })} />
          <IconButton label={`Remove ${kind.name}`} icon="trash-2" onClick={onRemove} />
        </span>
      </div>
      {t.kind === 'schedule' && (
        <>
          <Field label="First time" error={error}>
            {(p) => (
              <input
                {...p}
                type="datetime-local"
                value={t.start_local}
                onChange={(e) => {
                  const start_local = e.target.value;
                  // “Every Friday” follows the day when the day changes.
                  const same = t.repeat?.freq === 'weekly' && t.repeat.days?.length === 1 && start_local;
                  const own = same
                    ? repeatOptions('', start_local.slice(0, 10)).find((o) =>
                        /^\["weekly",1,\["\w+"\]\]$/.test(o.value),
                      )
                    : undefined;
                  onEdit(
                    {
                      start_local,
                      ...(own && { repeat: { ...fromKey(own.value, '')!, interval: t.repeat!.interval } }),
                    },
                    'start',
                  );
                }}
              />
            )}
          </Field>
          <Field label="Repeat">
            {(p) => (
              <select
                {...p}
                value={repeatKey(t.repeat)}
                disabled={!day}
                onChange={(e) => onEdit({ repeat: fromKey(e.target.value, '') })}
              >
                {(day ? repeatOptions(repeatKey(t.repeat), day) : []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </>
      )}
      {t.kind === 'file' && (
        <>
          <Field label="Folder" error={error} help="Folders are allowed on the Files screen">
            {(p) => (
              <input
                {...p}
                list={`folders-${t.id}`}
                value={t.folder}
                spellCheck={false}
                onChange={(e) => onEdit({ folder: e.target.value }, 'folder')}
              />
            )}
          </Field>
          <datalist id={`folders-${t.id}`}>
            {folders.map((f) => (
              <option key={f.id} value={f.path} />
            ))}
          </datalist>
          <Field label="Only files named" help="* means any. For example *.pdf">
            {(p) => (
              <input
                {...p}
                value={t.pattern}
                onChange={(e) => onEdit({ pattern: e.target.value }, 'pattern')}
              />
            )}
          </Field>
        </>
      )}
      {(t.kind === 'inbox' || t.kind === 'event') && (
        <Field
          label={t.kind === 'inbox' ? 'Only if the subject has' : 'Title of the event has'}
          error={error}
          {...(t.kind === 'inbox' && { help: 'Empty means every new mail' })}
        >
          {(p) => (
            <input {...p} value={t.title} onChange={(e) => onEdit({ title: e.target.value }, 'title')} />
          )}
        </Field>
      )}
      {t.kind === 'event' && (
        <Field label="When it">
          {(p) => (
            <select
              {...p}
              value={t.when}
              onChange={(e) => onEdit({ when: e.target.value as Trigger['when'] })}
            >
              <option value="starts">starts</option>
              <option value="ends">ends</option>
            </select>
          )}
        </Field>
      )}
      {t.kind === 'workflow' && (
        <Field label="Workflow" error={error}>
          {(p) => (
            <select {...p} value={t.workflow} onChange={(e) => onEdit({ workflow: e.target.value })}>
              <option value="">Pick a workflow</option>
              {workflows
                .filter((w) => w.id !== own)
                .map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
            </select>
          )}
        </Field>
      )}
    </fieldset>
  );
}

function Fields({
  graph,
  step,
  own,
  wrong,
  edit,
}: {
  graph: Graph;
  step: Step;
  own: string;
  wrong: (field: string) => string | undefined;
  edit: Edit;
}) {
  const assistants = useAssistantsQuery().data?.items ?? [];
  const tools = useToolsQuery().data?.items ?? [];
  const workflows = useWorkflowsQuery().data?.items ?? [];
  const zone = useZone();
  const known = knownAt(graph, step.id);
  const save = (
    <Field label="Keep the result in" error={wrong('save')} help="A name for later steps, such as summary">
      {(p) => (
        <input
          {...p}
          value={step.save}
          spellCheck={false}
          placeholder="summary"
          onChange={(e) => edit({ save: e.target.value.trim() }, 'save')}
        />
      )}
    </Field>
  );
  if (step.type === 'trigger')
    return (
      <>
        {step.triggers.map((t, i) => (
          <TriggerFields
            key={t.id}
            t={t}
            own={own}
            error={wrong(`triggers.${i}`)}
            onEdit={(part, key) =>
              edit(
                { triggers: step.triggers.map((x) => (x.id === t.id ? { ...x, ...part } : x)) },
                key && `${t.id}.${key}`,
              )
            }
            onRemove={() => edit({ triggers: step.triggers.filter((x) => x.id !== t.id) })}
          />
        ))}
        {step.triggers.length === 0 && <p className={s.muted}>Runs only when you start it yourself.</p>}
        <Field label="Add a start">
          {(p) => (
            <select
              {...p}
              value=""
              onChange={(e) =>
                e.target.value &&
                edit({
                  triggers: [
                    ...step.triggers,
                    newTrigger(graph, e.target.value as TriggerKind, today(zone), zone),
                  ],
                })
              }
            >
              <option value="">Choose what starts it</option>
              {Object.entries(triggerKinds).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      </>
    );
  if (step.type === 'assistant')
    return (
      <>
        <Field label="Who" icon="bot" error={wrong('assistant')}>
          {(p) => (
            <select {...p} value={step.assistant} onChange={(e) => edit({ assistant: e.target.value })}>
              <option value="">Pick an assistant</option>
              {assistants
                .filter((a) => a.enabled || a.id === step.assistant)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          )}
        </Field>
        <VarText
          label="What to do"
          rows={4}
          value={step.prompt}
          known={known}
          error={wrong('prompt')}
          onChange={(prompt) => edit({ prompt }, 'prompt')}
        />
        {save}
      </>
    );
  if (step.type === 'action') {
    const tool = tools.find((t) => t.name === step.tool);
    return (
      <>
        <Field label="Action" error={wrong('tool')}>
          {(p) => (
            <select {...p} value={step.tool} onChange={(e) => edit({ tool: e.target.value, args: {} })}>
              <option value="">Pick an action</option>
              {[...new Set(tools.map((t) => t.area))].map((area) => (
                <optgroup key={area} label={area}>
                  {tools
                    .filter((t) => t.area === area)
                    .map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.label}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          )}
        </Field>
        {tool?.fields.map((f) => (
          <VarText
            key={f.name}
            label={`${f.name.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())}${f.required ? '' : ' (optional)'}`}
            value={step.args[f.name] ?? ''}
            known={known}
            help={f.many ? `${f.help} One per line.`.trim() : f.help}
            error={wrong(`args.${f.name}`)}
            onChange={(v) => edit({ args: { ...step.args, [f.name]: v } }, `args.${f.name}`)}
          />
        ))}
        {save}
      </>
    );
  }
  if (step.type === 'condition')
    return (
      <>
        <VarSelect
          label="If"
          value={step.var}
          known={known}
          error={wrong('var')}
          onChange={(v) => edit({ var: v })}
        />
        <Field label="Comparison" error={wrong('op')}>
          {(p) => (
            <select {...p} value={step.op} onChange={(e) => edit({ op: e.target.value })}>
              {Object.entries(ops).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          )}
        </Field>
        {!['empty', 'not_empty'].includes(step.op) && (
          <VarText
            label="Value"
            value={step.value}
            known={known}
            error={wrong('value')}
            onChange={(value) => edit({ value }, 'value')}
          />
        )}
      </>
    );
  if (step.type === 'loop')
    return (
      <>
        <VarSelect
          label="Go through the list in"
          value={step.items}
          known={known}
          error={wrong('items')}
          onChange={(items) => edit({ items })}
        />
        <Field label="Call each one" error={wrong('item')} help="Steps on the “Each” path can use this name">
          {(p) => (
            <input
              {...p}
              value={step.item}
              spellCheck={false}
              onChange={(e) => edit({ item: e.target.value.trim() }, 'item')}
            />
          )}
        </Field>
      </>
    );
  if (step.type === 'variable')
    return (
      <>
        <Field label="Name" error={wrong('var')}>
          {(p) => (
            <input
              {...p}
              value={step.var}
              spellCheck={false}
              placeholder="team"
              onChange={(e) => edit({ var: e.target.value.trim() }, 'var')}
            />
          )}
        </Field>
        <VarText
          label="Value"
          rows={2}
          value={step.value}
          known={known}
          error={wrong('value')}
          help="For a list, write one thing per line"
          onChange={(value) => edit({ value }, 'value')}
        />
      </>
    );
  if (step.type === 'subflow') {
    const inner = workflows.find((w) => w.id === step.workflow);
    return (
      <>
        <Field label="Workflow" icon="workflow" error={wrong('workflow')}>
          {(p) => (
            <select
              {...p}
              value={step.workflow}
              onChange={(e) => edit({ workflow: e.target.value, version: 0 })}
            >
              <option value="">Pick a workflow</option>
              {workflows
                .filter((w) => w.id !== own)
                .map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
            </select>
          )}
        </Field>
        {inner && (
          <Field label="Version">
            {(p) => (
              <select {...p} value={step.version} onChange={(e) => edit({ version: Number(e.target.value) })}>
                <option value={0}>Always the newest</option>
                {Array.from({ length: inner.version }, (_, i) => inner.version - i).map((n) => (
                  <option key={n} value={n}>
                    v{n}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        {save}
      </>
    );
  }
  if (step.type === 'approval')
    return (
      <>
        <VarText
          label="What to ask me"
          rows={3}
          value={step.text}
          known={known}
          error={wrong('text')}
          onChange={(text) => edit({ text }, 'text')}
        />
        <Field label="Wait for how many minutes" error={wrong('minutes')}>
          {(p) => (
            <input
              {...p}
              type="number"
              min={1}
              max={1440}
              value={step.minutes || ''}
              onChange={(e) => edit({ minutes: Number(e.target.value) || 0 }, 'minutes')}
            />
          )}
        </Field>
        <Field label="Without my yes" help="Nothing behind this step happens without a yes">
          {(p) => (
            <select
              {...p}
              value={step.otherwise}
              onChange={(e) => edit({ otherwise: e.target.value as Step['otherwise'] })}
            >
              <option value="skip">Skip the steps behind it</option>
              <option value="stop">Stop and undo the earlier steps</option>
            </select>
          )}
        </Field>
      </>
    );
  return <p className={s.muted}>This path is finished here.</p>;
}

export function StepPanel({
  graph,
  step,
  own,
  issues,
  words,
  onEdit,
  onLink,
  onUnlink,
  onRemove,
}: {
  graph: Graph;
  step: Step;
  own: string;
  issues: Issue[];
  words: (x: Step) => string;
  onEdit: Edit;
  onLink: (l: Link) => void;
  onUnlink: (l: Link) => void;
  onRemove: () => void;
}) {
  const number = numbers(graph);
  const kind = kinds[step.type];
  const wrong = (field: string) => {
    const text = issues.find((i) => i.step === step.id && i.field === field)?.text;
    return text && `This step ${text}.`;
  };
  return (
    <Card
      title={
        <>
          <Icon name={kind.icon} size={16} /> {kind.name}
        </>
      }
      actions={
        step.type !== 'trigger' && <IconButton label="Remove this step" icon="trash-2" onClick={onRemove} />
      }
    >
      <div className={s.form}>
        <Fields graph={graph} step={step} own={own} wrong={wrong} edit={onEdit} />
        {portsOf(step.type).map((port) => (
          <div key={port} className={s.ways}>
            <span>{portNames[port]}</span>
            {after(graph, step.id, port).map((target) => (
              <span key={target} className={s.way}>
                Step {number.get(target)}
                <IconButton
                  label={`Remove the link to step ${number.get(target)}`}
                  icon="x"
                  onClick={() => onUnlink({ source: step.id, target, port })}
                />
              </span>
            ))}
            <Field label={`${portNames[port]}: connect to`} hideLabel>
              {(p) => (
                <select
                  {...p}
                  value=""
                  onChange={(e) =>
                    e.target.value && onLink({ source: step.id, target: e.target.value, port })
                  }
                >
                  <option value="">Connect to…</option>
                  {graph.steps
                    .filter((t) => !linkProblem(graph, { source: step.id, target: t.id, port }))
                    .sort((a, b) => number.get(a.id)! - number.get(b.id)!)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        Step {number.get(t.id)} · {kinds[t.type].name}: {words(t).slice(0, 40)}
                      </option>
                    ))}
                </select>
              )}
            </Field>
          </div>
        ))}
      </div>
    </Card>
  );
}
