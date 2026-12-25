import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { asProblem } from '@/api/http';
import { useAssistantsQuery } from '@/features/chat/api';
import { runWords } from '@/features/runs/api';
import { addDays, today, weekday, whenWords } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { useToast } from '@/store';
import { Dialog } from '@/ui/Dialog';
import { Badge, Button, Field, IconButton, kit, PageHead, Switch } from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import { useAddWorkflowMutation, useDeleteWorkflowMutation, useSwitchWorkflowMutation, useWorkflowsQuery, type WorkflowItem } from './api'; // prettier-ignore
import { editStep, addStep, newTrigger, type Graph } from './graph';
import { RunButton } from './RunButton';
import s from './workflows.module.scss';

/** “Every Friday, summarise my week and ask me before emailing it.” */
export function weekly(assistant: string, day: string, tz: string): Graph {
  const friday = addDays(day, (5 - weekday(day) + 7) % 7);
  let g: Graph = { steps: [], links: [] };
  const add = (type: Parameters<typeof addStep>[1], behind: string, part: Parameters<typeof editStep>[2]) => {
    const made = addStep(g, type, behind);
    g = editStep(made.graph, made.id, part);
    return made.id;
  };
  const start = add('trigger', '', {
    y: 160,
    triggers: [
      {
        ...newTrigger(g, 'schedule', friday, tz),
        start_local: `${friday}T16:00`,
        repeat: { freq: 'weekly', interval: 1, days: ['friday'] },
      },
    ],
  });
  const sum = add('assistant', start, {
    assistant,
    prompt: 'Summarise my week from my calendar and my tasks: what was done, what is open, what comes next.',
    save: 'summary',
  });
  const filled = add('condition', sum, { var: 'summary' });
  const ask = add('approval', filled, { text: 'Send this recap by email?\n\n{{summary}}' });
  add('action', ask, {
    tool: 'send_email',
    args: { to: '', subject: 'My week, {{today}}', body: '{{summary}}' },
  });
  return g;
}

function NewDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [from, setFrom] = useState<'empty' | 'weekly'>('empty');
  const [add, adding] = useAddWorkflowMutation();
  const assistants = useAssistantsQuery().data?.items ?? [];
  const zone = useZone();
  const navigate = useNavigate();
  const problem = adding.error ? asProblem(adding.error) : null;
  const send = async () => {
    const who = assistants.find((a) => a.id === 'personal') ?? assistants[0];
    const r = await add({
      name,
      ...(from === 'weekly' && { graph: weekly(who?.id ?? '', today(zone), zone) }),
    });
    if (!r.error) void navigate(`/workflows/${r.data.id}`);
  };
  return (
    <Dialog
      title="New workflow"
      sub="A workflow does several steps in a row, by itself or when you start it."
      icon="workflow"
      tone="info"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!name.trim()}
            loading={adding.isLoading && 'Creating'}
            onClick={() => void send()}
          >
            Create
          </Button>
        </>
      }
    >
      <div className={s.form}>
        <Field
          label="Name"
          required
          error={problem ? (problem.fields?.['name'] ?? problem.message) : undefined}
        >
          {(p) => (
            <input
              {...p}
              data-autofocus
              value={name}
              maxLength={80}
              placeholder="Weekly recap"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && name.trim() && void send()}
            />
          )}
        </Field>
        <Field label="Begin with">
          {(p) => (
            <select {...p} value={from} onChange={(e) => setFrom(e.target.value as typeof from)}>
              <option value="empty">An empty workflow</option>
              <option value="weekly">Every Friday, summarise my week and ask me before emailing it</option>
            </select>
          )}
        </Field>
      </div>
    </Dialog>
  );
}

function Row({ w }: { w: WorkflowItem }) {
  const [turn] = useSwitchWorkflowMutation();
  const [remove, removing] = useDeleteWorkflowMutation();
  const [sure, setSure] = useState(false);
  const toast = useToast();
  const zone = useZone();
  const said = (error: unknown) => {
    const p = asProblem(error);
    toast('bad', `${p.message} ${p.hint}`);
  };
  return (
    <tr>
      <td>
        <Link to={`/workflows/${w.id}`}>{w.name}</Link>
        <br />
        <small>
          v{w.version} · {w.steps} {w.steps === 1 ? 'step' : 'steps'}
        </small>{' '}
        {w.problems > 0 && (
          <Badge tone="bad">
            {w.problems} {w.problems === 1 ? 'problem' : 'problems'}
          </Badge>
        )}
      </td>
      <td>
        {w.starts.length ? w.starts.map((x) => <div key={x}>{x}</div>) : 'Only when you start it'}
        {w.next_at && <small>Next: {whenWords(w.next_at, zone)}</small>}
      </td>
      <td>
        {w.last_run ? (
          <>
            <Link to={`/runs/${w.last_run.id}`}>#{w.last_run.id}</Link>{' '}
            <Badge tone={runWords[w.last_run.status][0]}>{runWords[w.last_run.status][1]}</Badge>
            <br />
            <small>{whenWords(w.last_run.started_at, zone)}</small>
          </>
        ) : (
          'Never'
        )}
      </td>
      <td>
        <Switch
          label={`${w.name} on`}
          on={w.enabled}
          onChange={async (on) => {
            const r = await turn({ id: w.id, on });
            if (r.error) said(r.error);
          }}
        />
      </td>
      <td>
        <span className={s.line}>
          <RunButton id={w.id} name={w.name} small />
          <Link to={`/workflows/${w.id}/history`} aria-label={`History of ${w.name}`}>
            History
          </Link>
          <IconButton label={`Delete ${w.name}`} icon="trash-2" onClick={() => setSure(true)} />
        </span>
        {sure && (
          <Dialog
            title={`Delete “${w.name}”?`}
            sub="All its versions go too. Its runs stay in the list of runs."
            icon="trash-2"
            tone="bad"
            onClose={() => setSure(false)}
            footer={
              <>
                <Button variant="ghost" data-autofocus onClick={() => setSure(false)}>
                  Keep it
                </Button>
                <Button
                  variant="danger"
                  loading={removing.isLoading && 'Deleting'}
                  onClick={async () => {
                    const r = await remove(w.id);
                    if (r.error) said(r.error);
                    setSure(false);
                  }}
                >
                  Delete
                </Button>
              </>
            }
          />
        )}
      </td>
    </tr>
  );
}

export default function Workflows() {
  const query = useWorkflowsQuery(undefined, { pollingInterval: 15_000 });
  const [open, setOpen] = useState(false);
  return (
    <div className={s.col}>
      <PageHead title="Workflows" sub="Routines that Lumi does step by step, and asks when it should">
        <Button variant="primary" icon="plus" onClick={() => setOpen(true)}>
          New workflow
        </Button>
      </PageHead>
      <Loaded query={query} what="the workflows" rows={4}>
        {({ items }) =>
          items.length ? (
            <div className={kit.tableWrap}>
              <table className={kit.table}>
                <thead>
                  <tr>
                    <th>Workflow</th>
                    <th>What starts it</th>
                    <th>Last run</th>
                    <th>On</th>
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((w) => (
                    <Row key={w.id} w={w} />
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <StatePanel
              art="list"
              title="No workflows yet"
              text="For example: Every Friday, summarise my week and ask me before emailing it."
            >
              <Button variant="primary" icon="plus" onClick={() => setOpen(true)}>
                Create the first one
              </Button>
            </StatePanel>
          )
        }
      </Loaded>
      {open && <NewDialog onClose={() => setOpen(false)} />}
    </div>
  );
}
