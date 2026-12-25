/* Ctrl K: jump to any screen, start an action, find a record, or just ask. */
import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useStatusQuery } from '@/api/system';
import { useChatsQuery } from '@/features/chat/api';
import { useNotesQuery } from '@/features/notes/api';
import { useDryRunMutation } from '@/features/safety/api';
import { useTasksQuery } from '@/features/tasks/api';
import { useWorkflowsQuery } from '@/features/workflows/api';
import { useDebounced } from '@/lib/hooks';
import { useAppDispatch } from '@/store';
import { setTheme, type Theme } from '@/store/session';
import { Dialog } from '@/ui/Dialog';
import { Icon, type IconName } from '@/ui/Icon';
import { Kbd } from '@/ui/kit';
import { allNav } from './nav';
import { help } from './shortcuts';
import s from './palette.module.scss';

type Item = { id: string; group: string; label: string; icon: IconName; more?: string; run: () => void };
const pages: [string, string, IconName, string][] = [
  ['/ask', 'Ask box', 'route', 'one place to ask'],
  ['/tasks/new', 'New task', 'plus', 'add create'],
  ['/jobs/schedule', 'Reminders and schedule', 'bell-ring', ''],
  ['/documents/ask', 'Ask your documents', 'book-open', 'question'],
  ['/documents/quality', 'Contradictions and search quality', 'list-checks', ''],
  ['/assistants/meetings', 'Meeting notes', 'users', 'transcript'],
  ['/assistants/present', 'Presentations and email drafts', 'presentation', 'slides mail'],
  ['/privacy', 'Privacy and export', 'lock', 'erase people hidden'],
  ['/usage/report', 'Cost report and forecast', 'chart-line', 'budget'],
  ['/quality', 'Quality, crash reports and backup', 'badge-check', 'health'],
];

/** Every typed word must begin a word of the text. Hits at the beginning of the name come first. */
export function rank(q: string, label: string, more = '') {
  const typed = q.toLowerCase().split(/\s+/).filter(Boolean);
  const [name, all] = [` ${label.toLowerCase()}`, ` ${label} ${more}`.toLowerCase()];
  if (!typed.every((w) => all.includes(` ${w}`))) return 0;
  return name.startsWith(` ${typed[0] ?? ''}`) ? 3 : typed.every((w) => name.includes(` ${w}`)) ? 2 : 1;
}

