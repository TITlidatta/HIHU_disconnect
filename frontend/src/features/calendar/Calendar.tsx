import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { useStatusQuery } from '@/api/system';
import { cx } from '@/lib/cx';
import { addDays, addMonths, dayAndMonth, dayStart, longDay, monthGrid, monthText, today, weekDays, zoneName } from '@/lib/datetime'; // prettier-ignore
import { useStale, useZone } from '@/lib/hooks';
import { Button, Card, IconButton, PageHead, Segmented } from '@/ui/kit';
import { Loaded, StaleStrip } from '@/ui/states';
import { useEventQuery, useEventsQuery, type EventFields, type Occurrence } from './api';
import s from './calendar.module.scss';
import { EventCard } from './EventCard';
import { EventEditor } from './EventEditor';
import { keyOf } from './EventBlock';
import { MonthGrid } from './MonthGrid';
import { TimeGrid } from './TimeGrid';

type View = 'day' | 'week' | 'month';
const legend = [['Alpha', '--focus'], ['Beacon', '--ai-dot'], ['Personal', '--warn-dot'], ['Other', '--info-dot'], ['Clash', '--bad-dot']] as const; // prettier-ignore

function Selected({ o, zone, onClose }: { o: Occurrence; zone: string; onClose: () => void }) {
  const query = useEventQuery(o.event_id);
  const [editing, setEditing] = useState(false);
  return (
    <Loaded query={query} what="this event">
      {(e) =>
        editing ? (
          <EventEditor event={e} occurrence={o} draft={e} onClose={() => setEditing(false)} />
        ) : (
          <EventCard event={e} o={o} zone={zone} onEdit={() => setEditing(true)} onClose={onClose} />
        )
      }
    </Loaded>
  );
}

export default function Calendar() {
  const params = useParams();
  const view: View = params['view'] === 'day' || params['view'] === 'month' ? params['view'] : 'week';
  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const zone = useZone();
  const start = useStatusQuery().data?.week_start ?? 'monday';
  const now = today(zone);
  const asked = search.get('d') ?? '';
  const day = /^\d{4}-\d\d-\d\d$/.test(asked) ? asked : now;
  const picked = search.get('e') ?? '';
  const [hour, setHour] = useState(9);
  const [draft, setDraft] = useState<{ fields: EventFields; n: number } | null>(null);

  const days = view === 'day' ? [day] : view === 'week' ? weekDays(day, start) : monthGrid(day, start);
  const range = {
    start: dayStart(days[0]!, zone).toISOString(),
    end: dayStart(addDays(days.at(-1)!, 1), zone).toISOString(),
  };
  const query = useEventsQuery(range);
  const stale = useStale('events', query.currentData?.revision, query.isFetching);
  const chosen = query.data?.items.find((o) => keyOf(o) === picked);

  const go = (d: string, e = '') => setSearch(e ? { d, e } : { d }, { replace: true });
  const step = (n: number) =>
    go(view === 'month' ? addMonths(day, n) : addDays(day, n * (view === 'week' ? 7 : 1)));
  const open = (o: Occurrence) => {
    setDraft(null);
    go(day, keyOf(o));
  };
  const create = (d: string, h = 9) => {
    const at = (x: number) => (x > 23 ? `${addDays(d, 1)}T00:00` : `${d}T${String(x).padStart(2, '0')}:00`);
    setDraft({
      n: Date.now(),
      fields: {
        title: '',
        start_local: at(h),
        end_local: at(h + 1),
        tz: zone,
        end_tz: zone,
        all_day: false,
        repeat: null,
        project: '',
        location: '',
        people: [],
      },
    });
  };
  const sub =
    view === 'day'
      ? longDay(day)
      : view === 'month'
        ? monthText(day)
        : `Week of ${dayAndMonth(days[0]!)} – ${dayAndMonth(days[6]!)} ${days[6]!.slice(0, 4)}`;
  const side = draft || chosen || view === 'month';
  return (
    <div className={cx(s.layout, side && s.withPanel)}>
      <div className={s.main}>
        <PageHead title="Calendar" sub={<span role="status">{sub}</span>}>
          <span className={s.zone}>
            Shown in {zone} ({zoneName(zone, dayStart(day, zone))})
          </span>
          <Segmented
            label="View"
            value={view}
            onChange={(v) => void navigate(`/calendar/${v}?d=${day}`)}
            items={[
              { value: 'day', label: 'Day' },
              { value: 'week', label: 'Week' },
              { value: 'month', label: 'Month' },
            ]}
          />
          <IconButton label={`Previous ${view}`} icon="chevron-left" bordered onClick={() => step(-1)} />
          <Button onClick={() => go(now)}>Today</Button>
          <IconButton label={`Next ${view}`} icon="chevron-right" bordered onClick={() => step(1)} />
          <Button variant="primary" icon="plus" onClick={() => create(day, hour)}>
            New event
          </Button>
        </PageHead>
        {stale && <StaleStrip onRefresh={() => void query.refetch()} />}
        <Loaded query={query} what="your calendar" rows={8}>
          {({ items }) =>
            view === 'month' ? (
              <MonthGrid
                month={day}
                days={days}
                items={items}
                zone={zone}
                picked={picked}
                cursor={day}
                onCursor={(d) => go(d, picked)}
                onOpen={open}
                onNew={create}
                onDay={(d) => void navigate(`/calendar/day?d=${d}`)}
              />
            ) : (
              <TimeGrid
                days={days}
                items={items}
                zone={zone}
                picked={picked}
                cursor={{ day, hour }}
                onCursor={(c) => {
                  setHour(c.hour);
                  if (c.day !== day) go(c.day, picked);
                }}
                onOpen={open}
                onNew={create}
              />
            )
          }
        </Loaded>
      </div>
      {side && (
        <div className={s.side}>
          {draft ? (
            <EventEditor key={draft.n} draft={draft.fields} onClose={() => setDraft(null)} />
          ) : (
            chosen && <Selected key={picked} o={chosen} zone={zone} onClose={() => go(day)} />
          )}
          {view === 'month' && !draft && (
            <Card title="Legend">
              <div className={s.legend}>
                {legend.map(([name, c]) => (
                  <span key={name} style={{ '--c': `var(${c})` } as React.CSSProperties}>
                    {name}
                  </span>
                ))}
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
