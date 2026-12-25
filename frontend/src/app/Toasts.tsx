import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { cx } from '@/lib/cx';
import { useAppDispatch, useAppSelector } from '@/store';
import { toastDone, type Toast } from '@/store/session';
import { Icon } from '@/ui/Icon';
import { kit, LinkButton } from '@/ui/kit';

const icons = { ok: 'circle-check', warn: 'triangle-alert', bad: 'circle-x', info: 'info' } as const;

function Item({ t }: { t: Toast }) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  useEffect(() => {
    const timer = setTimeout(() => dispatch(toastDone(t.id)), 5000);
    return () => clearTimeout(timer);
  }, [dispatch, t.id]);
  return (
    <div className={cx(kit.toast, kit[`toast_${t.tone}`])}>
      <Icon name={icons[t.tone]} />
      <span>{t.text}</span>
      {t.link && (
        <LinkButton
          onClick={() => {
            dispatch(toastDone(t.id));
            void navigate(t.link!);
          }}
        >
          {t.action ?? 'View'}
        </LinkButton>
      )}
    </div>
  );
}

export function Toasts() {
  const toasts = useAppSelector((x) => x.session.toasts);
  return (
    <div className={kit.toasts} role="status" aria-live="polite">
      {toasts.map((t) => (
        <Item key={t.id} t={t} />
      ))}
    </div>
  );
}
