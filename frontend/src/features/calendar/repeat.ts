import { weekday } from '@/lib/datetime';
import type { Repeat } from './api';

export const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const capital = (d: string) => d[0]!.toUpperCase() + d.slice(1);
const ordinal = (n: number) =>
  `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th')}`;
const work = DAYS.slice(1, 6);

/** Without the end date, which has its own control. The key order is fixed so equal repeats are equal strings. */
export const repeatKey = (r: Repeat | null) =>
  r ? JSON.stringify([r.freq, r.interval, r.freq === 'weekly' ? (r.days ?? []) : []]) : '';
export function fromKey(key: string, until: string): Repeat | null {
  if (!key) return null;
  const [freq, interval, days] = JSON.parse(key) as [Repeat['freq'], number, string[]];
  return { freq, interval, ...(days.length > 0 && { days }), ...(until && { until }) };
}
export function repeatLabel(key: string, day: string) {
  const r = fromKey(key, '');
  if (!r) return 'Does not repeat';
  const n = r.interval;
  const every = (unit: string) => (n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`);
  if (r.freq === 'daily') return every('day');
  if (r.freq === 'monthly') return `${every('month')} on the ${ordinal(Number(day.slice(8)))}`;
  if (r.freq === 'yearly') return every('year');
  if (n === 1 && String(r.days) === String(work)) return 'Every weekday';
  return `${every('week')} on ${(r.days ?? [DAYS[weekday(day)]!]).map(capital).join(' and ')}`;
}
export function repeatOptions(current: string, day: string) {
  const own = [DAYS[weekday(day)]!];
  const keys = [
    '',
    ...(
      [
        { freq: 'daily', interval: 1 },
        { freq: 'weekly', interval: 1, days: work },
        { freq: 'weekly', interval: 1, days: own },
        { freq: 'weekly', interval: 2, days: own },
        { freq: 'monthly', interval: 1 },
        { freq: 'yearly', interval: 1 },
      ] satisfies Repeat[]
    ).map(repeatKey),
  ];
  if (!keys.includes(current)) keys.push(current);
  return keys.map((value) => ({ value, label: repeatLabel(value, day) }));
}
