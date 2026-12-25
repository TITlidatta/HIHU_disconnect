import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { asProblem } from '@/api/http';
import { timeOf, toInstant, toLocal, whenWords, zoneName } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import type { MergedLine } from '@/lib/merge';
import { useAppSelector, useToast } from '@/store';
import { ConflictDialog } from '@/ui/ConflictDialog';
import { useLayer } from '@/ui/Dialog';
import { Button, Field, IconButton, kit, Notice } from '@/ui/kit';
import {
  useAddTaskMutation,
  useDeleteTaskMutation,
  useRestoreTaskMutation,
  useSaveTaskMutation,
  type Task,
  type TaskFields,
} from './api';
import s from './tasks.module.scss';

const schema = z.object({
  title: z.string().trim().min(1, 'Give the task a title').max(120, 'Titles are limited to 120 characters'),
  due: z.string(),
  project: z.string().trim().max(60, 'Project names are limited to 60 characters'),
  priority: z.enum(['high', 'medium', 'low']),
  notes: z.string().max(2000, 'Notes are limited to 2000 characters'),
});
type Form = z.infer<typeof schema>;

const labels: Record<keyof TaskFields, string> = {
  title: 'Title',
  due_at: 'Due',
  project: 'Project',
  priority: 'Priority',
  notes: 'Notes',
};
const keys = Object.keys(labels) as (keyof TaskFields)[];

/** Field by field: my change wins where only I changed it, theirs where only they did. */
export function combineTasks(base: TaskFields, mine: TaskFields, theirs: TaskFields) {
  const merged = { ...theirs };
  const from = {} as Record<keyof TaskFields, MergedLine['from']>;
  let checks = 0;
  for (const k of keys) {
    const [b, m, t] = [base[k], mine[k], theirs[k]];
    if (m === t) from[k] = 'both';
    else if (m === b) from[k] = 'theirs';
    else {
      from[k] = t === b ? 'mine' : 'check';
      if (from[k] === 'check') checks++;
      Object.assign(merged, { [k]: m });
    }
  }
  return { merged, from, checks };
}