export default function Palette({ onClose, onHelp }: { onClose: () => void; onHelp: () => void }) {
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const dry = useStatusQuery().data?.dry_run ?? false;
  const [dryRun] = useDryRunMutation();
  const calm = useDebounced(q.trim(), 200);
  const skip = calm.length < 2;
  const tasks = useTasksQuery(
    { q: calm, status: 'all', project: '', sort: 'due', page: 1, size: 5 },
    { skip },
  ).currentData;
  const notes = useNotesQuery({ q: calm, view: 'all', page: 1, size: 5 }, { skip }).currentData;
  const chats = useChatsQuery(undefined, { skip }).data;
  const workflows = useWorkflowsQuery(undefined, { skip }).data;

  const go = (to: string) => () => void navigate(to);
  const theme = (t: Theme) => () => void dispatch(setTheme(t));
  const fixed: Item[] = [
    ...allNav().map((n) => ({ id: n.to, group: 'Go to', label: n.label, icon: n.icon, run: go(n.to) })),
    ...pages.map(([to, label, icon, more]) => ({ id: to, group: 'Go to', label, icon, more, run: go(to) })),
    { id: 'dry', group: 'Do', label: dry ? 'Switch dry run off' : 'Switch dry run on', icon: 'eye', more: 'simulate safe', run: () => void dryRun(!dry) },
    { id: 'light', group: 'Do', label: 'Light theme', icon: 'sparkles', more: 'colours appearance', run: theme('light') },
    { id: 'dark', group: 'Do', label: 'Dark theme', icon: 'sparkles', more: 'colours appearance night', run: theme('dark') },
    { id: 'contrast', group: 'Do', label: 'High-contrast theme', icon: 'sparkles', more: 'colours appearance', run: theme('contrast') },
    { id: 'keys', group: 'Do', label: 'Keyboard shortcuts', icon: 'keyboard', more: 'help keys', run: onHelp },
  ]; // prettier-ignore
  const found: Item[] = skip
    ? []
    : [
        ...(tasks?.items ?? []).map((t) => ({ id: `t${t.id}`, group: 'Tasks', label: t.title, icon: 'list-checks' as const, run: go(`/tasks/${t.id}`) })),
        ...(notes?.items ?? []).map((n) => ({ id: `n${n.id}`, group: 'Notes', label: n.title, icon: 'sticky-note' as const, run: go(`/notes/${n.id}`) })),
        ...(chats?.items ?? [])
          .filter((c) => rank(calm, c.title))
          .slice(0, 5)
          .map((c) => ({ id: `c${c.id}`, group: 'Chats', label: c.title, icon: 'message-square' as const, run: go(`/chat/${c.id}`) })),
        ...(workflows?.items ?? [])
          .filter((w) => rank(calm, w.name))
          .slice(0, 5)
          .map((w) => ({ id: `w${w.id}`, group: 'Workflows', label: w.name, icon: 'workflow' as const, run: go(`/workflows/${w.id}`) })),
      ]; // prettier-ignore
  const text = q.trim();
  const hits = fixed
    .map((i) => ({
      i,
      r: text ? rank(text, i.label, i.more) : i.id === 'dry' || i.group === 'Go to' ? 1 : 0,
    }))
    .filter((x) => x.r > 0)
    .sort((a, b) => b.r - a.r)
    .map((x) => x.i);
  const ask: Item[] = text
    ? [{ id: 'ask', group: 'Ask', label: `Ask Lumi: “${text}”`, icon: 'send', run: go(`/ask?q=${encodeURIComponent(text)}`) }]
    : []; // prettier-ignore
  // Groups stay together, in this order.
  const order = ['Go to', 'Do', 'Tasks', 'Notes', 'Chats', 'Workflows', 'Ask'];
  const items = [...hits, ...found, ...ask].sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  const now = Math.min(at, items.length - 1);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [now]);
  const pick = (i: Item | undefined) => {
    if (!i) return;
    onClose();
    i.run();
  };
  return (
    <Dialog title="Ask or search" onClose={onClose}>
      <div className={s.field}>
        <Icon name="search" />
        <input
          data-autofocus
          role="combobox"
          aria-label="Ask or search"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={items[now] ? `${id}-${now}` : undefined}
          autoComplete="off"
          placeholder="Type a screen, an action, a task, or a question"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setAt(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
            if (step) {
              e.preventDefault();
              setAt((now + step + items.length) % items.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              pick(items[now]);
            }
          }}
        />
        <Kbd>Esc</Kbd>
      </div>
      <ul className={s.list} role="listbox" id={`${id}-list`} aria-label="Results" ref={list}>
        {items.map((i, n) => (
          <li
            key={i.id}
            id={`${id}-${n}`}
            role="option"
            aria-selected={n === now}
            data-group={items[n - 1]?.group === i.group ? undefined : i.group}
            onPointerMove={() => n !== now && setAt(n)}
            onClick={() => pick(i)}
          >
            <Icon name={i.icon} size={16} /> <span>{i.label}</span>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

export function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <Dialog
      wide
      title="Keyboard shortcuts"
      sub="Everything in Lumi also works with Tab, Enter and the arrow keys."
      icon="keyboard"
      tone="info"
      onClose={onClose}
    >
      <div className={s.help} tabIndex={0} role="region" aria-label="All shortcuts" data-autofocus>
        <div>
          {help.map((g) => (
            <section key={g.title}>
              <h3>{g.title}</h3>
              <dl>
                {g.keys.map(([keys, what]) => (
                  <div key={what}>
                    <dt>
                      {keys.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </dt>
                    <dd>{what}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
