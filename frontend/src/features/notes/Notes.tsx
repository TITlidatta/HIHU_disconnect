import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { asProblem } from '@/api/http';
import { ago, dayWords } from '@/lib/datetime';
import { useDebounced, useStale, useZone } from '@/lib/hooks';
import { useToast } from '@/store';
import { Icon } from '@/ui/Icon';
import { Button, Card, Chip, IconButton, kit, SearchBox } from '@/ui/kit';
import { Marked } from '@/ui/Marked';
import { Loaded, StaleStrip, StatePanel } from '@/ui/states';
import { WindowedList, type PageProps } from '@/ui/WindowedList';
import {
  useAddNoteMutation,
  useNoteQuery,
  useNotesQuery,
  useRestoreItemMutation,
  useTrashQuery,
  type TrashItem,
} from './api';
import { NoteEditor } from './NoteEditor';
import s from './notes.module.scss';

const SIZE = 50;

function Trash() {
  const query = useTrashQuery();
  const [restore] = useRestoreItemMutation();
  const toast = useToast();
  const back = async (i: TrashItem) => {
    const r = await restore(i);
    if (r.error) toast('bad', asProblem(r.error).message);
    else toast('ok', `“${i.title}” is back`);
  };
  return (
    <Card title="Trash and old items">
      <Loaded query={query} what="Trash">
        {({ items, days }) =>
          items.length === 0 ? (
            <StatePanel
              art="list"
              title="Trash is empty"
              text={`Deleted tasks, notes and events stay here for ${days} days.`}
            />
          ) : (
            <div className={kit.rows}>
              {items.map((i) => (
                <div key={i.id}>
                  <Icon
                    name={({ task: 'list-checks', note: 'sticky-note', event: 'calendar' } as const)[i.kind]}
                  />
                  <div className={kit.main}>
                    <strong>{i.title}</strong>
                    <small>Deleted {ago(i.deleted_at)}</small>
                  </div>
                  <Button variant="ghost" aria-label={`Restore ${i.title}`} onClick={() => void back(i)}>
                    Restore
                  </Button>
                </div>
              ))}
              <p className={s.sub}>Items are removed for good after {days} days.</p>
            </div>
          )
        }
      </Loaded>
    </Card>
  );
}

export default function Notes() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const zone = useZone();
  const [typed, setTyped] = useState(params.get('q') ?? '');
  const q = useDebounced(typed);
  const view = params.get('view') ?? 'all';
  const listView = view === 'pinned' ? 'pinned' : 'all';
  const first = useNotesQuery({ q, view: listView, page: 1, size: SIZE });
  const open = useNoteQuery(id ?? '', { skip: !id });
  const [add, adding] = useAddNoteMutation();
  const stale = useStale('notes', first.data?.revision, first.isFetching);
  const counts = first.data?.counts;

  const create = async () => {
    const r = await add({ title: 'Untitled note' });
    if (r.data) void navigate(`/notes/${r.data.id}`);
    else toast('bad', asProblem(r.error).message);
  };
  // One page of rows. It reads its own data, so scrolling loads only what is needed.
  const [Page] = useState(
    () =>
      function NotesPage({
        page,
        from,
        to,
        rowProps,
        q,
        view,
        current,
      }: PageProps & { q: string; view: 'all' | 'pinned'; current?: string | undefined }) {
        const { data } = useNotesQuery({ q, view, page, size: SIZE });
        return Array.from({ length: to - from }, (_, k) => {
          const n = data?.items[from + k];
          const go = () => n && void navigate(`/notes/${n.id}${location.search}`);
          return (
            <div
              key={from + k}
              {...rowProps(from + k)}
              className={s.item}
              aria-selected={n?.id === current}
              onClick={go}
              onKeyDown={(e) => e.key === 'Enter' && go()}
            >
              {n && (
                <div role="gridcell">
                  <header>
                    <strong>
                      <Marked text={n.marked_title || 'Untitled note'} />
                    </strong>
                    <small>{dayWords(n.updated_at, zone)}</small>
                  </header>
                  <p>
                    <Marked text={n.snippet} />
                  </p>
                </div>
              )}
            </div>
          );
        });
      },
  );

  return (
    <div className={s.layout}>
      <h1 className="sr-only">Notes</h1>
      <div className={s.side}>
        <div className={s.head}>
          <SearchBox label="Search notes" value={typed} onChange={setTyped} />
          <IconButton
            label="New note"
            icon="plus"
            bordered
            disabled={adding.isLoading}
            onClick={() => void create()}
          />
        </div>
        <div className={kit.actions}>
          {(['all', 'pinned', 'trash'] as const).map((v) => (
            <Chip key={v} on={view === v} onClick={() => setParams(v === 'all' ? {} : { view: v })}>
              {{ all: 'All', pinned: 'Pinned', trash: 'Trash' }[v]} {counts?.[v] ?? ''}
            </Chip>
          ))}
        </div>
        {stale && <StaleStrip onRefresh={() => void first.refetch()} />}
        {view === 'trash' ? (
          <Trash />
        ) : (
          <Loaded query={first} what="notes" rows={6}>
            {(data) =>
              data.total ? (
                <>
                  <p className={s.sub} role="status">
                    {q
                      ? `${data.total} ${data.total === 1 ? 'result' : 'results'} for “${q}” · searched by your backend`
                      : `${data.total} notes`}
                  </p>
                  <WindowedList
                    key={`${q}|${view}`}
                    label="Notes"
                    total={data.total}
                    rowHeight={86}
                    pageSize={SIZE}
                    height="calc(100vh - 230px)"
                    Page={(p) => <Page {...p} q={q} view={listView} current={id} />}
                  />
                </>
              ) : q ? (
                <StatePanel art="search" title={`No matches for “${q}”`} text="Try fewer words.">
                  <Button onClick={() => setTyped('')}>Clear search</Button>
                </StatePanel>
              ) : (
                <StatePanel
                  art="list"
                  title={view === 'pinned' ? 'Nothing is pinned' : 'No notes yet'}
                  text="Write one, or ask Lumi in Chat."
                >
                  <Button variant="primary" icon="plus" onClick={() => void create()}>
                    New note
                  </Button>
                </StatePanel>
              )
            }
          </Loaded>
        )}
      </div>
      {id ? (
        <Loaded query={open} what="this note" rows={6}>
          {(n) => <NoteEditor key={n.id} note={n} />}
        </Loaded>
      ) : (
        <section className={s.editor}>
          <StatePanel art="list" title="Pick a note" text="Choose one on the left, or write a new one.">
            <Button
              variant="primary"
              icon="plus"
              loading={adding.isLoading && 'Creating'}
              onClick={() => void create()}
            >
              New note
            </Button>
          </StatePanel>
        </section>
      )}
    </div>
  );
}
