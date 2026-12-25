import { useState } from 'react';
import { asProblem } from '@/api/http';
import { dayText, daysBetween, longDay, timeOf, toInstant, zoneCity, zoneName } from '@/lib/datetime';
import { useToast } from '@/store';
import { Icon } from '@/ui/Icon';
import { Badge, Button, Card, IconButton, KeyValues, kit, LinkButton, Notice } from '@/ui/kit';
import { ProjectTag } from '@/ui/ProjectTag';
import {
  useDeleteEventMutation,
  useUndoExceptionMutation,
  type EventDetail,
  type Occurrence,
  type Scope,
} from './api';
import s from './calendar.module.scss';
import { ScopeDialog } from './ScopeDialog';

export function EventCard({
  event,
  o,
  zone,
  onEdit,
  onClose,
}: {
  event: EventDetail;
  o: Occurrence;
  zone: string;
  onEdit: () => void;
  onClose: () => void;
}) {
  const [remove, removing] = useDeleteEventMutation();
  const [undo] = useUndoExceptionMutation();
  const [asking, setAsking] = useState(false);
  const toast = useToast();
  const gone = async (scope: Scope) => {
    const r = await remove({ id: event.id, scope, day: o.day });
    if (r.error) return toast('bad', asProblem(r.error).message);
    if (scope === 'all') toast('ok', 'Moved to Trash', { link: '/notes?view=trash', action: 'Open Trash' });
    else
      toast(
        'ok',
        scope === 'this' ? `${dayText(o.day)} is skipped` : `The series now ends before ${dayText(o.day)}`,
      );
    onClose();
  };
  const back = async (day: string) => {
    const r = await undo({ id: event.id, day });
    if (r.error) toast('bad', asProblem(r.error).message);
    else toast('ok', `${dayText(day)} is back in the series`);
  };
  const own = (local: string, tz: string) => `${local.slice(11)} ${zoneName(tz, toInstant(local, tz))}`;
  return (
    <>
      <Card
        title={o.title}
        actions={
          <>
            <IconButton label="Edit event" icon="pencil" onClick={onEdit} />
            <IconButton
              label="Delete event"
              icon="trash-2"
              onClick={() => (event.repeat ? setAsking(true) : void gone('all'))}
            />
            <IconButton label="Close" icon="x" onClick={onClose} />
          </>
        }
      >
        <div className={s.form}>
          <p className={s.hint}>
            {longDay(o.start_local.slice(0, 10))}
            {event.repeat_words && ` · repeats ${event.repeat_words}`}
          </p>
          <div className={kit.actions}>
            <ProjectTag name={o.project} />
            {o.exception && <Badge tone="info">Moved from {dayText(o.day)}</Badge>}
          </div>
          <KeyValues
            items={[
              ...(o.all_day
                ? ([['When', 'All day']] as [string, string][])
                : ([
                    [
                      `Your time (${zoneName(zone, o.start)})`,
                      `${timeOf(o.start, zone)}–${timeOf(o.end, zone)}`,
                    ],
                    ...(o.tz !== zone || o.end_tz !== o.tz
                      ? [
                          [
                            o.end_tz === o.tz
                              ? `Event time (${zoneCity(o.tz)})`
                              : `${zoneCity(o.tz)} → ${zoneCity(o.end_tz)}`,
                            o.end_tz === o.tz
                              ? own(o.start_local, o.tz)
                              : `${own(o.start_local, o.tz)} → ${own(o.end_local, o.end_tz)}`,
                          ],
                        ]
                      : []),
                  ] as [string, string][])),
              ...(o.location ? ([['Place', o.location]] as [string, string][]) : []),
              ...(o.people.length ? ([['People', o.people.join(', ')]] as [string, string][]) : []),
            ]}
          />
          {o.clashes.length > 0 && (
            <Notice tone="bad" icon="triangle-alert">
              <strong>Clashes with {o.clashes.join(', ')}.</strong>
            </Notice>
          )}
          {event.clock_change && (
            <Notice tone="ai" icon="clock">
              {event.clock_change.text}
            </Notice>
          )}
          <Button icon="pencil" onClick={onEdit}>
            Edit
          </Button>
        </div>
      </Card>
      {event.exceptions.length > 0 && (
        <Card title="Exceptions in this series">
          <div className={kit.rows}>
            {event.exceptions.map((x) => (
              <div key={x.day}>
                <Icon name={x.kind === 'moved' ? 'calendar-clock' : 'circle-x'} />
                <div className={kit.main}>
                  <strong>{dayText(x.day)}</strong>
                  <small>
                    {x.kind === 'skipped'
                      ? `Skipped${x.reason && ` (${x.reason})`}`
                      : `Moved to ${daysBetween(x.day, x.start_local!.slice(0, 10)) ? `${dayText(x.start_local!.slice(0, 10))} ` : ''}${x.start_local!.slice(11)}`}
                  </small>
                </div>
                <LinkButton aria-label={`Undo ${dayText(x.day)}`} onClick={() => void back(x.day)}>
                  Undo
                </LinkButton>
              </div>
            ))}
          </div>
        </Card>
      )}
      {asking && (
        <ScopeDialog
          remove
          day={o.day}
          busy={removing.isLoading}
          change=""
          onApply={(x) => void gone(x)}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}
