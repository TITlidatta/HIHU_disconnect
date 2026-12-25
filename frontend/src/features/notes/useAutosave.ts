/* The note editor's save logic: autosave, keep the draft when saving fails, and notice conflicts. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { asProblem } from '@/api/http';
import { useLatest } from '@/lib/hooks';
import { merge3 } from '@/lib/merge';
import { useSaveNoteMutation, type Note, type NoteSave } from './api';

export type Draft = Pick<Note, 'title' | 'body' | 'project' | 'tags' | 'pinned'>;
const pick = ({ title, body, project, tags, pinned }: Draft): Draft => ({
  title,
  body,
  project,
  tags,
  pinned,
});
const same = (a: Draft, b: Draft) => JSON.stringify(pick(a)) === JSON.stringify(pick(b));
const slot = (id: string) => `lumi.draft.${id}`;

export function mergeDrafts(base: Draft, mine: Draft, theirs: Draft) {
  const body = merge3(base.body, mine.body, theirs.body);
  const choose = <K extends keyof Draft>(k: K) =>
    JSON.stringify(mine[k]) === JSON.stringify(base[k]) ? theirs[k] : mine[k];
  const titleClash = mine.title !== base.title && theirs.title !== base.title && mine.title !== theirs.title;
  return {
    draft: {
      title: choose('title'),
      body: body.text,
      project: choose('project'),
      tags: choose('tags'),
      pinned: choose('pinned'),
    },
    lines: body.lines,
    checks: body.checks + (titleClash ? 1 : 0),
  };
}

export function useAutosave(note: Note) {
  // A draft that never reached the backend (closed tab, crash) comes back with the version it started from.
  const [start] = useState(() => {
    const kept = sessionStorage.getItem(slot(note.id));
    return kept ? (JSON.parse(kept) as { base: Note; draft: Draft }) : { base: note, draft: pick(note) };
  });
  const [draft, setDraft] = useState(start.draft);
  const [base, setBase] = useState(start.base);
  const [theirs, setTheirs] = useState<Note | null>(null);
  const [state, setState] = useState<'saved' | 'editing' | 'saving' | 'failed'>(
    same(start.draft, start.base) ? 'saved' : 'editing',
  );
  const [send] = useSaveNoteMutation();
  const latest = useLatest({ draft, base });
  const running = useRef(false);

  const save = useCallback(
    async (values: Draft, on: Note, reason?: string) => {
      if (running.current) return;
      running.current = true;
      setState('saving');
      const r = await send({
        id: on.id,
        version: on.version,
        ...values,
        ...(reason && { reason }),
      } satisfies NoteSave);
      running.current = false;
      if (r.data) {
        setBase(r.data);
        setTheirs(null);
        const done = same(latest.current.draft, r.data);
        if (done) sessionStorage.removeItem(slot(on.id));
        setState(done ? 'saved' : 'editing');
        return;
      }
      const p = asProblem(r.error);
      setState('failed');
      if (p.kind === 'conflict') {
        const current = p.current as Note;
        // Someone saved exactly the same text: nothing to decide.
        if (same(current, values)) {
          setBase(current);
          setState('saved');
        } else setTheirs(current);
      }
    },
    [latest, send],
  );

  const edit = (change: Partial<Draft>) => {
    const next = { ...draft, ...change };
    setDraft(next);
    setState('editing');
    sessionStorage.setItem(slot(note.id), JSON.stringify({ base, draft: next }));
  };
  useEffect(() => {
    if (state !== 'editing' || theirs) return;
    const t = setTimeout(() => void save(draft, base), 1000);
    return () => clearTimeout(t);
  }, [state, draft, base, theirs, save]);

  // Changes from elsewhere flow in when nothing is being edited here.
  useEffect(() => {
    if (state === 'saved' && note.version > base.version) {
      setBase(note);
      setDraft(pick(note));
    }
  }, [note, base.version, state]);

  return {
    draft, base, theirs, state, edit,
    retry: () => save(draft, base),
    merged: theirs && mergeDrafts(base, draft, theirs),
    keepMine: () => theirs && save(draft, theirs, 'kept mine after a conflict'),
    combine: () => {
      if (!theirs) return;
      const m = mergeDrafts(base, draft, theirs).draft;
      setDraft(m);
      return save(m, theirs, 'combined two versions');
    },
    takeTheirs: () => {
      if (!theirs) return;
      sessionStorage.removeItem(slot(note.id));
      setDraft(pick(theirs));
      setBase(theirs);
      setTheirs(null);
      setState('saved');
    },
    later: () => setTheirs(null),
  }; // prettier-ignore
}
