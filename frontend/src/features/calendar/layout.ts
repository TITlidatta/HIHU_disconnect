/* Where events go on the grid. Plain functions, tested without a browser. */
import { addDays, dayOf, splitByDay } from '@/lib/datetime';
import type { Occurrence } from './api';

export type Placed = { o: Occurrence; from: number; to: number; lane: number; lanes: number };
export type Bar = { o: Occurrence; from: number; span: number; row: number };

/** Runs overnight or lasts whole days: drawn as a bar above the hours. */
export const isBar = (o: Occurrence, zone: string) =>
  o.all_day || splitByDay(o.start, o.end, zone).length > 1;

/** Timed events of one day. Events that overlap share the width; a new group starts when the day is free again. */
export function placeDay(items: Occurrence[], day: string, zone: string): Placed[] {
  const parts = items
    .flatMap((o) =>
      splitByDay(o.start, o.end, zone)
        .filter((p) => p.day === day)
        .map((p) => ({ o, from: p.from, to: Math.max(p.to, p.from + 20) })),
    )
    .sort((a, b) => a.from - b.from || b.to - a.to);
  const out: Placed[] = [];
  let group: Placed[] = [];
  let ends: number[] = [];
  const close = () => {
    for (const p of group) p.lanes = ends.length;
    out.push(...group);
    group = [];
    ends = [];
  };
  for (const p of parts) {
    if (ends.length && ends.every((e) => e <= p.from)) close();
    let lane = ends.findIndex((e) => e <= p.from);
    if (lane < 0) lane = ends.length;
    ends[lane] = p.to;
    group.push({ ...p, lane, lanes: 1 });
  }
  close();
  return out;
}

/** The last day an occurrence touches. An all-day event ends at midnight, which belongs to the day before. */
export const lastDay = (o: Occurrence, zone: string) => {
  const end = dayOf(new Date(Math.max(Date.parse(o.start), Date.parse(o.end) - 1)), zone);
  return o.all_day ? addDays(dayOf(o.start, zone), Math.max(0, daysOf(o) - 1)) : end;
};
const daysOf = (o: Occurrence) => Math.round((Date.parse(o.end) - Date.parse(o.start)) / 86_400_000);

export function placeBars(items: Occurrence[], days: string[], zone: string): Bar[] {
  const rows: number[] = [];
  return items
    .map((o) => ({ o, first: dayOf(o.start, zone), last: lastDay(o, zone) }))
    .filter((x) => x.first <= days.at(-1)! && x.last >= days[0]!)
    .sort((a, b) => a.first.localeCompare(b.first))
    .map(({ o, first, last }) => {
      const from = Math.max(0, days.indexOf(first));
      const to = last > days.at(-1)! ? days.length - 1 : days.indexOf(last);
      let row = rows.findIndex((end) => end < from);
      if (row < 0) row = rows.length;
      rows[row] = to;
      return { o, from, span: to - from + 1, row };
    });
}
