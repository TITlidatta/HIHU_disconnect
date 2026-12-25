/* Two small hand-drawn charts. One series, one colour, a tooltip, keyboard reading, and the same numbers as a table. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import s from './chart.module.scss';
import { LinkButton } from './kit';

export type Point = { label: string; value: number; /** Longer name for tooltip and table. */ name?: string };
type Props = {
  title: string;
  summary: string;
  points: Point[];
  format: (n: number) => string;
  unit?: string;
  children?: ReactNode;
};

const H = 220;
const PAD = { left: 52, right: 16, top: 14, bottom: 28 };

/** The drawing is as wide as its card, so text keeps its size. */
export function useWidth() {
  const ref = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === 'undefined') return;
    const o = new ResizeObserver(([e]) => e && setWidth(Math.max(200, Math.round(e.contentRect.width))));
    o.observe(ref.current);
    return () => o.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Round steps for the axis: 1, 2 or 5 times a power of ten. */
export function ticks(max: number, count = 4) {
  if (max <= 0) return [0, 1];
  const raw = max / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((n) => n * power).find((n) => n >= raw)!;
  return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, i) => i * step);
}

export function LineChart({
  title,
  summary,
  points,
  format,
  band,
  unit,
}: Props & { band?: { low: number; high: number }[] }) {
  const id = useId();
  const [at, setAt] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const [box, W] = useWidth();
  const axis = ticks(Math.max(...points.map((p) => p.value), ...(band?.map((b) => b.high) ?? [0])));
  const top = axis.at(-1)!;
  const x = (i: number) =>
    PAD.left + (points.length < 2 ? 0.5 : i / (points.length - 1)) * (W - PAD.left - PAD.right);
  const y = (v: number) => H - PAD.bottom - (v / top) * (H - PAD.top - PAD.bottom);
  const every = Math.ceil(points.length / Math.max(2, Math.floor(W / 75)));
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join('');
  const chosen = at === null ? null : points[at];
  return (
    <figure className={s.figure} aria-labelledby={id} ref={box}>
      <figcaption id={id}>
        <strong>{title}</strong>
        <LinkButton onClick={() => setTable(!table)}>{table ? 'Show chart' : 'Show table'}</LinkButton>
      </figcaption>
      {table ? (
        <DataTable points={points} format={format} unit={unit} />
      ) : (
        <div className={s.plot}>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={`${title}. ${summary} Use the arrow keys to read each value.`}
            tabIndex={0}
            onPointerMove={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              const px = ((e.clientX - box.left) / box.width) * W;
              const i = Math.round(((px - PAD.left) / (W - PAD.left - PAD.right)) * (points.length - 1));
              setAt(Math.min(points.length - 1, Math.max(0, i)));
            }}
            onPointerLeave={() => setAt(null)}
            onBlur={() => setAt(null)}
            onKeyDown={(e) => {
              const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
              if (!step) return;
              e.preventDefault();
              setAt((i) =>
                Math.min(points.length - 1, Math.max(0, (i ?? (step > 0 ? -1 : points.length)) + step)),
              );
            }}
          >
            {axis.map((t) => (
              <g key={t}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className={s.grid} />
                <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end">
                  {format(t)}
                </text>
              </g>
            ))}
            {points.map(
              (p, i) =>
                (points.length - 1 - i) % every === 0 && (
                  <text
                    key={i}
                    x={x(i)}
                    y={H - 8}
                    textAnchor={i === points.length - 1 && points.length > 1 ? 'end' : 'middle'}
                  >
                    {p.label}
                  </text>
                ),
            )}
            {band && (
              <path
                className={s.band}
                d={`${band.map((b, i) => `${i ? 'L' : 'M'}${x(i)} ${y(b.high)}`).join('')}${band.map((_, i) => `L${x(band.length - 1 - i)} ${y(band[band.length - 1 - i]!.low)}`).join('')}Z`}
              />
            )}
            <path d={line} className={s.line} />
            {points.length <= 14 &&
              points.map((p, i) => <circle key={i} cx={x(i)} cy={y(p.value)} r={4} className={s.dot} />)}
            {at !== null && chosen && (
              <>
                <line x1={x(at)} x2={x(at)} y1={PAD.top} y2={H - PAD.bottom} className={s.cross} />
                <circle cx={x(at)} cy={y(chosen.value)} r={5.5} className={s.dot} />
              </>
            )}
          </svg>
          {at !== null && chosen && (
            <div
              className={s.tip}
              style={{ left: `${(x(at) / W) * 100}%`, top: `${(y(chosen.value) / H) * 100}%` }}
              data-side={at > points.length / 2 ? 'left' : 'right'}
            >
              <strong>{format(chosen.value)}</strong> {chosen.name ?? chosen.label}
              {band && ` (${format(band[at]!.low)} to ${format(band[at]!.high)})`}
            </div>
          )}
          <span className="sr-only" aria-live="polite">
            {chosen && `${chosen.name ?? chosen.label}: ${format(chosen.value)}`}
          </span>
        </div>
      )}
    </figure>
  );
}

export function DataTable({
  points,
  format,
  unit,
}: {
  points: Point[];
  format: (n: number) => string;
  unit?: string | undefined;
}) {
  return (
    <div className={s.table} tabIndex={0}>
      <table>
        <thead>
          <tr>
            <th>{unit ?? 'Day'}</th>
            <th>Value</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p, i) => (
            <tr key={i}>
              <td>{p.name ?? p.label}</td>
              <td>{format(p.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Horizontal bars with the value written next to each: a chart and a table in one. */
export function Bars({
  title,
  points,
  format,
  max,
}: {
  title: string;
  points: Point[];
  format: (n: number) => string;
  max?: number;
}) {
  const top = max ?? Math.max(...points.map((p) => p.value), 1e-9);
  return (
    <figure className={s.figure}>
      <figcaption>
        <strong>{title}</strong>
      </figcaption>
      <table className={s.bars}>
        <tbody>
          {points.map((p) => (
            <tr key={p.label} title={p.name}>
              <th scope="row">{p.label}</th>
              <td aria-hidden="true">
                <div style={{ width: `${Math.max(0.5, (p.value / top) * 100)}%` }} />
              </td>
              <td>{format(p.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
