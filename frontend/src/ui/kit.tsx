/* Atoms and small molecules. Feature code composes these and adds only layout. */
import { useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';
import { cx } from '@/lib/cx';
import { Icon, type IconName } from './Icon';
import s from './ui.module.scss';

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'ai' | 'idle' | 'ask';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  icon?: IconName;
  loading?: string | false;
  wide?: boolean;
  ref?: Ref<HTMLButtonElement>;
};
export function Button({
  variant = 'secondary',
  size,
  icon,
  loading,
  wide,
  children,
  className,
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      aria-busy={loading ? true : undefined}
      onClick={loading ? undefined : rest.onClick}
      className={cx(s.btn, s[variant], size && s[size], wide && s.wide, className)}
    >
      {loading ? <Icon name="loader" spin /> : icon && <Icon name={icon} />}
      {loading || children}
    </button>
  );
}

export function IconButton({
  label,
  icon,
  bordered,
  ...rest
}: ButtonProps & { label: string; icon: IconName; bordered?: boolean }) {
  return (
    <button
      type="button"
      title={label}
      {...rest}
      aria-label={label}
      className={cx(s.btn, s.iconBtn, bordered ? s.secondary : s.ghost)}
    >
      <Icon name={icon} />
    </button>
  );
}

type FieldProps = {
  label: string;
  required?: boolean;
  error?: string | undefined;
  help?: ReactNode;
  icon?: IconName;
  hideLabel?: boolean;
  after?: ReactNode;
  children: (props: {
    id: string;
    'aria-invalid': boolean;
    'aria-describedby': string | undefined;
    required?: boolean;
  }) => ReactNode;
};
/** Label, control, help and error, wired together for screen readers. */
export function Field({ label, required, error, help, icon, hideLabel, after, children }: FieldProps) {
  const id = useId();
  const note = error || help ? `${id}-note` : undefined;
  return (
    <div className={s.field}>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : undefined}>
        {label} {required && <span className={s.required}>*</span>}
      </label>
      <div className={cx(s.control, error && s.controlBad)}>
        {icon && <Icon name={icon} />}
        {children({
          id,
          'aria-invalid': Boolean(error),
          'aria-describedby': note,
          ...(required && { required }),
        })}
        {after}
      </div>
      {error ? (
        <span className={s.error} id={note} role="alert">
          <Icon name="circle-alert" size={13} /> {error}
        </span>
      ) : (
        help && (
          <span className={s.help} id={note}>
            {help}
          </span>
        )
      )}
    </div>
  );
}

