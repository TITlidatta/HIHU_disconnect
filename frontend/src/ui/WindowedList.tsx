/* A hand-written windowed list. It asks for data one page at a time and draws only what is in view,
   so 10,000 rows cost the same as 30. */
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type CSSProperties } from 'react';
import { moveTo, pagesFor, visibleRange } from '@/lib/window';

export type RowProps = {
  role: 'row';
  'aria-rowindex': number;
  'data-row': number;
  tabIndex: number;
  style: CSSProperties;
  onFocus: () => void;
};
export type PageProps = {
  page: number;
  from: number;
  to: number;
  rowProps: (indexInPage: number) => RowProps;
};
type Props = {
  label: string;
  total: number;
  rowHeight: number;
  pageSize: number;
  /** Loads one page and draws the rows from..to, spreading rowProps(i) on each. */
  Page: ComponentType<PageProps>;
  className?: string | undefined;
  height?: string;
};

export function WindowedList({ label, total, rowHeight, pageSize, Page, className, height = '60vh' }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  const [active, setActive] = useState(0);
  const wantFocus = useRef(false);

  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setView((v) => ({ ...v, height: el.clientHeight || 600 }));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    if (!wantFocus.current) return;
    const row = box.current?.querySelector<HTMLElement>(`[data-row="${active}"]`);
    if (row) {
      wantFocus.current = false;
      row.focus({ preventScroll: true });
    }
  });

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!(e.target as HTMLElement).dataset['row']) return;
    const to = moveTo(e.key, active, total, Math.max(1, Math.floor(view.height / rowHeight) - 1));
    if (to === null) return;
    e.preventDefault();
    const el = box.current!;
    const top = to * rowHeight;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + rowHeight > el.scrollTop + el.clientHeight)
      el.scrollTop = top + rowHeight - el.clientHeight;
    wantFocus.current = true;
    setView((v) => ({ ...v, top: el.scrollTop }));
    setActive(to);
  };

  const at = Math.min(active, Math.max(0, total - 1));
  const { first, last } = visibleRange(view.top, view.height, rowHeight, total);
  const tabStop = at >= first && at < last ? at : first;
  return (
    <div
      ref={box}
      role="grid"
      aria-label={label}
      aria-rowcount={total}
      className={className}
      style={{ overflowY: 'auto', height: `min(${height}, ${total * rowHeight}px)`, position: 'relative' }}
      onScroll={(e) => {
        const top = e.currentTarget.scrollTop;
        setView((v) => (Math.abs(v.top - top) < rowHeight ? v : { ...v, top }));
      }}
      onKeyDown={onKeyDown}
    >
      <div role="rowgroup" style={{ height: total * rowHeight, position: 'relative' }}>
        {pagesFor(first, last, pageSize).map(({ page, from, to }) => (
          <Page
            key={page}
            page={page}
            from={from}
            to={to}
            rowProps={(i) => {
              const index = (page - 1) * pageSize + i;
              return {
                role: 'row',
                'aria-rowindex': index + 1,
                'data-row': index,
                tabIndex: index === tabStop ? 0 : -1,
                style: { position: 'absolute', top: index * rowHeight, left: 0, right: 0, height: rowHeight },
                onFocus: () => setActive(index),
              };
            }}
          />
        ))}
      </div>
    </div>
  );
}
