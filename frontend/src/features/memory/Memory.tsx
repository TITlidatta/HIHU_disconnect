import { useState } from 'react';
import { Link } from 'react-router';
import { asProblem } from '@/api/http';
import { dayAndMonth, dayOf, whenWords } from '@/lib/datetime';
import { useDebounced, useStale, useZone } from '@/lib/hooks';
import { useToast } from '@/store';
import { Dialog } from '@/ui/Dialog';
import { Icon } from '@/ui/Icon';
import { Badge, Button, Card, Field, IconButton, kit, PageHead, SearchBox } from '@/ui/kit';
import { Loaded, StaleStrip, StatePanel } from '@/ui/states';
import {
  useAddMemoryMutation, useChooseMemoryMutation, useCleanMemoryMutation, useDeleteMemoryMutation, useEditMemoryMutation, useMemoryQuery, useRestoreMemoryMutation,
  type MemoryItem,
} from './api'; // prettier-ignore
import s from './memory.module.scss';

const from = { chat: 'chat', you: 'you wrote it', mail: 'mail' };

function about(m: MemoryItem, zone: string) {
  if (m.conflict) return `Conflicts with: “${m.conflict.text}”`;
  if (m.status === 'dropped') return `Not used any more: ${m.reason}`;
  const joined = m.merged.length
    ? ` · merged with ${m.merged.length} ${m.merged.length === 1 ? 'other' : 'others'}`
    : '';
  return `Learned ${dayAndMonth(dayOf(m.created_at, zone))} · ${from[m.source] ?? m.source}${joined}`;
}