export function SearchBox({
  label,
  value,
  onChange,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'> & {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className={s.control}>
      <Icon name="search" />
      <input
        type="search"
        aria-label={label}
        placeholder={`${label}...`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        {...rest}
      />
    </div>
  );
}

export type Option = { value: string; label: string };
export function Select({
  label,
  value,
  options,
  onChange,
  prefix,
}: {
  label: string;
  value: string;
  options: Option[];
  onChange: (v: string) => void;
  prefix?: string;
}) {
  return (
    <div className={s.control}>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {prefix ? `${prefix}: ${o.label}` : o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function Badge({
  tone = 'idle',
  square,
  children,
}: {
  tone?: Tone | 'teal' | 'outline';
  square?: boolean;
  children: ReactNode;
}) {
  return <span className={cx(s.badge, s[tone], square && s.square)}>{children}</span>;
}

export function Chip({
  on,
  icon,
  children,
  onClick,
}: {
  on: boolean;
  icon?: IconName;
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button type="button" className={s.chip} aria-pressed={on} onClick={onClick}>
      {icon && <Icon name={icon} size={15} />}
      {children}
    </button>
  );
}

export const Kbd = ({ children }: { children: ReactNode }) => <kbd className={s.kbd}>{children}</kbd>;

export function Avatar({ name }: { name: string }) {
  const tones: Tone[] = ['bad', 'ai', 'warn', 'info', 'ok'];
  const tone = tones[[...name].reduce((n, c) => n + c.charCodeAt(0), 0) % tones.length]!;
  const initials = name
    .split(/\s+/)
    .map((w) => w[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <span
      className={s.avatar}
      aria-hidden="true"
      style={{ background: `var(--${tone}-bg)`, color: `var(--${tone}-text)` }}
    >
      {initials}
    </span>
  );
}

export function Switch({
  on,
  label,
  onChange,
  disabled,
}: {
  on: boolean;
  label: string;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      className={s.switch}
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
    />
  );
}

export function Card({
  title,
  actions,
  children,
  className,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <section className={cx(s.card, className)}>
      {(title || actions) && (
        <div className={s.cardHead}>
          {title && <h2>{title}</h2>}
          {actions && <div className={s.actions}>{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function PageHead({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <header className={s.pageHead}>
      <div>
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {children && <div className={s.actions}>{children}</div>}
    </header>
  );
}

function arrows<T extends string>(
  e: React.KeyboardEvent<HTMLElement>,
  values: T[],
  current: T,
  pick: (v: T) => void,
) {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const next = (values.indexOf(current) + step + values.length) % values.length;
  pick(values[next]!);
  (e.currentTarget.children[next] as HTMLElement | undefined)?.focus();
}

export function Tabs<T extends string>({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: T;
  items: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className={s.tabs}
      onKeyDown={(e) =>
        arrows(
          e,
          items.map((i) => i.value),
          value,
          onChange,
        )
      }
    >
      {items.map((i) => (
        <button
          key={i.value}
          type="button"
          role="tab"
          aria-selected={i.value === value}
          tabIndex={i.value === value ? 0 : -1}
          onClick={() => onChange(i.value)}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: T;
  items: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={s.segmented}
      onKeyDown={(e) =>
        arrows(
          e,
          items.map((i) => i.value),
          value,
          onChange,
        )
      }
    >
      {items.map((i) => (
        <button
          key={i.value}
          type="button"
          role="radio"
          aria-checked={i.value === value}
          tabIndex={i.value === value ? 0 : -1}
          onClick={() => onChange(i.value)}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}

export function Pagination({
  page,
  size,
  total,
  onPage,
  note,
}: {
  page: number;
  size: number;
  total: number;
  onPage: (p: number) => void;
  note?: string;
}) {
  const last = Math.max(1, Math.ceil(total / size));
  const shown = [...new Set([1, page - 1, page, page + 1, last])].filter((p) => p >= 1 && p <= last);
  return (
    <nav className={s.pager} aria-label="Pages">
      <span>
        {total ? (page - 1) * size + 1 : 0}–{Math.min(page * size, total)} of {total.toLocaleString()}
        {note && ` · ${note}`}
      </span>
      <div className={s.actions}>
        <IconButton
          label="Previous page"
          icon="chevron-left"
          bordered
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        />
        {shown.map((p, i) => (
          <span key={p} className={s.actions}>
            {i > 0 && p - shown[i - 1]! > 1 && '…'}
            <button
              type="button"
              className={cx(s.btn, s.iconBtn, s.ghost)}
              aria-label={`Page ${p}`}
              aria-current={p === page ? 'page' : undefined}
              onClick={() => onPage(p)}
            >
              {p}
            </button>
          </span>
        ))}
        <IconButton
          label="Next page"
          icon="chevron-right"
          bordered
          disabled={page >= last}
          onClick={() => onPage(page + 1)}
        />
      </div>
    </nav>
  );
}

export function Progress({ value, label }: { value: number; label: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div
      className={s.progress}
      role="progressbar"
      aria-label={label}
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Notice({
  tone,
  icon,
  boxed,
  action,
  children,
}: {
  tone: Tone;
  icon?: IconName;
  boxed?: boolean;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className={cx(s.notice, s[tone], boxed && s.noticeBox)}
      style={{ display: 'flex' }}
      role={tone === 'bad' ? 'alert' : undefined}
    >
      {icon && <Icon name={icon} />}
      <div>{children}</div>
      {action}
    </div>
  );
}

export const LinkButton = (p: ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button type="button" {...p} className={s.linkBtn} />
);

export function KeyValues({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className={s.kv}>
      {items.map(([k, v]) => (
        <div key={k} style={{ display: 'contents' }}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
export { s as kit };
