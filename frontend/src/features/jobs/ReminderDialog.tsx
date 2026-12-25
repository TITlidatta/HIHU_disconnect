import { useState } from 'react';
import { asProblem } from '@/api/http';
import { repeatKey, repeatOptions, fromKey } from '@/features/calendar/repeat';
import { addDays, today } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { Dialog } from '@/ui/Dialog';
import { Button, Field, Notice } from '@/ui/kit';
import { useSaveReminderMutation, type Missed, type Reminder } from './api';
import s from './jobs.module.scss';

export const missedWords: Record<Missed, string> = {
  late: 'Run late if missed',
  merge: 'Merge if several missed',
  drop: 'Drop if missed',
};

export function ReminderDialog({ reminder, onClose }: { reminder: Reminder | null; onClose: () => void }) {
  const zone = useZone();
  const [f, setF] = useState({
    title: reminder?.title ?? '',
    start: reminder?.start_local ?? `${addDays(today(zone), 1)}T09:00`,
    repeat: repeatKey(reminder?.repeat ?? null),
    missed: reminder?.missed ?? ('late' as Missed),
  });
  const [save, saving] = useSaveReminderMutation();
  const [tried, setTried] = useState(false);
  const p = saving.error ? asProblem(saving.error) : null;
  const send = async () => {
    setTried(true);
    if (!f.title.trim() || f.start.length < 16) return;
    const r = await save({
      ...(reminder && { id: reminder.id }),
      title: f.title.trim(),
      start_local: f.start,
      tz: reminder?.tz ?? zone,
      repeat: fromKey(f.repeat, reminder?.repeat?.until ?? ''),
      missed: f.missed,
    });
    if (r.data) onClose();
  };
  return (
    <Dialog
      title={reminder ? 'Edit reminder' : 'New reminder'}
      icon="bell-ring"
      tone="info"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving.isLoading && 'Saving'} onClick={() => void send()}>
            Save
          </Button>
        </>
      }
    >
      <div className={s.form}>
        <Field
          label="Remind me to"
          required
          error={tried && !f.title.trim() ? 'Say what to remind you of' : p?.fields?.['title']}
        >
          {(x) => (
            <input
              {...x}
              value={f.title}
              maxLength={200}
              onChange={(e) => setF({ ...f, title: e.target.value })}
            />
          )}
        </Field>
        <Field
          label="When"
          error={tried && f.start.length < 16 ? 'Pick a day and a time' : p?.fields?.['start_local']}
        >
          {(x) => (
            <input
              {...x}
              type="datetime-local"
              value={f.start}
              onChange={(e) => setF({ ...f, start: e.target.value })}
            />
          )}
        </Field>
        <Field label="Repeat">
          {(x) => (
            <select {...x} value={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.value })}>
              {repeatOptions(f.repeat, f.start.slice(0, 10) || today(zone)).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="If the computer was off" help="What happens with a reminder that could not run">
          {(x) => (
            <select
              {...x}
              value={f.missed}
              onChange={(e) => setF({ ...f, missed: e.target.value as Missed })}
            >
              {Object.entries(missedWords).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          )}
        </Field>
        {p && !p.fields && (
          <Notice tone="bad" icon="circle-x">
            {p.message} {p.hint}
          </Notice>
        )}
      </div>
    </Dialog>
  );
}
