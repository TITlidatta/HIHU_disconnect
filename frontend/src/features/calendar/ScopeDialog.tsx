import { useState } from 'react';
import { dayText } from '@/lib/datetime';
import { Dialog } from '@/ui/Dialog';
import { Button } from '@/ui/kit';
import type { Scope } from './api';
import s from './calendar.module.scss';

/** Asked every time a repeating event is changed or deleted. */
export function ScopeDialog({
  day,
  change,
  remove,
  busy,
  onApply,
  onClose,
}: {
  day: string;
  change: string;
  remove?: boolean;
  busy: boolean;
  onApply: (scope: Scope) => void;
  onClose: () => void;
}) {
  const [scope, setScope] = useState<Scope>('this');
  const d = dayText(day);
  const choices: [Scope, string, string][] = remove
    ? [
        ['this', 'Only this event', `${d} is skipped`],
        ['following', 'This and following events', `The series ends before ${d}`],
        ['all', 'All events', 'The whole series goes to Trash'],
      ]
    : [
        ['this', 'Only this event', `${d} becomes an exception`],
        ['following', 'This and following events', `Starts a new series from ${d}`],
        ['all', 'All events', 'Changes the whole series, exceptions are kept'],
      ];
  return (
    <Dialog
      title={remove ? 'Delete repeating event' : 'Edit repeating event'}
      sub={`${change} Which events should ${remove ? 'be deleted' : 'change'}?`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={remove ? 'danger' : 'primary'}
            loading={busy && 'Applying'}
            onClick={() => onApply(scope)}
          >
            {remove ? 'Delete' : 'Apply'}
          </Button>
        </>
      }
    >
      <fieldset className={s.choices}>
        <legend className="sr-only">Which events</legend>
        {choices.map(([value, title, text]) => (
          <label key={value} className={s.choice}>
            <input type="radio" name="scope" checked={scope === value} onChange={() => setScope(value)} />
            <span>
              <strong>{title}</strong>
              <small>{text}</small>
            </span>
          </label>
        ))}
      </fieldset>
    </Dialog>
  );
}
