import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { asProblem } from '@/api/http';
import { timeOf, toInstant, whenWords, zoneName, zones } from '@/lib/datetime';
import { useDebounced, useZone } from '@/lib/hooks';
import { mergeFields } from '@/lib/merge';
import { useAppSelector, useToast } from '@/store';
import { ConflictDialog } from '@/ui/ConflictDialog';
import { useLayer, useReturnFocus } from '@/ui/Dialog';
import { Button, Field, IconButton, kit, LinkButton, Notice } from '@/ui/kit';
import { useAddEventMutation, useCheckEventQuery, useSaveEventMutation, useUnderstandQuery, type EventDetail, type EventFields, type Occurrence, type Scope } from './api'; // prettier-ignore
import s from './calendar.module.scss';
import { fromKey, repeatKey, repeatLabel, repeatOptions } from './repeat';
import { ScopeDialog } from './ScopeDialog';

const schema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, 'Give the event a title')
      .max(200, 'Titles are limited to 200 characters'),
    start: z.string().min(16, 'Pick a start'),
    end: z.string().min(16, 'Pick an end'),
    tz: z.string(),
    end_tz: z.string(),
    all_day: z.boolean(),
    repeat: z.string(),
    until: z.string(),
    project: z.string().trim().max(60),
    location: z.string().trim().max(200),
  })
  .superRefine((f, ctx) => {
    if (f.start && f.end && toInstant(f.end, f.end_tz) < toInstant(f.start, f.tz))
      ctx.addIssue({ code: 'custom', path: ['end'], message: 'The event ends before it starts' });
    if (f.until && f.until < f.start.slice(0, 10))
      ctx.addIssue({ code: 'custom', path: ['until'], message: 'This is before the first event' });
  });
type Form = z.infer<typeof schema>;

const toForm = (e: EventFields): Form => ({
  title: e.title, start: e.start_local, end: e.end_local, tz: e.tz, end_tz: e.end_tz, all_day: e.all_day,
  repeat: repeatKey(e.repeat), until: e.repeat?.until ?? '', project: e.project, location: e.location,
}); // prettier-ignore
const fields = [
  'title',
  'start_local',
  'end_local',
  'tz',
  'end_tz',
  'all_day',
  'repeat',
  'project',
  'location',
] as const;
const names = { title: 'Title', start_local: 'Start', end_local: 'End', tz: 'Time zone', end_tz: 'End zone', all_day: 'All day', repeat: 'Repeat', project: 'Project', location: 'Place' }; // prettier-ignore

