import { useEffect } from 'react';
import { useStatusQuery } from '@/api/system';
import { useLazyNotificationsQuery, useSeeNotificationsMutation } from '@/features/jobs/api';
import { useToast } from '@/store';

/** Shows reminders and finished background work as toasts, once. */
export function Notifier() {
  const unseen = useStatusQuery().data?.unseen ?? 0;
  const [load] = useLazyNotificationsQuery();
  const [seen] = useSeeNotificationsMutation();
  const toast = useToast();
  useEffect(() => {
    if (!unseen) return;
    let gone = false;
    void (async () => {
      const r = await load();
      if (gone || !r.data) return;
      const fresh = r.data.items.filter((n) => !n.seen);
      for (const n of fresh.slice(0, 3).reverse())
        toast(
          n.tone,
          `${n.title}${n.text ? `. ${n.text}` : ''}`,
          n.link ? { link: n.link, action: 'Open' } : undefined,
        );
      if (fresh.length) await seen();
    })();
    return () => {
      gone = true;
    };
  }, [unseen, load, seen, toast]);
  return null;
}
