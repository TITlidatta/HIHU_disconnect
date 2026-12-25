/* Three-way merge by line: what I changed plus what they changed since the version we both started from. */
import { diffArrays } from 'diff';

type Hunk = { from: number; to: number; lines: string[] };
export type MergedLine = { text: string; from: 'both' | 'mine' | 'theirs' | 'check' };

function hunks(base: string[], next: string[]): Hunk[] {
  const out: Hunk[] = [];
  let at = 0;
  let open: Hunk | null = null;
  for (const part of diffArrays(base, next)) {
    if (!part.added && !part.removed) {
      at += part.value.length;
      open = null;
      continue;
    }
    if (!open) out.push((open = { from: at, to: at, lines: [] }));
    if (part.removed) {
      at += part.value.length;
      open.to = at;
    } else open.lines.push(...part.value);
  }
  return out;
}
const apply = (base: string[], from: number, to: number, list: Hunk[]) => {
  const out: string[] = [];
  let at = from;
  for (const h of list) {
    out.push(...base.slice(at, h.from), ...h.lines);
    at = h.to;
  }
  return [...out, ...base.slice(at, to)];
};

export function merge3(baseText: string, mineText: string, theirsText: string) {
  const base = baseText.split('\n');
  const mine = hunks(base, mineText.split('\n'));
  const theirs = hunks(base, theirsText.split('\n'));
  const lines: MergedLine[] = [];
  let at = 0;
  let checks = 0;
  const push = (texts: string[], from: MergedLine['from']) =>
    lines.push(...texts.map((text) => ({ text, from })));
  while (mine.length || theirs.length) {
    const start = Math.min(mine[0]?.from ?? Infinity, theirs[0]?.from ?? Infinity);
    push(base.slice(at, start), 'both');
    // Grow the region until no change from either side sticks out of it.
    let end = start;
    const m: Hunk[] = [];
    const t: Hunk[] = [];
    for (let grew = true; grew;) {
      grew = false;
      for (const [from, into] of [
        [mine, m],
        [theirs, t],
      ] as const) {
        const h = from[0];
        if (h && (h.from < end || h.from === start)) {
          into.push(from.shift()!);
          end = Math.max(end, h.to);
          grew = true;
        }
      }
    }
    const a = apply(base, start, end, m);
    const b = apply(base, start, end, t);
    if (!t.length) push(a, 'mine');
    else if (!m.length) push(b, 'theirs');
    else if (a.join('\n') === b.join('\n')) push(a, 'both');
    else {
      // Both changed the same place: keep both texts and ask the user to look.
      checks++;
      push(a, 'check');
      push(b, 'check');
    }
    at = end;
  }
  push(base.slice(at), 'both');
  return { lines, checks, text: lines.map((l) => l.text).join('\n') };
}

/** Field by field: my change wins where only I changed it, theirs where only they did. */
export function mergeFields<T extends object>(base: T, mine: T, theirs: T, keys: readonly (keyof T)[]) {
  const merged = { ...theirs };
  const from = {} as Record<keyof T, MergedLine['from']>;
  let checks = 0;
  for (const k of keys) {
    const [b, m, t] = [base[k], mine[k], theirs[k]].map((v) => JSON.stringify(v));
    if (m === t) from[k] = 'both';
    else if (m === b) from[k] = 'theirs';
    else {
      from[k] = t === b ? 'mine' : 'check';
      if (from[k] === 'check') checks++;
      merged[k] = mine[k];
    }
  }
  return { merged, from, checks };
}
