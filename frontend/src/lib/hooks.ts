import { useEffect, useRef, useState } from 'react';
import { useStatusQuery } from '@/api/system';

export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
export const useZone = () => useStatusQuery().data?.timezone ?? 'Asia/Kolkata';
/** True when the backend has a newer revision than the list on screen. */
export function useStale(name: string, shown: number | undefined, fetching: boolean) {
  const latest = useStatusQuery().data?.revisions[name];
  return !fetching && shown !== undefined && latest !== undefined && latest > shown;
}
/** Re-render every so often, for "4 s ago" and countdowns. */
export function useNow(every = 1000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}
