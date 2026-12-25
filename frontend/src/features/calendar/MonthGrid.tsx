import { cx } from '@/lib/cx';
import { addDays, dayOf, longDay, monthText, shortWeekday, today } from '@/lib/datetime';
import { kit, LinkButton } from '@/ui/kit';
import type { Occurrence } from './api';
import s from './calendar.module.scss';
import { EventBlock, keyOf } from './EventBlock';
import { lastDay } from './layout';

const SHOWN = 3;
type Props = {
  month: string;
  days: string[];
  items: Occurrence[];
  zone: string;
  picked: string;
  cursor: string;
  onCursor: (day: string) => void;
  onOpen: (o: Occurrence) => void;
  onNew: (day: string) => void;
  onDay: (day: string) => void;
};

export function MonthGrid({
  month,
  days,
  items,
  zone,
  picked,
  cursor,
  onCursor,
  onOpen,
  onNew,
  onDay,
}: Props) {
  const now = today(zone);
  const on = (d: string) => items.filter((o) => dayOf(o.start, zone) <= d && lastDay(o, zone) >= d);
  const keys = (e: React.KeyboardEvent, d: string) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (step) {
      e.preventDefault();
      const next = addDays(d, step);
      onCursor(next);
      requestAnimationFrame(() => document.getElementById(`day-${next}`)?.focus());
    } else if (e.key === 'Enter' && e.target === e.currentTarget) {
      const first = on(d)[0];
      if (first) onOpen(first);
      else onNew(d);
    } else if (e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      onNew(d);
    }
  };
  return (
    <div className={s.month} role="grid" aria-label={monthText(month)}>
      <div role="row" className={s.monthHead}>
        {days.slice(0, 7).map((d) => (
          <div key={d} role="columnheader">
            {shortWeekday(d)}
          </div>
        ))}
      </div>
      {Array.from({ length: days.length / 7 }, (_, w) => (
        <div key={w} role="row">
          {days.slice(w * 7, w * 7 + 7).map((d) => {
            const list = on(d);
            return (
              <div
                key={d}
                id={`day-${d}`}
                role="gridcell"
                aria-current={d === now ? 'date' : undefined}
                tabIndex={d === cursor ? 0 : -1}
                className={cx(s.day, d.slice(0, 7) !== month.slice(0, 7) && s.other, d === now && s.today)}
                onFocus={(e) => e.target === e.currentTarget && onCursor(d)}
                onKeyDown={(e) => keys(e, d)}
                onDoubleClick={() => onNew(d)}
              >
                <span aria-hidden="true">{Number(d.slice(8))}</span>
                <b className="sr-only">
                  {`${longDay(d)}, ${list.length} ${list.length === 1 ? 'event' : 'events'}`}
                </b>
                {list.slice(0, SHOWN).map((o) => (
                  <EventBlock
                    key={keyOf(o)}
                    o={o}
                    zone={zone}
                    short
                    picked={picked === keyOf(o)}
                    onOpen={onOpen}
                  />
                ))}
                {list.length > SHOWN && (
                  <div className={kit.actions}>
                    <LinkButton onClick={() => onDay(d)}>+{list.length - SHOWN} more</LinkButton>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
