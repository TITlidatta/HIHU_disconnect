import { cx } from '@/lib/cx';
import { icons, type IconName } from './icons';
import s from './ui.module.scss';

export type { IconName };

export function Icon({ name, size = 17, spin }: { name: IconName; size?: number; spin?: boolean }) {
  return (
    <svg
      className={cx(s.icon, spin && s.spin)}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {icons[name]}
    </svg>
  );
}
