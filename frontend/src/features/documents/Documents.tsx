import { useState } from 'react';
import { Link } from 'react-router';
import { asProblem } from '@/api/http';
import { useToast } from '@/store';
import { AddFolder } from '@/features/files/Files';
import { Dialog } from '@/ui/Dialog';
import { Icon } from '@/ui/Icon';
import {
  Badge,
  Button,
  Card,
  IconButton,
  KeyValues,
  kit,
  LinkButton,
  Notice,
  PageHead,
  Progress,
} from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import {
  useDocumentsQuery,
  useDropIndexMutation,
  useIndexFolderMutation,
  type IndexedFolder,
  type Overview,
} from './api';
import { DocumentTabs } from './DocumentTabs';
import s from './documents.module.scss';

function FolderRow({
  f,
  onIndex,
  onDrop,
}: {
  f: IndexedFolder;
  onIndex: (repair: boolean) => void;
  onDrop: () => void;
}) {
  const busy = f.status !== 'ready';
  return (
    <div className={s.folder}>
      <Icon name="folder-open" />
      <div className={kit.main}>
        <span className={s.path}>{f.path}</span>
        <small>{f.files.toLocaleString()} files</small>
      </div>
      {busy ? (
        <Badge tone="info">
          {f.status === 'indexing' ? `Indexing ${f.done} of ${f.total}` : 'Waiting to start'}
        </Badge>
      ) : (
        <Badge tone={f.damaged ? 'bad' : 'ok'}>{f.damaged ? 'Needs repair' : 'Up to date'}</Badge>
      )}
      {f.damaged ? (
        <Button size="sm" variant="danger" icon="wrench" onClick={() => onIndex(true)}>
          Repair index
        </Button>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Re-index ${f.path}`}
          disabled={busy}
          onClick={() => onIndex(false)}
        >
          Re-index
        </Button>
      )}
      <IconButton label={`Remove ${f.path} from the index`} icon="x" disabled={busy} onClick={onDrop} />
      {f.status === 'indexing' && (
        <div className={s.bar}>
          <Progress value={f.total ? f.done / f.total : 0} label={`Indexing ${f.path}`} />
        </div>
      )}
    </div>
  );
}

function Pick({
  data,
  onPick,
  onNew,
  onClose,
}: {
  data: Overview;
  onPick: (path: string) => void;
  onNew: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title="Add a folder to the index"
      sub="Only folders you already allowed can be indexed."
      icon="book-open"
      tone="info"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button icon="plus" onClick={onNew}>
            Allow another folder
          </Button>
        </>
      }
    >
      {data.not_indexed.length === 0 ? (
        <p>Every allowed folder is in the index already.</p>
      ) : (
        <div className={kit.rows}>
          {data.not_indexed.map((p) => (
            <div key={p}>
              <div className={kit.main}>
                <span className={s.path}>{p}</span>
              </div>
              <Button size="sm" aria-label={`Index ${p}`} onClick={() => onPick(p)}>
                Index
              </Button>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}

export default function Documents() {
  const first = useDocumentsQuery();
  const busy = first.data?.folders.some((f) => f.status !== 'ready');
  const query = useDocumentsQuery(undefined, { pollingInterval: busy ? 2000 : 15_000 });
  const [index] = useIndexFolderMutation();
  const [drop] = useDropIndexMutation();
  const [adding, setAdding] = useState<'' | 'pick' | 'new'>('');
  const [all, setAll] = useState(false);
  const toast = useToast();

  const start = async (folder: string, repair = false) => {
    setAdding('');
    const r = await index({ folder, repair });
    if (r.error) toast('bad', asProblem(r.error).message);
    else toast('ok', repair ? 'Repair started' : 'Indexing started');
  };
  const forget = async (folder: string) => {
    const r = await drop(folder);
    if (r.error) toast('bad', asProblem(r.error).message);
    else toast('ok', 'Removed from the index. No file was deleted.');
  };
  return (
    <div className={s.col}>
      <PageHead title="Documents" sub="Your folders turned into something Lumi can search and quote">
        <DocumentTabs at="index" />
        <Button variant="primary" icon="plus" onClick={() => setAdding('pick')}>
          Add folder to index
        </Button>
      </PageHead>
      <Loaded query={query} what="the index" rows={5}>
        {(d) => (
          <>
            {d.meaning && (
              <Notice tone="warn" icon="info" boxed>
                <strong>Search by meaning is off.</strong> {d.meaning} Lumi compares words only until it
                works. Re-index to try again.
              </Notice>
            )}
            {d.folders.length === 0 ? (
              <Card>
                <StatePanel
                  art="folder"
                  title="Nothing is indexed yet"
                  text="Pick an allowed folder. Its text stays on this computer."
                >
                  <Button variant="primary" icon="plus" onClick={() => setAdding('pick')}>
                    Add folder to index
                  </Button>
                </StatePanel>
              </Card>
            ) : (
              <div className={s.two}>
                <div className={s.col}>
                  <Card title="Indexed folders">
                    <div className={kit.rows}>
                      {d.folders.map((f) => (
                        <FolderRow
                          key={f.path}
                          f={f}
                          onIndex={(repair) => void start(f.path, repair)}
                          onDrop={() => void forget(f.path)}
                        />
                      ))}
                    </div>
                  </Card>
                  {d.folders
                    .filter((f) => f.note)
                    .map((f) => (
                      <Notice key={f.path} tone="warn" icon="rotate-ccw" boxed>
                        <span className={s.path}>{f.path}</span>
                        <br />
                        {f.note}
                      </Notice>
                    ))}
                </div>
                <div className={s.col}>
                  <Card title="Last run">
                    <KeyValues
                      items={[
                        ['Looked at', `${d.last.looked.toLocaleString()} files`],
                        ['Changed (re-indexed)', d.last.changed.toLocaleString()],
                        ['Unchanged (skipped)', d.last.skipped.toLocaleString()],
                        ['Could not read', d.last.failed.toLocaleString()],
                      ]}
                    />
                  </Card>
                  {d.failed.length > 0 && (
                    <Card title={`Could not read (${d.failed.length})`}>
                      {d.failed.slice(0, all ? undefined : 3).map((f) => (
                        <div key={f.path} title={f.path}>
                          <span className={s.path}>{f.name}</span> · {f.error}
                        </div>
                      ))}
                      {d.failed.length > 3 && !all && (
                        <LinkButton onClick={() => setAll(true)}>Show all {d.failed.length}</LinkButton>
                      )}
                    </Card>
                  )}
                  <p className={s.muted}>
                    Files change? <Link to="/jobs">Jobs</Link> shows the indexing work in detail.
                  </p>
                </div>
              </div>
            )}
            {adding === 'pick' && (
              <Pick
                data={d}
                onPick={(p) => void start(p)}
                onNew={() => setAdding('new')}
                onClose={() => setAdding('')}
              />
            )}
          </>
        )}
      </Loaded>
      {adding === 'new' && <AddFolder start="" onDone={(p) => (p ? void start(p) : setAdding(''))} />}
    </div>
  );
}
