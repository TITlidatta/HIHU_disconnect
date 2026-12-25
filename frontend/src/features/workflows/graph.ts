/* What a workflow is and how it changes. No React in here, so every change can be tested alone. */
import type { Repeat } from '@/features/calendar/api';
import { repeatKey, repeatLabel } from '@/features/calendar/repeat';
import type { IconName } from '@/ui/Icon';
import type { Tone } from '@/ui/kit';

export type StepType =
  'trigger' | 'assistant' | 'action' | 'condition' | 'loop' | 'variable' | 'subflow' | 'approval' | 'end';
export type Port = 'next' | 'yes' | 'no' | 'each';
export type TriggerKind = 'schedule' | 'file' | 'inbox' | 'event' | 'workflow';
export type Trigger = {
  id: string; kind: TriggerKind; on: boolean; start_local: string; tz: string; repeat: Repeat | null; folder: string; pattern: string; title: string;
  when: 'starts' | 'ends'; workflow: string;
}; // prettier-ignore
export type Step = {
  id: string; type: StepType; x: number; y: number; triggers: Trigger[]; assistant: string; prompt: string; save: string; tool: string;
  args: Record<string, string>; var: string; op: string; value: string; items: string; item: string; workflow: string; version: number; text: string;
  minutes: number; otherwise: 'skip' | 'stop';
}; // prettier-ignore
export type Link = { source: string; target: string; port: Port };
export type Graph = { steps: Step[]; links: Link[] };
export type Issue = { step: string; field: string; text: string };
export type Doc = { name: string; graph: Graph };

export const W = 180;
export const H = 84;
export const kinds: Record<StepType, { name: string; icon: IconName; tone: Tone }> = {
  trigger: { name: 'Trigger', icon: 'clock', tone: 'info' },
  assistant: { name: 'Assistant', icon: 'bot', tone: 'ai' },
  action: { name: 'Action', icon: 'play', tone: 'ok' },
  condition: { name: 'Condition', icon: 'git-branch', tone: 'warn' },
  loop: { name: 'Loop', icon: 'repeat', tone: 'info' },
  variable: { name: 'Variable', icon: 'tag', tone: 'idle' },
  subflow: { name: 'Sub-workflow', icon: 'workflow', tone: 'ok' },
  approval: { name: 'Approval', icon: 'shield-check', tone: 'ask' },
  end: { name: 'End', icon: 'circle-check', tone: 'idle' },
};
export const addable: StepType[] = [
  'assistant', 'condition', 'loop', 'variable', 'subflow', 'approval', 'action', 'end',
]; // prettier-ignore
export const triggerKinds: Record<TriggerKind, { name: string; icon: IconName; gives: string[] }> = {
  schedule: { name: 'Schedule', icon: 'clock', gives: [] },
  file: { name: 'File changes', icon: 'folder-open', gives: ['file'] },
  inbox: { name: 'New inbox item', icon: 'inbox', gives: ['mail_from', 'mail_subject', 'mail_text'] },
  event: { name: 'Calendar event', icon: 'calendar', gives: ['event_title', 'event_place', 'event_people'] },
  workflow: { name: 'Another workflow ends', icon: 'workflow', gives: ['result'] },
};
export const ops: Record<string, string> = {
  not_empty: 'is not empty',
  empty: 'is empty',
  contains: 'contains',
  not_contains: 'does not contain',
  equals: 'is',
  greater: 'is more than',
  less: 'is less than',
};
export const portNames: Record<Port, string> = { next: 'Then', yes: 'Yes', no: 'No', each: 'Each' };
export const portsOf = (t: StepType): Port[] =>
  t === 'condition' ? ['yes', 'no'] : t === 'loop' ? ['each', 'next'] : t === 'end' ? [] : ['next'];
/** Where a link leaves the card. */
export const portY = (t: StepType, port: Port) =>
  portsOf(t).length < 2 ? H / 2 : port === portsOf(t)[0] ? H * 0.42 : H * 0.8;

const byId = (g: Graph, id: string) => g.steps.find((s) => s.id === id);
export const after = (g: Graph, id: string, port?: Port) =>
  g.links.filter((l) => l.source === id && (!port || l.port === port)).map((l) => l.target);
