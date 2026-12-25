/** Which rows to draw: the visible ones plus a buffer. Everything else is only empty height. */
export function visibleRange(
  scrollTop: number,
  height: number,
  rowHeight: number,
  total: number,
  buffer = 10,
) {
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - buffer);
  const last = Math.min(total, Math.ceil((scrollTop + height) / rowHeight) + buffer);
  return { first: Math.min(first, last), last };
}
/** The pages (1-based) that hold those rows, each with the slice to draw. */
export function pagesFor(first: number, last: number, size: number) {
  const out: { page: number; from: number; to: number }[] = [];
  for (let p = Math.floor(first / size); p * size < last; p++)
    out.push({ page: p + 1, from: Math.max(0, first - p * size), to: Math.min(size, last - p * size) });
  return out;
}
/** Keyboard movement in a long list. */
export function moveTo(key: string, at: number, total: number, perPage: number): number | null {
  const to = {
    ArrowDown: at + 1,
    ArrowUp: at - 1,
    Home: 0,
    End: total - 1,
    PageDown: at + perPage,
    PageUp: at - perPage,
  }[key];
  return to === undefined ? null : Math.max(0, Math.min(total - 1, to));
}
