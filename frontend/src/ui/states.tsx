/* The states every screen has: loading, empty, no results, error, offline, out of date. */
import { useEffect, useState, type ReactNode } from 'react';
import type { Problem } from '@/api/http';
import { Icon } from './Icon';
import { Illustration, type Art } from './Illustration';
import { Button, LinkButton } from './kit';
import s from './ui.module.scss';

export function StatePanel({
  art,
  title,
  text,
  children,
}: {
  art: Art;
  title: string;
  text?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={s.state}>
      <Illustration name={art} />
      <h2>{title}</h2>
      {text && <p>{text}</p>}
      {children && <div className={s.actions}>{children}</div>}
    </div>
  );
}

/** Appears after 150 ms, so quick answers never flash. */
export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), 150);
    return () => clearTimeout(t);
  }, []);
  return (
    <div role="status" aria-label="Loading" style={{ minHeight: rows * 54 }}>
      {show && (
        <div className={s.skeleton}>
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className={s.skeletonRow}>
              <span />
              <span />
              <span />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ProblemPanel({
  problem,
  what,
  onRetry,
}: {
  problem: Problem;
  what: string;
  onRetry: () => void;
}) {
  const offline = problem.kind === 'offline';
  return (
    <div role="alert">
      <StatePanel
        art={offline ? 'offline' : problem.code === 'not_found' ? 'missing' : 'error'}
        title={offline ? 'Backend not reachable' : `Could not load ${what}`}
        text={offline ? `Lumi will keep trying. ${problem.hint}` : `${problem.message} ${problem.hint}`}
      >
        <Button variant="primary" icon="refresh-cw" onClick={onRetry}>
          {offline ? 'Retry now' : 'Try again'}
        </Button>
      </StatePanel>
    </div>
  );
}

type Query<T> = {
  data?: T | undefined;
  currentData?: T | undefined;
  error?: unknown;
  isFetching?: boolean;
  refetch: () => unknown;
};
/** One switch for loading, error and data. Data that was already shown stays when the backend goes away. */
export function Loaded<T>({
  query,
  what,
  rows,
  children,
}: {
  query: Query<T>;
  what: string;
  rows?: number;
  children: (data: T) => ReactNode;
}) {
  const data = query.currentData ?? (query.error ? undefined : query.data);
  if (data !== undefined) return <>{children(data)}</>;
  if (query.error && !query.isFetching)
    return <ProblemPanel problem={query.error as Problem} what={what} onRetry={query.refetch} />;
  return <SkeletonRows {...(rows !== undefined && { rows })} />;
}

export function StaleStrip({ onRefresh }: { onRefresh: () => void }) {
  return (
    <div className={`${s.notice} ${s.ai}`} role="status" style={{ borderRadius: 0 }}>
      <Icon name="refresh-cw" />
      <div>
        <strong>Out of date.</strong> Changed elsewhere.
      </div>
      <LinkButton onClick={onRefresh}>Refresh</LinkButton>
    </div>
  );
}