export function reach(g: Graph, starts: string[]) {
  const seen = new Set<string>();
  const todo = [...starts];
  for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    todo.push(...after(g, id));
  }
  return seen;
}
/** Steps in layers: a step comes after everything that leads to it. Steps in a circle come last. */
export function layers(g: Graph): string[][] {
  const left = new Map(
    g.steps.map((s) => [s.id, new Set(g.links.filter((l) => l.target === s.id).map((l) => l.source))]),
  );
  const done = new Set<string>();
  const out: string[][] = [];
  while (left.size) {
    let ready = [...left].filter(([, needs]) => [...needs].every((n) => done.has(n))).map(([id]) => id);
    if (!ready.length) ready = [...left.keys()];
    ready.forEach((id) => {
      done.add(id);
      left.delete(id);
    });
    out.push(ready);
  }
  return out;
}
export const numbers = (g: Graph) =>
  new Map(
    layers(g)
      .flat()
      .map((id, i) => [id, i + 1]),
  );

const sets = (s: Step): string[] =>
  s.type === 'variable'
    ? [s.var]
    : s.type === 'loop'
      ? [s.item]
      : s.type === 'trigger'
        ? ['today', 'started_by', ...s.triggers.flatMap((t) => triggerKinds[t.kind].gives)]
        : ['assistant', 'action', 'subflow'].includes(s.type)
          ? [s.save]
          : [];
/** The variables that are there when a step begins. */
export const knownAt = (g: Graph, id: string) => [
  ...new Set(
    g.steps.filter((s) => s.id !== id && reach(g, after(g, s.id)).has(id)).flatMap(sets).filter(Boolean),
  ),
]; // prettier-ignore

type Names = { workflows: Map<string, string>; tools: Map<string, string> };
export function triggerWords(t: Trigger, names?: Names): string {
  if (t.kind === 'schedule') {
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(t.start_local)) return 'No time yet';
    const [day, time] = [t.start_local.slice(0, 10), t.start_local.slice(11, 16)];
    return t.repeat
      ? `${repeatLabel(repeatKey(t.repeat), day).replace('Every week on', 'Every')} ${time}`
      : `Once on ${day} ${time}`;
  }
  if (t.kind === 'file')
    return t.folder
      ? `${t.folder}${t.pattern && t.pattern !== '*' ? ` (${t.pattern})` : ''}`
      : 'No folder yet';
  if (t.kind === 'inbox') return t.title ? `Mail about “${t.title}”` : 'Any new mail';
  if (t.kind === 'event') return `“${t.title || '?'}” ${t.when}`;
  return `“${names?.workflows.get(t.workflow) ?? '?'}” ends`;
}
export function stepWords(s: Step, names: Names): string {
  switch (s.type) {
    case 'trigger':
      return s.triggers.filter((t) => t.on).map((t) => triggerWords(t, names)).join(' or ') || 'Only when you start it'; // prettier-ignore
    case 'assistant':
      return s.prompt || 'Nothing to do yet';
    case 'action':
      return names.tools.get(s.tool) ?? 'No action yet';
    case 'condition':
      return `${s.var || '?'} ${ops[s.op] ?? '?'}${s.op === 'empty' || s.op === 'not_empty' ? '' : ` ${s.value}`}?`;
    case 'loop':
      return `For each ${s.item} in ${s.items || '?'}`;
    case 'variable':
      return `${s.var || '?'} = ${s.value || '?'}`;
    case 'subflow':
      return `${names.workflows.get(s.workflow) ?? 'No workflow yet'} (${s.version ? `v${s.version}` : 'newest'})`;
    case 'approval':
      return `${s.text || 'Ask me'} · ${s.minutes} min, then ${s.otherwise}`;
    case 'end':
      return 'Done';
  }
}

// ---- changes: each takes a graph and gives a new one ----
const free = (taken: string[], letter: string) => {
  let n = taken.length + 1;
  while (taken.includes(`${letter}${n}`)) n++;
  return `${letter}${n}`;
};
export const newTrigger = (g: Graph, kind: TriggerKind, day: string, tz: string): Trigger => ({
  id: free(g.steps.flatMap((s) => s.triggers.map((t) => t.id)), 't'), kind, on: true, start_local: kind === 'schedule' ? `${day}T09:00` : '', tz,
  repeat: null, folder: '', pattern: '*', title: '', when: 'ends', workflow: '',
}); // prettier-ignore

