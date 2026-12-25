import { describe, expect, it } from 'vitest';
import * as d from '@/lib/datetime';

const IST = 'Asia/Kolkata';
const ZRH = 'Europe/Zurich';

describe('date and time helper', () => {
  it('handles the day the clocks go forward', () => {
    // 29 March 2026, 02:30 does not exist in Zurich: it moves forward to 03:30.
    expect(d.toLocal(d.toInstant('2026-03-29T02:30', ZRH), ZRH)).toBe('2026-03-29T03:30');
    expect(d.dayStart('2026-03-30', ZRH).getTime() - d.dayStart('2026-03-29', ZRH).getTime()).toBe(
      23 * 3_600_000,
    );
  });
  it('handles the day the clocks go back', () => {
    expect(d.toInstant('2026-10-25T02:30', ZRH).toISOString()).toBe('2026-10-25T00:30:00.000Z');
    expect(d.dayStart('2026-10-26', ZRH).getTime() - d.dayStart('2026-10-25', ZRH).getTime()).toBe(
      25 * 3_600_000,
    );
  });
  it('splits an event that ends after midnight in another zone', () => {
    const start = d.toInstant('2026-03-06T23:30', IST);
    const end = d.toInstant('2026-03-07T06:10', ZRH);
    expect(d.splitByDay(start, end, IST)).toEqual([
      { day: '2026-03-06', from: 1410, to: 1440, continues: true, continued: false },
      { day: '2026-03-07', from: 0, to: 640, continues: false, continued: true },
    ]);
  });
  it('does not spill an event that ends exactly at midnight', () => {
    const parts = d.splitByDay(
      d.toInstant('2026-03-06T22:00', IST),
      d.toInstant('2026-03-07T00:00', IST),
      IST,
    );
    expect(parts.map((p) => p.day)).toEqual(['2026-03-06']);
  });
  it('keeps "every Monday 9 am" at 9 am in its own zone across a clock change', () => {
    const days = ['2026-03-23', '2026-03-30'];
    const at = days.map((day) => d.repeatOn('2026-03-02T09:00', ZRH, day));
    expect(at.map((x) => d.timeOf(x, ZRH))).toEqual(['09:00', '09:00']);
    expect(at.map((x) => d.timeOf(x, IST))).toEqual(['13:30', '12:30']);
  });
  it('starts weeks on the chosen day', () => {
    expect(d.startOfWeek('2026-03-04', 'monday')).toBe('2026-03-02');
    expect(d.startOfWeek('2026-03-04', 'sunday')).toBe('2026-03-01');
    expect(d.startOfWeek('2026-03-04', 'saturday')).toBe('2026-02-28');
    const grid = d.monthGrid('2026-03-15', 'monday');
    expect([grid[0], grid.at(-1), grid.length % 7]).toEqual(['2026-02-23', '2026-04-05', 0]);
  });
  it('clamps month steps and names zones', () => {
    expect(d.addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(d.zoneName(IST, '2026-03-03T00:00Z')).toBe('IST');
    expect(d.zoneName(ZRH, '2026-03-03T00:00Z')).toBe('CET');
    expect(d.dayWords('2026-03-04T05:00Z', IST, '2026-03-03T10:00Z')).toBe('Tomorrow');
  });
});
