import { useState } from 'react';
import { useNavigate } from 'react-router';
import { asProblem } from '@/api/http';
import { ago, timeOf, whenWords } from '@/lib/datetime';
import { useNow, useZone } from '@/lib/hooks';
import { useToast } from '@/store';
import { ConflictDialog } from '@/ui/ConflictDialog';
import { Badge, Button, IconButton, LinkButton, Notice, Segmented } from '@/ui/kit';
import { Markdown } from '@/ui/Markdown';
import { ProjectTag } from '@/ui/ProjectTag';
import { SaveBadge } from '@/ui/SaveBadge';
import { useDeleteNoteMutation, type Note } from './api';
import s from './notes.module.scss';
import { useAutosave } from './useAutosave';

export function NoteEditor({ note }: { note: Note }) {
  const a = useAutosave(note);
  const zone = useZone();
  const now = useNow(10_000);
  const navigate = useNavigate();
  const toast = useToast();
  const [remove] = useDeleteNoteMutation();
  const [mode, setMode] = useState<'write' | 'read'>('write');
  const [tag, setTag] = useState('');
  const text = (d: { title: string; body: string }) => `${d.title}\n${d.body}`;

  const trash = async () => {
    const r = await remove(note.id);
    if (r.error) return toast('bad', asProblem(r.error).message);
    toast('ok', 'Moved to Trash', { link: '/notes?view=trash', action: 'Open Trash' });
    void navigate('/notes');
  };
  const addTag = () => {
    const t = tag.trim();
    if (t && !a.draft.tags.includes(t)) a.edit({ tags: [...a.draft.tags, t] });
    setTag('');
  };

  return (
    <section className={s.editor} aria-label="Note">
      <div className={s.meta}>
        <input
          className={s.title}
          aria-label="Note title"
          value={a.draft.title}
          maxLength={200}
          onChange={(e) => a.edit({ title: e.target.value })}
        />
        <SaveBadge
          saveKey={`note-${note.id}`}
          state={a.state}
          savedText={`Saved ${ago(a.base.updated_at, now)}`}
          onRetry={() => void a.retry()}
        />
        <Button icon="history" size="sm" onClick={() => void navigate(`/notes/${note.id}/history`)}>
          History ({note.versions})
        </Button>
        <IconButton
          label={a.draft.pinned ? 'Unpin' : 'Pin'}
          icon="pin"
          bordered={a.draft.pinned}
          aria-pressed={a.draft.pinned}
          onClick={() => a.edit({ pinned: !a.draft.pinned })}
        />
        <IconButton label="Move to Trash" icon="trash-2" onClick={() => void trash()} />
      </div>
      <div className={s.meta}>
        <ProjectTag name={a.draft.project} />
        {a.draft.tags.map((t) => (
          <Badge key={t} tone="outline">
            {t}
            <LinkButton
              aria-label={`Remove tag ${t}`}
              onClick={() => a.edit({ tags: a.draft.tags.filter((x) => x !== t) })}
            >
              ×
            </LinkButton>
          </Badge>
        ))}
        <input
          className={s.tagInput}
          aria-label="Add a tag"
          placeholder="Add tag"
          value={tag}
          onChange={(e) => setTag(e.target.value)}
          onBlur={addTag}
          onKeyDown={(e) => e.key === 'Enter' && addTag()}
        />
        <Segmented
          label="View"
          value={mode}
          onChange={setMode}
          items={[
            { value: 'write', label: 'Write' },
            { value: 'read', label: 'Read' },
          ]}
        />
        <small>
          Edited {whenWords(a.base.updated_at, zone)} · version {a.base.version}
        </small>
      </div>
      {a.state === 'failed' && !a.theirs && (
        <Notice tone="bad" icon="wifi-off">
          <strong>This change has not reached the backend.</strong> It is kept in this window. Keep writing,
          or try again.
        </Notice>
      )}
      {mode === 'write' ? (
        <textarea
          className={s.body}
          aria-label="Note text"
          value={a.draft.body}
          placeholder="Write here. Use # for headings and - for lists."
          onChange={(e) => a.edit({ body: e.target.value })}
        />
      ) : (
        <div className={s.preview}>
          <Markdown text={a.draft.body} />
        </div>
      )}
      {a.theirs && a.merged && (
        <ConflictDialog
          what="note"
          busy={a.state === 'saving'}
          mine={{ version: a.base.version, text: text(a.draft) }}
          theirs={{ version: a.theirs.version, text: text(a.theirs), at: timeOf(a.theirs.updated_at, zone) }}
          combined={a.merged}
          onMine={() => void a.keepMine()}
          onTheirs={a.takeTheirs}
          onCombine={() => void a.combine()}
          onClose={a.later}
        />
      )}
    </section>
  );
}
