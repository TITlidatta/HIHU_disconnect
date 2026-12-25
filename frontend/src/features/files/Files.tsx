import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { asProblem } from '@/api/http';
import { dayAndMonth, dayOf, whenWords } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { useToast } from '@/store';
import { Dialog } from '@/ui/Dialog';
import { Icon } from '@/ui/Icon';
import { Badge, Button, Card, Field, IconButton, kit, LinkButton, Notice, PageHead } from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import {
  useAddFolderMutation,
  useFilesQuery,
  useFoldersQuery,
  useRemoveFolderMutation,
  type Folder,
} from './api';
import s from './files.module.scss';

const sizeWords = (n: number) =>
  n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;

export function AddFolder({ start, onDone }: { start: string; onDone: (path?: string) => void }) {
  const [path, setPath] = useState(start);
  const [mode, setMode] = useState<'rw' | 'ro'>('ro');
  const [add, adding] = useAddFolderMutation();
  const p = adding.error ? asProblem(adding.error) : null;
  const send = async () => {
    const r = await add({ path, mode });
    if (r.data) onDone(r.data.path);
  };
  return (
    <Dialog
      title="Add a folder"
      sub="Lumi can then read the files inside it, and the folders below it."
      icon="folder-open"
      tone="info"
      onClose={() => onDone()}
      footer={
        <>
          <Button variant="ghost" onClick={() => onDone()}>
            Cancel
          </Button>
          <Button variant="primary" loading={adding.isLoading && 'Adding'} onClick={() => void send()}>
            Add folder
          </Button>
        </>
      }
    >
      <div className={s.form}>
        <Field
          label="Folder path"
          required
          error={p ? (p.fields?.['path'] ?? p.message) : undefined}
          help="The full path on this computer"
        >
          {(x) => (
            <input
              {...x}
              value={path}
              placeholder="D:\Work\Alpha"
              onChange={(e) => setPath(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void send()}
            />
          )}
        </Field>
        <Field
          label="Lumi may"
          help={
            mode === 'rw'
              ? 'Lumi may create and change files here. It still asks first when a rule says so.'
              : 'Lumi can never change anything here.'
          }
        >
          {(x) => (
            <select {...x} value={mode} onChange={(e) => setMode(e.target.value as 'rw' | 'ro')}>
              <option value="ro">Read only</option>
              <option value="rw">Read and write</option>
            </select>
          )}
        </Field>
      </div>
    </Dialog>
  );
}

function Browser({
  path,
  onOpen,
  onAdd,
}: {
  path: string;
  onOpen: (p: string) => void;
  onAdd: (p: string) => void;
}) {
  const zone = useZone();
  const query = useFilesQuery(path);
  const problem = query.error ? asProblem(query.error) : null;
  if (problem?.code === 'outside_folder')
    return (
      <div role="alert">
        <Notice
          tone="warn"
          boxed
          icon="shield-alert"
          action={<Button onClick={() => onAdd(path)}>Add this folder</Button>}
        >
          <strong>That folder is outside the folders you allowed.</strong>
          <br />
          Opening <span className={s.path}>{path}</span> was blocked. Add it if you want Lumi to use it.
        </Notice>
      </div>
    );
  return (
    <div className={kit.tableWrap}>
      <Loaded query={query} what="this folder" rows={6}>
        {(d) => {
          const rest = d.path.slice(d.folder.length).split(/[\\/]/).filter(Boolean);
          const sep = d.path.includes('\\') ? '\\' : '/';
          return (
            <>
              <nav className={s.crumbs} aria-label="Folder path">
                <LinkButton onClick={() => onOpen(d.folder)}>
                  <span className={s.path}>{d.folder}</span>
                </LinkButton>
                {rest.map((name, i) => (
                  <span key={name + i}>
                    ›{' '}
                    <LinkButton onClick={() => onOpen([d.folder, ...rest.slice(0, i + 1)].join(sep))}>
                      {name}
                    </LinkButton>
                  </span>
                ))}
                <Badge tone="ok">{d.mode === 'rw' ? 'Allowed' : 'Allowed · read only'}</Badge>
              </nav>
              {d.items.length === 0 ? (
                <StatePanel
                  art="list"
                  title="This folder is empty"
                  text="Files you put here show up after a refresh."
                >
                  <Button icon="refresh-cw" onClick={() => void query.refetch()}>
                    Refresh
                  </Button>
                </StatePanel>
              ) : (
                <table className={kit.table}>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Size</th>
                      <th>Modified</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.items.map((f) => (
                      <tr key={f.path}>
                        <td>
                          {f.is_dir ? (
                            <button type="button" className={s.open} onClick={() => onOpen(f.path)}>
                              <Icon name="folder" /> {f.name}
                            </button>
                          ) : (
                            <span className={kit.actions}>
                              <Icon name="file-text" /> {f.name}
                            </span>
                          )}
                        </td>
                        <td>{f.is_dir ? '—' : sizeWords(f.size)}</td>
                        <td>{whenWords(f.modified, zone)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {d.total > d.items.length && (
                <p className={s.crumbs}>
                  Showing the first {d.items.length.toLocaleString()} of {d.total.toLocaleString()} items.
                </p>
              )}
            </>
          );
        }}
      </Loaded>
    </div>
  );
}

export default function Files() {
  const folders = useFoldersQuery();
  const [remove] = useRemoveFolderMutation();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const toast = useToast();
  const zone = useZone();
  const open = (path: string) => setParams({ path });
  const forget = async (f: Folder) => {
    const r = await remove(f.id);
    if (r.error) return toast('bad', asProblem(r.error).message);
    toast('ok', `Lumi can no longer use ${f.path}. No file was deleted.`);
    setParams({});
  };
  return (
    <>
      <PageHead title="Files" sub="Browse only what you have allowed" />
      <Loaded query={folders} what="your folders">
        {({ items }) => {
          const path = params.get('path') ?? items[0]?.path;
          return (
            <div className={s.layout}>
              <Card
                title="Folders Lumi may use"
                actions={
                  <Button icon="plus" onClick={() => setAdding('')}>
                    Add folder
                  </Button>
                }
              >
                <div className={kit.rows}>
                  {items.map((f) => (
                    <div key={f.id}>
                      <Icon name={f.mode === 'ro' ? 'folder-lock' : 'folder-open'} />
                      <div className={kit.main}>
                        <button type="button" className={s.open} onClick={() => open(f.path)}>
                          <span className={s.path}>{f.path}</span>
                        </button>
                        <small>
                          {f.mode === 'rw' ? 'Read and write' : 'Read only'} · added{' '}
                          {dayAndMonth(dayOf(f.added_at, zone))}
                          {!f.exists && ' · not found on this computer'}
                        </small>
                      </div>
                      <IconButton
                        label={`Stop using ${f.path}`}
                        icon="trash-2"
                        onClick={() => void forget(f)}
                      />
                    </div>
                  ))}
                </div>
                <p className={s.note}>
                  Anything outside these folders is out of reach, for chat, assistants, workflows and the
                  knowledge base.
                </p>
              </Card>
              <div className={s.col}>
                <form
                  className={s.go}
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (typed.trim()) open(typed.trim());
                  }}
                >
                  <Field label="Go to a folder" hideLabel icon="folder">
                    {(p) => (
                      <input
                        {...p}
                        value={typed}
                        placeholder="Go to a folder path"
                        onChange={(e) => setTyped(e.target.value)}
                      />
                    )}
                  </Field>
                  <Button type="submit">Open</Button>
                </form>
                {path ? (
                  <Browser key={path} path={path} onOpen={open} onAdd={setAdding} />
                ) : (
                  <Card>
                    <StatePanel
                      art="list"
                      title="No folders yet"
                      text="Lumi cannot read any file until you add a folder."
                    >
                      <Button variant="primary" icon="plus" onClick={() => setAdding('')}>
                        Add folder
                      </Button>
                    </StatePanel>
                  </Card>
                )}
              </div>
            </div>
          );
        }}
      </Loaded>
      {adding !== null && (
        <AddFolder
          start={adding}
          onDone={(path) => {
            setAdding(null);
            if (path) open(path);
          }}
        />
      )}
    </>
  );
}
