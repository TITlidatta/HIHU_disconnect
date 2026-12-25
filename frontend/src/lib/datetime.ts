/* The one module all date work goes through. Built on Intl only.
   - An instant is an ISO string in UTC ("...Z") or a Date.
   - A local time is "YYYY-MM-DDTHH:MM" and means nothing without a zone.
   - A day key is "YYYY-MM-DD". Day arithmetic never touches clock time, so clock changes cannot break it. */

export type WeekStart = 'monday' | 'sunday' | 'saturday';
type Instant = string | number | Date;
const MINUTE = 60_000;
const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');

const cache = new Map<string, Intl.DateTimeFormat>();
function formatter(locale: string, o: Intl.DateTimeFormatOptions) {
  const key = locale + JSON.stringify(o);
  let f = cache.get(key);
  if (!f) cache.set(key, (f = new Intl.DateTimeFormat(locale, o)));
  return f;
}

/** The wall clock in a zone at an instant, as "YYYY-MM-DDTHH:MM". */
export function toLocal(at: Instant, zone: string): string {
  const p = Object.fromEntries(
    formatter('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(at))
      .map((x) => [x.type, x.value]),
  );
  return `${p['year']}-${p['month']}-${p['day']}T${p['hour']}:${p['minute']}`;
}
const asUtc = (local: string) => Date.parse(`${local.slice(0, 16)}:00Z`);

/** Minutes the zone is ahead of UTC at an instant. */
export const offsetAt = (at: Instant, zone: string) => {
  const ms = Math.floor(new Date(at).getTime() / MINUTE) * MINUTE;
  return (asUtc(toLocal(ms, zone)) - ms) / MINUTE;
};

/** Local time to instant. A time skipped by a clock change moves forward; a repeated time is the first one. */
export function toInstant(local: string, zone: string): Date {
  const wall = asUtc(local);
  const before = offsetAt(wall - DAY, zone);
  const after = offsetAt(wall + DAY, zone);
  for (const offset of [before, after]) {
    const at = wall - offset * MINUTE;
    if (offsetAt(at, zone) === offset) return new Date(at);
  }
  return new Date(wall - before * MINUTE);
}

export const dayOf = (at: Instant, zone: string) => toLocal(at, zone).slice(0, 10);
export const timeOf = (at: Instant, zone: string) => toLocal(at, zone).slice(11);
export const today = (zone: string, at: Instant = Date.now()) => dayOf(at, zone);
export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) =>
  (Date.parse(`${b}T00:00Z`) - Date.parse(`${a}T00:00Z`)) / DAY;
/** 0 is Sunday. */
export const weekday = (day: string) => new Date(`${day}T00:00Z`).getUTCDay();
export function addMonths(day: string, n: number) {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.getUTCFullYear()}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(d, last))}`;
}
export function startOfWeek(day: string, start: WeekStart) {
  const first = { sunday: 0, monday: 1, saturday: 6 }[start];
  return addDays(day, -((weekday(day) - first + 7) % 7));
}
export const weekDays = (day: string, start: WeekStart) =>
  Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(day, start), i));
/** Whole weeks that cover the month. */
export function monthGrid(day: string, start: WeekStart) {
  const first = `${day.slice(0, 7)}-01`;
  const from = startOfWeek(first, start);
  const weeks = Math.ceil((daysBetween(from, addMonths(first, 1)) || 1) / 7);
  return Array.from({ length: weeks * 7 }, (_, i) => addDays(from, i));
}
/** The same wall-clock time on another day: how "every Monday 9 am" stays 9 am across a clock change. */
export const repeatOn = (local: string, zone: string, day: string) =>
  toInstant(`${day}T${local.slice(11, 16)}`, zone);
export const dayStart = (day: string, zone: string) => toInstant(`${day}T00:00`, zone);

/** The parts of an event that fall on each day, in minutes from midnight on the wall clock. */
export function splitByDay(start: Instant, end: Instant, zone: string) {
  const a = toLocal(start, zone);
  const b = toLocal(end, zone);
  const minutes = (local: string) => Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
  const out: { day: string; from: number; to: number; continues: boolean; continued: boolean }[] = [];
  for (let day = a.slice(0, 10); day <= b.slice(0, 10); day = addDays(day, 1)) {
    const from = day === a.slice(0, 10) ? minutes(a) : 0;
    const to = day === b.slice(0, 10) ? minutes(b) : 1440;
    if (to > from || (out.length === 0 && a.slice(0, 10) === b.slice(0, 10)))
      out.push({
        day,
        from,
        to: Math.max(to, from),
        continues: day < b.slice(0, 10),
        continued: day > a.slice(0, 10),
      });
  }
  return out;
}

/* ---- words ---- */
export function zoneName(zone: string, at: Instant = Date.now()) {
  for (const locale of ['en-IN', 'en-GB', 'en-US', 'en-AU']) {
    const name = formatter(locale, { timeZone: zone, timeZoneName: 'short' })
      .formatToParts(new Date(at))
      .find((p) => p.type === 'timeZoneName')?.value;
    if (name && !/^(GMT|UTC)[+-]/.test(name)) return name;
  }
  const minutes = offsetAt(at, zone);
  const abs = Math.abs(minutes);
  return `UTC${minutes < 0 ? '−' : '+'}${Math.floor(abs / 60)}${abs % 60 ? `:${pad(abs % 60)}` : ''}`;
}
export const zoneCity = (zone: string) => (zone.split('/').at(-1) ?? zone).replaceAll('_', ' ');
const words = (day: string, o: Intl.DateTimeFormatOptions) =>
  formatter('en-GB', { ...o, timeZone: 'UTC' }).format(new Date(`${day}T00:00Z`));
/** "Wed 4 Mar" */
export const dayText = (day: string) =>
  words(day, { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
export const longDay = (day: string) =>
  words(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const monthText = (day: string) => words(day, { month: 'long', year: 'numeric' });
export const shortWeekday = (day: string) => words(day, { weekday: 'short' });
export const dayAndMonth = (day: string) => words(day, { day: 'numeric', month: 'short' });
/** "Today", "Tomorrow", "Fri 6 Mar", and the year only when it differs. */
export function dayWords(at: Instant, zone: string, now: Instant = Date.now()) {
  const day = dayOf(at, zone);
  const gap = daysBetween(today(zone, now), day);
  if (gap === 0) return 'Today';
  if (gap === 1) return 'Tomorrow';
  if (gap === -1) return 'Yesterday';
  return dayText(day) + (day.slice(0, 4) === today(zone, now).slice(0, 4) ? '' : ` ${day.slice(0, 4)}`);
}
export const whenWords = (at: Instant, zone: string, now?: Instant) =>
  `${dayWords(at, zone, now)} ${timeOf(at, zone)}`;
export function ago(at: Instant, now: number = Date.now()) {
  const s = Math.max(0, Math.round((now - new Date(at).getTime()) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86_400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}
export function greeting(zone: string, at: Instant = Date.now()) {
  const h = Number(timeOf(at, zone).slice(0, 2));
  return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}
export const zones = () => Intl.supportedValuesOf('timeZone');