/** `event` with `occurrence` edits; only `draft` creates. */
export function EventEditor({
  event,
  occurrence,
  draft,
  onClose,
}: {
  event?: EventDetail;
  occurrence?: Occurrence;
  draft: EventFields;
  onClose: () => void;
}) {
  const zone = useZone();
  const toast = useToast();
  // Editing one of a series starts from that day's own times.
  const start = useMemo<EventFields>(
    () =>
      occurrence
        ? {
            ...draft,
            title: occurrence.title,
            start_local: occurrence.start_local,
            end_local: occurrence.end_local,
          }
        : draft,
    [draft, occurrence],
  );
  const form = useForm<Form>({ resolver: zodResolver(schema), defaultValues: toForm(start) });
  const f = useWatch({ control: form.control }) as Form;
  const { errors } = form.formState;
  const [version, setVersion] = useState(event?.version ?? 0);
  const [asking, setAsking] = useState<EventFields | null>(null);
  const [lost, setLost] = useState<{ mine: EventFields; theirs: EventDetail; scope: Scope } | null>(null);
  const [phrase, setPhrase] = useState('');
  const [agreed, setAgreed] = useState('');
  const [twoZones, setTwoZones] = useState(start.tz !== start.end_tz);
  const [add, adding] = useAddEventMutation();
  const [save, saving] = useSaveEventMutation();
  const tries = useAppSelector((x) => x.session.tries['event']);
  const busy = adding.isLoading || saving.isLoading;
  const failure = adding.error ?? saving.error;
  const problem = failure ? asProblem(failure) : null;
  useLayer(onClose);
  useReturnFocus();

  const text = useDebounced(phrase.trim(), 300);
  const understood = useUnderstandQuery({ text, tz: f.tz }, { skip: !text || text === agreed });
  const found = text && text !== agreed ? understood.currentData : undefined;
  useEffect(() => {
    if (!found) return;
    form.setValue('start', found.start, { shouldValidate: true });
    form.setValue('end', found.end, { shouldValidate: true });
    form.setValue('repeat', repeatKey(found.repeat));
    form.setValue('until', found.repeat?.until ?? '');
  }, [found, form]);

  const values = (x: Form): EventFields => ({
    title: x.title.trim(), start_local: x.start.slice(0, 16), end_local: x.end.slice(0, 16), tz: x.tz, end_tz: twoZones ? x.end_tz : x.tz,
    all_day: x.all_day, repeat: fromKey(x.repeat, x.until), project: x.project.trim(), location: x.location.trim(), people: draft.people,
  }); // prettier-ignore
  const ready =
    f.start.length >= 16 &&
    f.end.length >= 16 &&
    toInstant(f.end, twoZones ? f.end_tz : f.tz) >= toInstant(f.start, f.tz);
  const draftNow = JSON.stringify({ ...values(f), title: 'x' });
  const checked = useDebounced(draftNow, 300);
  const check = useCheckEventQuery(
    { ignore: event?.id ?? '', body: JSON.parse(checked) as EventFields },
    { skip: !ready || checked !== draftNow },
  );

  async function send(v: EventFields, scope: Scope = 'all', on = version) {
    const r = event
      ? await save({
          id: event.id,
          body: { ...v, version: on, scope, day: occurrence?.day ?? start.start_local.slice(0, 10) },
        })
      : await add(v);
    if (r.data) {
      toast('ok', 'Event saved');
      onClose();
      return;
    }
    const p = asProblem(r.error);
    setAsking(null);
    if (p.kind === 'conflict') setLost({ mine: v, theirs: p.current as EventDetail, scope });
    const place = { start_local: 'start', end_local: 'end' } as Record<string, keyof Form>;
    for (const [k, message] of Object.entries(p.fields ?? {}))
      form.setError(place[k] ?? (k as keyof Form), { message });
  }
  const submit = form.handleSubmit((x) => (event?.repeat ? setAsking(values(x)) : void send(values(x))));
  // One day of a series is compared in that day's times, whatever the series' first day is.
  const seen = lost && {
    ...lost.theirs,
    ...(event?.repeat && {
      start_local: start.start_local,
      end_local: start.end_local,
      title: occurrence?.title ?? lost.theirs.title,
    }),
  };
  const both = lost && seen && mergeFields<EventFields>(start, lost.mine, seen, fields);
  const words = (e: EventFields) =>
    fields.map(
      (k) =>
        `${names[k]}: ${k === 'repeat' ? repeatLabel(repeatKey(e.repeat), e.start_local.slice(0, 10)) : typeof e[k] === 'boolean' ? (e[k] ? 'yes' : 'no') : String(e[k]).replace('T', ' ') || 'none'}`,
    );
  const day = f.start.slice(0, 10) || start.start_local.slice(0, 10);
  const other = f.tz !== zone ? zone : 'Europe/Zurich';
  const c = check.currentData;
  // Hundreds of options: built once, so typing stays quick.
  const zoneOptions = useMemo(
    () =>
      zones().map((z) => (
        <option key={z} value={z}>
          {z}
        </option>
      )),
    [],
  );

  return (
    <aside className={kit.drawer} aria-label={event ? 'Edit event' : 'New event'}>
      <div className={kit.cardHead}>
        <h2>{event ? 'Edit event' : 'New event'}</h2>
        <IconButton label="Close" icon="x" onClick={onClose} />
      </div>
      <form className={s.form} noValidate onSubmit={(e) => void submit(e)}>
        <Field label="Title" required error={errors.title?.message}>
          {(p) => <input {...p} {...form.register('title')} autoFocus />}
        </Field>
        <Field
          label="When (type it in words)"
          icon="sparkles"
          error={
            understood.error && text === phrase.trim() && text !== agreed
              ? (asProblem(understood.error).fields?.['text'] ?? asProblem(understood.error).message)
              : undefined
          }
        >
          {(p) => (
            <input
              {...p}
              value={phrase}
              maxLength={200}
              placeholder="every wednesday 3pm"
              onChange={(e) => setPhrase(e.target.value)}
            />
          )}
        </Field>
        {found && (
          <Notice tone="ok" action={<LinkButton onClick={() => setAgreed(text)}>Looks right ✓</LinkButton>}>
            <span role="status">
              <strong>Understood as:</strong> {found.words}
            </span>
          </Notice>
        )}
        <div className={s.pair}>
          <Field label="Start" error={errors.start?.message}>
            {(p) => (
              <input
                {...p}
                type="datetime-local"
                {...form.register('start', {
                  // Moving the start keeps the length.
                  onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
                    const next = e.target.value;
                    const length = Date.parse(`${f.end}Z`) - Date.parse(`${f.start}Z`);
                    if (next.length >= 16 && length >= 0)
                      form.setValue(
                        'end',
                        new Date(Date.parse(`${next}Z`) + length).toISOString().slice(0, 16),
                      );
                  },
                })}
              />
            )}
          </Field>
          <Field label="End" error={errors.end?.message}>
            {(p) => <input {...p} type="datetime-local" {...form.register('end')} />}
          </Field>
        </div>
        <label className={s.check}>
          <input type="checkbox" className={kit.check} {...form.register('all_day')} /> All day
        </label>
        <Field
          label="Time zone"
          help={
            ready && !f.all_day
              ? `Also shown as ${timeOf(toInstant(f.start, f.tz), other)} in ${other} (${zoneName(other, toInstant(f.start, f.tz))})`
              : undefined
          }
        >
          {(p) => (
            <select {...p} {...form.register('tz')}>
              {zoneOptions}
            </select>
          )}
        </Field>
        <label className={s.check}>
          <input
            type="checkbox"
            className={kit.check}
            checked={twoZones}
            onChange={(e) => setTwoZones(e.target.checked)}
          />{' '}
          Ends in another time zone
        </label>
        {twoZones && (
          <Field label="End time zone">
            {(p) => (
              <select {...p} {...form.register('end_tz')}>
                {zoneOptions}
              </select>
            )}
          </Field>
        )}
        <div className={s.pair}>
          <Field label="Repeat">
            {(p) => (
              <select {...p} {...form.register('repeat')}>
                {repeatOptions(f.repeat, day).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field
            label="Ends"
            error={errors.until?.message}
            help={f.repeat && !f.until ? 'Empty means never' : undefined}
          >
            {(p) => <input {...p} type="date" disabled={!f.repeat} {...form.register('until')} />}
          </Field>
        </div>
        <div className={s.pair}>
          <Field label="Project">{(p) => <input {...p} {...form.register('project')} />}</Field>
          <Field label="Place">{(p) => <input {...p} {...form.register('location')} />}</Field>
        </div>
        {c && c.clash_count > 0 && (
          <Notice tone="bad" icon="triangle-alert">
            <strong>Clashes with {c.clashes[0]!.title}</strong> on {whenWords(c.clashes[0]!.start, zone)}
            {c.clash_count > 1 && ` and ${c.clash_count - 1} more`}. You can still save.
          </Notice>
        )}
        {c?.skipped_hour && (
          <Notice tone="warn" icon="clock">
            {c.skipped_hour}
          </Notice>
        )}
        {c?.clock_change && (
          <Notice tone="ai" icon="clock">
            {c.clock_change.text}
          </Notice>
        )}
        {problem && problem.kind !== 'conflict' && !problem.fields && (
          <Notice tone="bad" icon="circle-x">
            <strong>Not saved.</strong> {problem.message} Your text is kept here.
          </Notice>
        )}
        <div className={kit.dialogFoot}>
          <span role="status" className={s.hint}>
            {tries ? `Retrying ${tries} of 3` : ''}
          </span>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy && 'Saving'}>
            Save event
          </Button>
        </div>
      </form>
      {asking && occurrence && (
        <ScopeDialog
          day={occurrence.day}
          busy={busy}
          change={
            asking.start_local.slice(11) !== start.start_local.slice(11)
              ? `You changed the time to ${asking.start_local.slice(11)}.`
              : `You changed “${occurrence.title}”.`
          }
          onApply={(scope) => void send(asking, scope)}
          onClose={() => setAsking(null)}
        />
      )}
      {lost && both && seen && (
        <ConflictDialog
          what="event"
          busy={busy}
          mine={{ version, text: words(lost.mine).join('\n') }}
          theirs={{
            version: lost.theirs.version,
            text: words(seen).join('\n'),
            at: timeOf(lost.theirs.updated_at, zone),
          }}
          combined={{
            checks: both.checks,
            lines: words(both.merged).map((line, i) => ({ text: line, from: both.from[fields[i]!] })),
          }}
          onMine={() => void send(lost.mine, lost.scope, lost.theirs.version)}
          onCombine={() => void send(both.merged, lost.scope, lost.theirs.version)}
          onTheirs={() => {
            form.reset(toForm(seen));
            setVersion(lost.theirs.version);
            setLost(null);
          }}
          onClose={() => setLost(null)}
        />
      )}
    </aside>
  );
}
