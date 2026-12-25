import { useEffect, useId, useRef, type ReactNode, useState } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '@/lib/cx';
import { Icon, type IconName } from './Icon';
import type { Tone } from './kit';
import s from './ui.module.scss';

const stack: symbol[] = [];
const focusable =
  'a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]';

/** Esc closes only the top layer (dialog, drawer or menu). */
export function useLayer(onClose: () => void, open = true) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    const me = Symbol('layer');
    stack.push(me);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || stack.at(-1) !== me) return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      stack.splice(stack.indexOf(me), 1);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
}

/** For side panels: closing one puts the keyboard back where it was. */
export function useReturnFocus() {
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(
    () => () => {
      // Only when nothing else has taken the focus in the meantime.
      if (before?.isConnected && document.activeElement === document.body) before.focus();
    },
    [before],
  );
}

type Props = {
  title: string;
  sub?: ReactNode;
  icon?: IconName;
  tone?: Tone;
  aside?: ReactNode;
  wide?: boolean;
  onClose: () => void;
  footer?: ReactNode;
  children?: ReactNode;
};
/** Focus moves in (to [data-autofocus] when present), is trapped, and returns on close. */
export function Dialog({ title, sub, icon, tone = 'warn', aside, wide, onClose, footer, children }: Props) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useLayer(onClose);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const root = box.current!;
    (
      root.querySelector<HTMLElement>('[data-autofocus]') ??
      root.querySelector<HTMLElement>(focusable) ??
      root
    ).focus();
    return () => before?.focus?.();
  }, []);
  const trap = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab') return;
    const items = [...box.current!.querySelectorAll<HTMLElement>(focusable)];
    const [first, last] = [items[0], items.at(-1)];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first?.focus();
    }
  };
  return createPortal(
    <div className={s.scrim}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        aria-describedby={sub ? `${id}-d` : undefined}
        tabIndex={-1}
        className={cx(s.dialog, wide && s.dialogWide)}
        onKeyDown={trap}
      >
        <div className={s.dialogHead}>
          {icon && (
            <span
              className={s.tile}
              style={{ background: `var(--${tone}-bg)`, color: `var(--${tone}-text)` }}
            >
              <Icon name={icon} />
            </span>
          )}
          <div>
            <h2 id={id}>{title}</h2>
            {sub && <p id={`${id}-d`}>{sub}</p>}
          </div>
          {aside}
        </div>
        {children}
        {footer && <div className={s.dialogFoot}>{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
