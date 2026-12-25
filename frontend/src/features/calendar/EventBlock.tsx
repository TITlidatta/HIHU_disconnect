import type { CSSProperties } from 'react';
import { dayText, dayOf, timeOf, toInstant, zoneName } from '@/lib/datetime';
import { Icon } from '@/ui/Icon';
import { projectTone } from '@/ui/ProjectTag';
import type { Occurrence } from './api';
import s from './calendar.module.scss';

export const keyOf = (o: Occurrence) => `${o.event_id}|${o.day}`;

/** "15:00 IST · 10:30 CET", or one time when both zones are the same. */
export function timeWords(o: Occurrence, zone: string) {
  if (o.all_day) return 'All day';
  const crosses = dayOf(o.start, zone) !== dayOf(o.end, zone) || o.end_tz !== o.tz;
  if (crosses) {
    const end = toInstant(o.end_local, o.end_tz);
    return `${timeOf(o.start, zone)} → ${dayText(o.end_local.slice(0, 10)).slice(0, 3)} ${o.end_local.slice(11)} ${zoneName(o.end_tz, end)}`;
  }
  return o.tz === zone
    ? `${timeOf(o.start, zone)}–${timeOf(o.end, zone)}`
    : `${timeOf(o.start, zone)} ${zoneName(zone, o.start)} · ${o.start_local.slice(11)} ${zoneName(o.tz, o.start)}`;
}

export function EventBlock({
  o,
  zone,
  short,
  picked,
  style,
  onOpen,
}: {
  o: Occurrence;
  zone: string;
  short?: boolean;
  picked: boolean;
  style?: CSSProperties;
  onOpen: (o: Occurrence) => void;
}) {
  const time = timeWords(o, zone);
  const clash = o.clashes.length > 0;
  const facts = [
    time,
    o.repeats && 'repeats',
    o.exception && 'moved from the series',
    clash && `clashes with ${o.clashes.join(', ')}`,
  ];
  return (
    <button
      type="button"
      className={s.event}
      data-tone={clash ? 'clash' : projectTone(o.project)}
      style={style}
      aria-pressed={picked}
      aria-label={[o.title, ...facts.filter(Boolean)].join(', ')}
      title={`${o.title} · ${facts.filter(Boolean).join(' · ')}`}
      onClick={(e) => {
        e.stopPropagation();
        onOpen(o);
      }}
      onKeyDown={(e) => e.key === 'Enter' && e.stopPropagation()}
    >
      <span>
        <strong>{o.title}</strong> {o.repeats && <Icon name="repeat" size={11} />}{' '}
        {clash && <Icon name="triangle-alert" size={12} />}
        {short ? null : <small>{time}</small>}
      </span>
    </button>
  );
}
