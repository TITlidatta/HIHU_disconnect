import { useEffect, useRef } from 'react';
import { addDays, dayText, longDay, timeOf, today } from '@/lib/datetime';
import { useNow } from '@/lib/hooks';
import type { Occurrence } from './api';
import s from './calendar.module.scss';
import { EventBlock, keyOf } from './EventBlock';
import { isBar, placeBars, placeDay } from './layout';

const HOUR = 44;
const hours = Array.from({ length: 24 }, (_, h) => h);
export type Cursor = { day: string; hour: number };

type Props = {
  days: string[];
  items: Occurrence[];
  zone: string;
  picked: string;
  cursor: Cursor;
  onCursor: (c: Cursor) => void;
  onOpen: (o: Occurrence) => void;
  onNew: (day: string, hour: number) => void;
};

/** Day and week. Arrows move by hour and day, Enter opens the event there, N makes a new one. */
export function TimeGrid({ days, items, zone, picked, cursor, onCursor, onOpen, onNew }: Props) {
  const now = useNow(30_000);
  const scroll = useRef<HTMLDivElement>(null);
  const bars = placeBars(
    items.filter((o) => isBar(o, zone)),
    days,
    zone,
  );
  const timed = items.filter((o) => !isBar(o, zone));
  const current = today(zone, now);
  const [h, m] = timeOf(now, zone).split(':').map(Number) as [number, number];
  const left = (i: number) => `${(i * 100) / days.length}%`;

  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 7.5 * HOUR;
  }, []);
  const keys = (e: React.KeyboardEvent) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (step) {
      e.preventDefault();
      const next = {
        day: addDays(cursor.day, step[0]!),
        hour: Math.min(23, Math.max(0, cursor.hour + step[1]!)),
      };
      onCursor(next);
      requestAnimationFrame(() => document.getElementById(`cell-${next.day}-${next.hour}`)?.focus());
    } else if (e.key === 'Enter' || e.key.toLowerCase() === 'n') {
      if (e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      const here = timed.find((o) =>
        placeDay([o], cursor.day, zone).some(
          (p) => p.from < (cursor.hour + 1) * 60 && p.to > cursor.hour * 60,
        ),
      );
      if (e.key === 'Enter' && here) onOpen(here);
      else onNew(cursor.day, cursor.hour);
    }
  };
  return (
    <div
      className={s.week}
      style={{ '--cols': days.length } as React.CSSProperties}
      role="grid"
      aria-label={`Calendar, ${longDay(days[0]!)} to ${longDay(days.at(-1)!)}`}
    >
      <div className={s.heads} role="row">
        <div role="columnheader">
          <span className="sr-only">Time</span>
        </div>
        {days.map((d) => (
          <div
            key={d}
            role="columnheader"
            aria-label={longDay(d)}
            aria-current={d === current ? 'date' : undefined}
          >
            <span>{dayText(d).split(' ').slice(0, 2).join(' ')}</span>
          </div>
        ))}
      </div>
      {bars.length > 0 && (
        <div className={s.bars} role="row" aria-label="All day and overnight">
          {bars.map((b) => (
            <div
              key={keyOf(b.o)}
              role="gridcell"
              style={{ gridColumn: `${b.from + 2} / span ${b.span}`, gridRow: b.row + 1, display: 'grid' }}
            >
              <EventBlock o={b.o} zone={zone} picked={picked === keyOf(b.o)} onOpen={onOpen} />
            </div>
          ))}
        </div>
      )}
      <div className={s.scroll} ref={scroll} role="rowgroup">
        {hours.map((hour) => (
          <div key={hour} className={s.hours} role="row">
            <div role="rowheader">{hour > 0 ? `${hour}:00` : <span className="sr-only">0:00</span>}</div>
            {days.map((d) => (
              <div
                key={d}
                id={`cell-${d}-${hour}`}
                className={s.cell}
                role="gridcell"
                aria-label={`${dayText(d)} ${hour}:00`}
                tabIndex={d === cursor.day && hour === cursor.hour ? 0 : -1}
                onFocus={() => onCursor({ day: d, hour })}
                onKeyDown={keys}
                onDoubleClick={() => onNew(d, hour)}
              />
            ))}
          </div>
        ))}
        <div className={s.overlay} role="row" aria-label="Events">
          <div role="gridcell" style={{ display: 'contents' }}>
            {days.flatMap((d, i) =>
              placeDay(timed, d, zone).map((p) => (
                <EventBlock
                  key={`${d}${keyOf(p.o)}`}
                  o={p.o}
                  zone={zone}
                  picked={picked === keyOf(p.o)}
                  onOpen={onOpen}
                  style={{
                    top: (p.from / 60) * HOUR + 1,
                    height: Math.max(24, ((p.to - p.from) / 60) * HOUR - 2),
                    left: `calc(${left(i)} + ${(p.lane * 100) / p.lanes / days.length}% + 3px)`,
                    width: `calc(${100 / days.length / p.lanes}% - 6px)`,
                  }}
                />
              )),
            )}
          </div>
          {days.includes(current) && (
            <div
              className={s.now}
              aria-hidden="true"
              style={{
                top: (h + m / 60) * HOUR,
                left: left(days.indexOf(current)),
                width: `${100 / days.length}%`,
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
