/* What was spent, and where it may go. The future is a dashed line inside a range, never a line alone. */
import { useId, useState } from 'react';
import { dayAndMonth, dayText } from '@/lib/datetime';
import { usd } from '@/lib/money';
import { ticks, useWidth } from '@/ui/Chart';
import c from '@/ui/chart.module.scss';
import { LinkButton, Segmented } from '@/ui/kit';
import type { ReportData, Span } from './api';
import s from './usage.module.scss';

const H = 260;
const PAD = { left: 52, right: 16, top: 26, bottom: 28 };
type Row = { day: string; known: number | null; may: Span | null };

export function rowsOf(d: ReportData, adding: boolean): Row[] {
  let sum = 0;
  const known = d.days.map((x) => ({
    day: x.day,
    known: adding ? (sum += x.cost_nano) : x.cost_nano,
    may: null as Span | null,
  }));
  // Today is in both parts: what is spent already, and how the day may end.
  const ahead = (d.forecast ?? []).map((f) => ({ day: f.day, known: null, may: adding ? f.total : f }));
  const last = known.at(-1);
  if (last && ahead[0]?.day === last.day) last.may = ahead.shift()!.may;
  return [...known, ...ahead];
}

export function ForecastChart({ d }: { d: ReportData }) {
  const id = useId();
  const [box, W] = useWidth();
  const [adding, setAdding] = useState(false);
  const [table, setTable] = useState(false);
  const [at, setAt] = useState<number | null>(null);
  const rows = rowsOf(d, adding);
  const budget = adding ? d.budget_nano : d.budget_nano / d.month_days;
  const budgetWords = adding ? `Budget ${usd(budget, 2)}` : `Budget ${usd(budget, 2)} a day`;
  const axis = ticks(Math.max(budget, ...rows.map((r) => Math.max(r.known ?? 0, r.may?.high ?? 0))) * 1.05);
  const top = axis.at(-1)!;
  const x = (i: number) =>
    PAD.left + (rows.length < 2 ? 0.5 : i / (rows.length - 1)) * (W - PAD.left - PAD.right);
  const y = (v: number) => H - PAD.bottom - (v / top) * (H - PAD.top - PAD.bottom);
  const path = (points: [number, number][]) =>
    points.map(([a, b], i) => `${i ? 'L' : 'M'}${x(a).toFixed(1)} ${y(b).toFixed(1)}`).join('');
  const known = rows.flatMap((r, i): [number, number][] => (r.known === null ? [] : [[i, r.known]]));
  const may = rows.flatMap((r, i) => (r.may ? [{ i, ...r.may }] : []));
  const every = Math.ceil(rows.length / Math.max(2, Math.floor(W / 80)));
  const chosen = at === null ? null : rows[at];
  const say = (r: Row) =>
    [
      `${dayText(r.day)}:`,
      r.known !== null && `${usd(r.known, 2)} ${r.may ? 'so far' : 'spent'}`,
      r.may && `${r.known === null ? '' : '· '}likely ${usd(r.may.low, 2)} to ${usd(r.may.high, 2)}`,
    ]
      .filter(Boolean)
      .join(' ');
  const summary = d.month
    ? `${usd(d.so_far_nano, 2)} spent so far. The month will likely end between ${usd(d.month.low, 2)} and ${usd(d.month.high, 2)}. The budget is ${usd(d.budget_nano, 2)}.`
    : `${usd(d.so_far_nano, 2)} spent so far. There is no forecast yet.`;
  return (
    <figure className={c.figure} aria-labelledby={id} ref={box}>
      <figcaption id={id}>
        <strong>{adding ? 'Cost this month, added up (USD)' : 'Daily cost with forecast (USD)'}</strong>
        <span className={s.tools}>
          <Segmented
            label="Show"
            value={adding ? 'sum' : 'day'}
            onChange={(v) => setAdding(v === 'sum')}
            items={[
              { value: 'day', label: 'Per day' },
              { value: 'sum', label: 'Added up' },
            ]}
          />
          <LinkButton onClick={() => setTable(!table)}>{table ? 'Show chart' : 'Show table'}</LinkButton>
        </span>
      </figcaption>
      {table ? (
        <div className={c.table} tabIndex={0} role="region" aria-label="The same numbers">
          <table>
            <thead>
              <tr>
                <th>Day</th>
                <th>Spent</th>
                <th>Likely range</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.day}>
                  <td>{dayText(r.day)}</td>
                  <td>{r.known === null ? '' : usd(r.known, 2)}</td>
                  <td>{r.may && `${usd(r.may.low, 2)} to ${usd(r.may.high, 2)}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className={c.plot}>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={`${summary} Use the arrow keys to read each day.`}
            tabIndex={0}
            onPointerMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const px = ((e.clientX - r.left) / r.width) * W;
              const i = Math.round(((px - PAD.left) / (W - PAD.left - PAD.right)) * (rows.length - 1));
              setAt(Math.min(rows.length - 1, Math.max(0, i)));
            }}
            onPointerLeave={() => setAt(null)}
            onBlur={() => setAt(null)}
            onKeyDown={(e) => {
              const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
              if (!step) return;
              e.preventDefault();
              setAt((i) =>
                Math.min(rows.length - 1, Math.max(0, (i ?? (step > 0 ? -1 : rows.length)) + step)),
              );
            }}
          >
            {axis.map((t) => (
              <g key={t}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className={c.grid} />
                <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end">
                  {usd(t, top < 5e9 ? 2 : 0)}
                </text>
              </g>
            ))}
            {rows.map(
              (r, i) =>
                (rows.length - 1 - i) % every === 0 && (
                  <text key={r.day} x={x(i)} y={H - 8} textAnchor={i === rows.length - 1 ? 'end' : 'middle'}>
                    {dayAndMonth(r.day)}
                  </text>
                ),
            )}
            {may.length > 1 && (
              <>
                <path
                  className={s.may}
                  d={`${path(may.map((m) => [m.i, m.high]))}${path([...may].reverse().map((m) => [m.i, m.low])).replace('M', 'L')}Z`}
                />
                <path className={s.mayLine} d={path(may.map((m) => [m.i, m.mid]))} />
              </>
            )}
            <line x1={PAD.left} x2={W - PAD.right} y1={y(budget)} y2={y(budget)} className={s.budget} />
            <path d={path(known)} className={c.line} />
            {known.length > 0 && (
              <circle cx={x(known.length - 1)} cy={y(known.at(-1)![1])} r={4} className={c.dot} />
            )}
            {at !== null && (
              <line x1={x(at)} x2={x(at)} y1={PAD.top} y2={H - PAD.bottom} className={c.cross} />
            )}
          </svg>
          {at !== null && chosen && (
            <div
              className={c.tip}
              style={{
                left: `${(x(at) / W) * 100}%`,
                top: `${(y(chosen.known ?? chosen.may!.mid) / H) * 100}%`,
              }}
              data-side={at > rows.length / 2 ? 'left' : 'right'}
            >
              {say(chosen)}
            </div>
          )}
          <span className="sr-only" aria-live="polite">
            {chosen && say(chosen)}
          </span>
        </div>
      )}
      <ul className={s.legend}>
        <li data-mark="known">Spent</li>
        {d.enough && <li data-mark="may">Likely range (8 of 10 outcomes) with its middle</li>}
        <li data-mark="budget">{budgetWords}</li>
      </ul>
    </figure>
  );
}