export function TaskPanel({
  task,
  projects,
  onClose,
}: {
  task: Task | null;
  projects: string[];
  onClose: () => void;
}) {
  const zone = useZone();
  const toast = useToast();
  const [base, setBase] = useState(task);
  const [theirs, setTheirs] = useState<Task | null>(null);
  const [add, adding] = useAddTaskMutation();
  const [save, saving] = useSaveTaskMutation();
  const [remove] = useDeleteTaskMutation();
  const [restore] = useRestoreTaskMutation();
  const tries = useAppSelector((x) => x.session.tries['task']);
  useLayer(onClose);
  const form = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: {
      title: task?.title ?? '',
      due: task?.due_at ? toLocal(task.due_at, zone) : '',
      project: task?.project ?? '',
      priority: task?.priority ?? 'medium',
      notes: task?.notes ?? '',
    },
  });
  const { errors } = form.formState;
  const busy = adding.isLoading || saving.isLoading;
  const failure = adding.error ?? saving.error;
  const problem = failure ? asProblem(failure) : null;

  const fields = (f: Form): TaskFields => ({
    title: f.title,
    project: f.project,
    priority: f.priority,
    notes: f.notes,
    due_at: f.due ? toInstant(f.due, zone).toISOString() : null,
  });
  const fill = (t: Task) =>
    form.reset({
      title: t.title,
      due: t.due_at ? toLocal(t.due_at, zone) : '',
      project: t.project,
      priority: t.priority,
      notes: t.notes,
    });

  async function send(values: TaskFields, on: Task | null) {
    const r = on ? await save({ ...on, ...values }) : await add(values);
    if (r.data) {
      toast('ok', 'Task saved');
      onClose();
      return;
    }
    const p = asProblem(r.error);
    if (p.kind === 'conflict') setTheirs(p.current as Task);
    else if (p.fields)
      for (const [k, message] of Object.entries(p.fields))
        form.setError(k === 'due_at' ? 'due' : (k as keyof Form), { message });
  }
  const show = (t: TaskFields) =>
    keys.map(
      (k) =>
        `${labels[k]}: ${k === 'due_at' ? (t.due_at ? whenWords(t.due_at, zone) : 'none') : t[k] || 'none'}`,
    );
  const mine = fields(form.getValues());
  const both = theirs && base ? combineTasks(base, mine, theirs) : null;

  const trash = async () => {
    if (!task) return;
    const r = await remove(task.id);
    if (r.error) return toast('bad', asProblem(r.error).message);
    toast('ok', 'Moved to Trash', { link: '/notes?view=trash', action: 'Open Trash' });
    onClose();
  };
  if (task?.deleted_at)
    return (
      <aside className={kit.drawer}>
        <Notice
          tone="warn"
          action={
            <Button size="sm" onClick={() => void restore(task.id).then(onClose)}>
              Restore
            </Button>
          }
        >
          This task is in Trash.
        </Notice>
      </aside>
    );

  return (
    <aside className={kit.drawer} aria-label={task ? 'Edit task' : 'New task'}>
      <div className={kit.cardHead}>
        <h2>{task ? 'Edit task' : 'New task'}</h2>
        <div className={kit.actions}>
          {task && <IconButton label="Move to Trash" icon="trash-2" onClick={() => void trash()} />}
          <IconButton label="Close" icon="x" onClick={onClose} />
        </div>
      </div>
      <form
        className={s.form}
        noValidate
        onSubmit={(e) => void form.handleSubmit((f) => send(fields(f), base))(e)}
      >
        <Field label="Title" required error={errors.title?.message}>
          {(p) => <input {...p} {...form.register('title')} autoFocus />}
        </Field>
        <Field label="Due" icon="calendar" error={errors.due?.message} help={`Your time (${zoneName(zone)})`}>
          {(p) => <input {...p} type="datetime-local" {...form.register('due')} />}
        </Field>
        <div className={s.pair}>
          <Field label="Project" error={errors.project?.message}>
            {(p) => <input {...p} list="projects" {...form.register('project')} />}
          </Field>
          <datalist id="projects">
            {projects.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
          <Field label="Priority">
            {(p) => (
              <select {...p} {...form.register('priority')}>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            )}
          </Field>
        </div>
        <Field label="Notes" error={errors.notes?.message}>
          {(p) => <textarea {...p} rows={4} placeholder="Add details..." {...form.register('notes')} />}
        </Field>
        {problem && problem.kind !== 'conflict' && !problem.fields && (
          <Notice tone="bad" icon="circle-x">
            <strong>Not saved.</strong> {problem.message} Your text is kept here.
          </Notice>
        )}
        <div className={s.foot}>
          <span role="status">
            {tries
              ? `Retrying ${tries} of 3`
              : base
                ? `Version ${base.version} · saved ${timeOf(base.updated_at, zone)}`
                : ''}
          </span>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy && 'Saving'}>
            Save
          </Button>
        </div>
      </form>
      {theirs && both && base && (
        <ConflictDialog
          what="task"
          busy={busy}
          mine={{ version: base.version, text: show(mine).join('\n') }}
          theirs={{
            version: theirs.version,
            text: show(theirs).join('\n'),
            at: timeOf(theirs.updated_at, zone),
          }}
          combined={{
            checks: both.checks,
            lines: show(both.merged).map((text, i) => ({ text, from: both.from[keys[i]!] })),
          }}
          onMine={() => void send(mine, theirs)}
          onCombine={() => void send(both.merged, theirs)}
          onTheirs={() => {
            fill(theirs);
            setBase(theirs);
            setTheirs(null);
          }}
          onClose={() => setTheirs(null)}
        />
      )}
    </aside>
  );
}
