/* Every shortcut in one place, so the help screen can never disagree with what the keys do. */
export const jumps: Record<string, [string, string]> = {
  h: ['/chat', 'Chat'],
  a: ['/ask', 'Ask box'],
  t: ['/tasks', 'Tasks'],
  n: ['/notes', 'Notes'],
  c: ['/calendar', 'Calendar'],
  f: ['/files', 'Files'],
  d: ['/documents', 'Documents'],
  j: ['/jobs', 'Jobs'],
  r: ['/runs', 'Runs'],
  w: ['/workflows', 'Workflows'],
  u: ['/usage', 'Usage & cost'],
  s: ['/settings', 'Settings'],
};
export const help: { title: string; keys: [string[], string][] }[] = [
  {
    title: 'Everywhere',
    keys: [
      [['Ctrl', 'K'], 'Ask, search, or jump to a screen'],
      [['/'], 'Go to the search field of this screen'],
      [['?'], 'Show this list'],
      [['Esc'], 'Close the top window'],
    ],
  },
  { title: 'Go to', keys: Object.entries(jumps).map(([k, [, name]]) => [['G', k.toUpperCase()], name]) },
  {
    title: 'Chat and Ask box',
    keys: [
      [['Enter'], 'Send'],
      [['Shift', 'Enter'], 'New line'],
    ],
  },
  {
    title: 'Lists, charts and calendar',
    keys: [
      [['↑', '↓'], 'Move through rows'],
      [['←', '→'], 'Read a chart, move an event'],
    ],
  },
  {
    title: 'Workflow builder',
    keys: [
      [['Ctrl', 'Z'], 'Undo'],
      [['Ctrl', 'Shift', 'Z'], 'Redo'],
      [['Ctrl', 'S'], 'Save a version'],
      [['←', '↑', '→', '↓'], 'Move the chosen step, with Shift further'],
      [['Delete'], 'Remove the chosen step'],
    ],
  },
];
const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

type Do = { palette: () => void; help: () => void; go: (to: string) => void };
/** Listens until the returned function is called. Single letters never fire while someone types or a window is open. */
export function listen(act: Do) {
  let g = 0;
  const onKey = (e: KeyboardEvent) => {
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === 'k') {
      e.preventDefault();
      act.palette();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || typing(e.target)) return;
    if (document.querySelector('[role="dialog"]')) return;
    if (e.key === '?') {
      e.preventDefault();
      act.help();
    } else if (e.key === '/') {
      e.preventDefault();
      const field = document.querySelector<HTMLInputElement>('main input[type="search"]');
      if (field) field.focus();
      else act.palette();
    } else if (g && Date.now() - g < 1500 && jumps[key]) {
      e.preventDefault();
      g = 0;
      act.go(jumps[key][0]);
    } else g = key === 'g' ? Date.now() : 0;
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}
