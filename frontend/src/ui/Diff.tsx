/* The comparison screen part. The diff package finds the changes; how they are shown is ours. */
import { diffLines, diffWordsWithSpace } from 'diff';
import { useMemo, type ReactNode } from 'react';
import { cx } from '@/lib/cx';
import s from './diff.module.scss';

export type Row = { kind: 'same' | 'add' | 'del' | 'edit'; left: string; right: string };

export function diffRows(before: string, after: string): { rows: Row[]; added: number; removed: number } {
  const split = (v: string) => v.replace(/\n$/, '').split('\n');
  const end = (v: string) => (v.endsWith('\n') ? v : `${v}\n`);
  const rows: Row[] = [];
  let added = 0;
  let removed = 0;
  const parts = diffLines(end(before), end(after));
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const lines = split(part.value);
    if (!part.added && !part.removed) {
      rows.push(...lines.map((l) => ({ kind: 'same' as const, left: l, right: l })));
      continue;
    }
    const next = part.removed && parts[i + 1]?.added ? split(parts[++i]!.value) : [];
    const [dels, adds] = part.removed ? [lines, next] : [[], lines];
    added += adds.length;
    removed += dels.length;
    const pairs = Math.min(dels.length, adds.length);
    for (let j = 0; j < Math.max(dels.length, adds.length); j++) {
      const [left, right] = [dels[j], adds[j]];
      if (j < pairs) rows.push({ kind: 'edit', left: left!, right: right! });
      else if (left !== undefined) rows.push({ kind: 'del', left, right: '' });
      else rows.push({ kind: 'add', left: '', right: right! });
    }
  }
  return { rows, added, removed };
}

function words(row: Row, side: 'left' | 'right'): ReactNode {
  if (row.kind !== 'edit') return side === 'left' ? row.left : row.right;
  return diffWordsWithSpace(row.left, row.right)
    .filter((p) => (side === 'left' ? !p.added : !p.removed))
    .map((p, i) =>
      p.removed ? <del key={i}>{p.value}</del> : p.added ? <ins key={i}>{p.value}</ins> : p.value,
    );
}

export function SideBySide({
  before,
  after,
  labels,
}: {
  before: string;
  after: string;
  labels: [string, string];
}) {
  const { rows, added, removed } = useMemo(() => diffRows(before, after), [before, after]);
  return (
    <div>
      <p className={s.count}>
        <strong>+{added}</strong> added <strong>−{removed}</strong> removed
      </p>
      <div
        className={s.scroll}
        tabIndex={0}
        role="region"
        aria-label={`${labels[0]} compared with ${labels[1]}`}
      >
        <table className={s.diff}>
          <thead>
            <tr>
              <th colSpan={2}>{labels[0]}</th>
              <th colSpan={2}>{labels[1]}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const del = r.kind === 'del' || r.kind === 'edit';
              const add = r.kind === 'add' || r.kind === 'edit';
              return (
                <tr key={i}>
                  <td className={cx(s.sign, del && s.del)}>{del ? '−' : ''}</td>
                  <td className={cx(del && s.del, r.kind === 'add' && s.none)}>{words(r, 'left')}</td>
                  <td className={cx(s.sign, add && s.add)}>{add ? '+' : ''}</td>
                  <td className={cx(add && s.add, r.kind === 'del' && s.none)}>{words(r, 'right')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