function Why({ m }: { m: MemoryItem }) {
  const zone = useZone();
  const users = Object.entries(m.used_by);
  return (
    <Card title="Why does Lumi know this?">
      <strong>“{m.text}”</strong>
      <span className={s.muted}>
        {m.source === 'you'
          ? 'Source: you wrote it on this page'
          : m.source_title
            ? `Source: your message in “${m.source_title}”`
            : `Source: ${from[m.source] ?? m.source}`}
        , {whenWords(m.created_at, zone)}
        {m.link && (
          <>
            {' '}
            · <Link to={m.link}>Open</Link>
          </>
        )}
      </span>
      {m.quote && m.source !== 'you' && <div className={s.quote}>“{m.quote}”</div>}
      {m.merged.length > 0 && (
        <div>
          Joined from:
          <ul>
            {m.merged.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </div>
      )}
      <span className={s.muted}>
        {users.length
          ? `Used in: ${users.map(([who, n]) => `${who} (${n} ${n === 1 ? 'time' : 'times'})`).join(', ')}.`
          : 'Not used in an answer yet.'}{' '}
        You can edit or delete it. Deleting it also stops it being used.
      </span>
    </Card>
  );
}

export default function Memory() {
  const [q, setQ] = useState('');
  const query = useMemoryQuery(useDebounced(q));
  const stale = useStale('memory', query.data?.revision, query.isFetching);
  const [chosen, setChosen] = useState('');
  const [editing, setEditing] = useState<MemoryItem | null>(null);
  const [text, setText] = useState('');
  const [fresh, setFresh] = useState('');
  const [add, adding] = useAddMemoryMutation();
  const [edit, saving] = useEditMemoryMutation();
  const [remove] = useDeleteMemoryMutation();
  const [choose] = useChooseMemoryMutation();
  const [restore] = useRestoreMemoryMutation();
  const [clean, cleaning] = useCleanMemoryMutation();
  const toast = useToast();
  const zone = useZone();
  const wrong = (e: unknown) => toast('bad', asProblem(e).message);

  const tidy = async () => {
    const r = await clean();
    if (r.error) return wrong(r.error);
    const { merged, conflicts, dropped } = r.data;
    toast(
      'ok',
      merged + conflicts + dropped
        ? `${merged} merged, ${conflicts} conflicts, ${dropped} dropped`
        : 'Nothing to clean up',
    );
  };
  const teach = async () => {
    const r = await add(fresh);
    if (r.error) return wrong(r.error);
    setFresh('');
    setChosen(r.data.id);
    toast(
      'ok',
      {
        added: 'Remembered',
        merged: 'Joined with something Lumi already knew',
        conflict: 'This conflicts with something Lumi knew. Choose which one is right.',
      }[r.data.result],
    );
  };
  const save = async () => {
    const r = await edit({ id: editing!.id, text, version: editing!.version });
    if (r.error) return wrong(r.error);
    setEditing(null);
  };
  return (
    <div className={s.col}>
      <PageHead title="Memory" sub="What Lumi remembers about you. You are in control.">
        <SearchBox label="Search memory" value={q} onChange={setQ} />
        <Button icon="sparkles" loading={cleaning.isLoading && 'Cleaning up'} onClick={() => void tidy()}>
          Clean up
        </Button>
      </PageHead>
      {stale && <StaleStrip onRefresh={() => void query.refetch()} />}
      <Loaded query={query} what="the memory" rows={5}>
        {({ items }) => {
          const m =
            items.find((i) => i.id === chosen) ?? items.find((i) => i.status === 'active') ?? items[0];
          return (
            <div className={s.two}>
              <Card>
                {items.length === 0 ? (
                  q ? (
                    <StatePanel
                      art="search"
                      title="Nothing remembered fits"
                      text={`No fact contains “${q}”.`}
                    >
                      <Button onClick={() => setQ('')}>Clear search</Button>
                    </StatePanel>
                  ) : (
                    <StatePanel
                      art="list"
                      title="Nothing remembered yet"
                      text="Tell Lumi something lasting in Chat, or write it here."
                    />
                  )
                ) : (
                  <div className={kit.rows}>
                    {items.map((i) => (
                      <div key={i.id}>
                        <Icon name="brain" />
                        <div className={kit.main}>
                          <button
                            type="button"
                            className={s.pick}
                            aria-pressed={i.id === m?.id}
                            onClick={() => setChosen(i.id)}
                          >
                            <strong>{i.text}</strong>
                          </button>
                          <small>{about(i, zone)}</small>
                        </div>
                        {i.status === 'conflict' ? (
                          <>
                            <Badge tone="warn">needs your choice</Badge>
                            <Button
                              size="sm"
                              aria-label={`Keep this: “${i.text}”`}
                              onClick={() => void choose({ id: i.id, keep: i.id })}
                            >
                              Keep this
                            </Button>
                          </>
                        ) : i.status === 'dropped' ? (
                          <>
                            <Badge>dropped</Badge>
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Use again: “${i.text}”`}
                              onClick={() => void restore(i.id)}
                            >
                              Use again
                            </Button>
                          </>
                        ) : (
                          <Badge tone={i.uses ? 'ok' : 'idle'}>
                            {i.uses ? `used ${i.uses} ${i.uses === 1 ? 'time' : 'times'}` : 'not used yet'}
                          </Badge>
                        )}
                        <IconButton
                          label={`Edit “${i.text}”`}
                          icon="pencil"
                          onClick={() => {
                            setEditing(i);
                            setText(i.text);
                          }}
                        />
                        <IconButton
                          label={`Delete “${i.text}”`}
                          icon="trash-2"
                          onClick={() => void remove(i.id)}
                        />
                      </div>
                    ))}
                  </div>
                )}
                <form
                  className={s.add}
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (fresh.trim().length > 2) void teach();
                  }}
                >
                  <Field label="Something Lumi should know" hideLabel icon="plus">
                    {(p) => (
                      <input
                        {...p}
                        value={fresh}
                        maxLength={300}
                        placeholder="Something Lumi should know about you"
                        onChange={(e) => setFresh(e.target.value)}
                      />
                    )}
                  </Field>
                  <Button
                    type="submit"
                    disabled={fresh.trim().length < 3}
                    loading={adding.isLoading && 'Saving'}
                  >
                    Remember
                  </Button>
                </form>
              </Card>
              {m && <Why m={m} />}
            </div>
          );
        }}
      </Loaded>
      {editing && (
        <Dialog
          title="Edit what Lumi remembers"
          icon="brain"
          tone="ai"
          onClose={() => setEditing(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={text.trim().length < 3}
                loading={saving.isLoading && 'Saving'}
                onClick={() => void save()}
              >
                Save
              </Button>
            </>
          }
        >
          <Field label="Fact">
            {(p) => <input {...p} value={text} maxLength={300} onChange={(e) => setText(e.target.value)} />}
          </Field>
        </Dialog>
      )}
    </div>
  );
}