/** Puts a new step behind the chosen one and links it, when that one has a way out that is not used yet. */
export function addStep(g: Graph, type: StepType, behind: string): { graph: Graph; id: string } {
  const id = free(g.steps.map((s) => s.id), 's'); // prettier-ignore
  const from = byId(g, behind);
  const port = from && portsOf(from.type).find((p) => !after(g, from.id, p).length);
  let x = from ? from.x + W + 60 : 40;
  let y = from ? from.y + (port && portsOf(from.type)[1] === port ? H + 40 : 0) : 40;
  while (g.steps.some((s) => Math.abs(s.x - x) < W && Math.abs(s.y - y) < H + 10)) y += H + 40;
  x = Math.max(0, x);
  y = Math.max(0, y);
  const step: Step = {
    id, type, x, y, triggers: [], assistant: '', prompt: '', save: '', tool: '', args: {}, var: '', op: 'not_empty', value: '', items: '', item: 'item',
    workflow: '', version: 0, text: '', minutes: 10, otherwise: 'skip',
  }; // prettier-ignore
  return {
    id,
    graph: {
      steps: [...g.steps, step],
      links: port ? [...g.links, { source: behind, target: id, port }] : g.links,
    },
  };
}
export const editStep = (g: Graph, id: string, part: Partial<Step>): Graph => ({
  ...g,
  steps: g.steps.map((s) => (s.id === id ? { ...s, ...part } : s)),
});
/** Whoever led to the step now leads to what came after it, so the chain stays whole. */
export function removeStep(g: Graph, id: string): Graph {
  if (byId(g, id)?.type === 'trigger') return g;
  const rest = g.links.filter((l) => l.source !== id && l.target !== id);
  const next = [...new Set(after(g, id))];
  if (next.length === 1)
    for (const l of g.links.filter((l) => l.target === id && l.source !== id))
      if (!rest.some((r) => r.source === l.source && r.target === next[0]) && l.source !== next[0])
        rest.push({ ...l, target: next[0]! });
  return { steps: g.steps.filter((s) => s.id !== id), links: rest };
}
export function linkProblem(g: Graph, l: Link): string {
  if (l.source === l.target) return 'A step cannot lead to itself.';
  if (byId(g, l.target)?.type === 'trigger') return 'Nothing can lead to the trigger.';
  if (g.links.some((x) => x.source === l.source && x.target === l.target && x.port === l.port))
    return 'These two are linked already.';
  if (reach(g, [l.target]).has(l.source))
    return 'That would make a circle. Use a Loop step to repeat something.';
  return '';
}
export const addLink = (g: Graph, l: Link): Graph =>
  linkProblem(g, l) ? g : { ...g, links: [...g.links, l] };
export const removeLink = (g: Graph, l: Link): Graph => ({
  ...g,
  links: g.links.filter((x) => !(x.source === l.source && x.target === l.target && x.port === l.port)),
});
export const tidy = (g: Graph): Graph => {
  const at = new Map(
    layers(g).flatMap((layer, col) =>
      layer.map((id, row) => [id, { x: 40 + col * (W + 60), y: 40 + row * (H + 40) }] as const),
    ),
  );
  return { ...g, steps: g.steps.map((s) => ({ ...s, ...at.get(s.id) })) };
};

// ---- undo and redo ----
export type History = { past: Doc[]; now: Doc; next: Doc[]; key: string };
export type Act =
  | { type: 'do'; change: (d: Doc) => Doc; key?: string }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'reset'; doc: Doc; from?: Doc };
const MOST = 100;
/** Changes with the same key right after each other (typing in one field) are one step back. */
export function history(h: History, a: Act): History {
  if (a.type === 'reset') return { past: a.from ? [a.from] : [], now: a.doc, next: [], key: '' };
  if (a.type === 'undo') {
    const last = h.past.at(-1);
    return last ? { past: h.past.slice(0, -1), now: last, next: [h.now, ...h.next], key: '' } : h;
  }
  if (a.type === 'redo') {
    const [first, ...next] = h.next;
    return first ? { past: [...h.past, h.now], now: first, next, key: '' } : h;
  }
  const now = a.change(h.now);
  if (now === h.now) return h;
  if (a.key && a.key === h.key) return { ...h, now, next: [] };
  return { past: [...h.past, h.now].slice(-MOST), now, next: [], key: a.key ?? '' };
}
export const sameDoc = (a: Doc, b: Doc) => a === b || JSON.stringify(a) === JSON.stringify(b);
