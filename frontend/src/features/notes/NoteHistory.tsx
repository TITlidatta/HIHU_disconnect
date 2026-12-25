import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { asProblem } from '@/api/http';
import { whenWords } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { useToast } from '@/store';
import { SideBySide } from '@/ui/Diff';
import { Icon } from '@/ui/Icon';
import { Badge, Button, Card, Notice, PageHead, Select } from '@/ui/kit';
import { Loaded } from '@/ui/states';
import { useRestoreVersionMutation, useVersionsQuery, type Version } from './api';
import s from './notes.module.scss';

export default function NoteHistory() {
  const id = useParams()['id']!;
  const query = useVersionsQuery(id);
  const zone = useZone();
  const navigate = useNavigate();
  const toast = useToast();
  const [restore, restoring] = useRestoreVersionMutation();
  const [picked, setPicked] = useState<{ a?: number; b?: number }>({});

  const text = (v: Version) => `# ${v.title}\n${v.body}`;
  const back = async (version: number) => {
    const r = await restore({ id, version });
    if (r.error) return toast('bad', asProblem(r.error).message);
    toast('ok', `v${version} is back as version ${r.data.version}`);
    setPicked({});
  };
  return (
    <div className={s.col}>
      <Loaded query={query} what="the history" rows={6}>
        {({ note, items }) => {
          const newest = items[0]!;
          const b = items.find((v) => v.version === picked.b) ?? newest;
          const a = items.find((v) => v.version === picked.a) ?? items[1] ?? newest;
          const options = items.map((v) => ({
            value: String(v.version),
            label: `v${v.version} · ${whenWords(v.at, zone)}${v === newest ? ' (current)' : ''}`,
          }));
          return (
            <>
              <PageHead title="Note history" sub={note.title}>
                <Button variant="ghost" icon="arrow-left" onClick={() => void navigate(`/notes/${id}`)}>
                  Back to note
                </Button>
              </PageHead>
              <div className={s.history}>
                <Card title="Versions">
                  {items.map((v) => (
                    <button
                      key={v.version}
                      type="button"
                      className={s.version}
                      aria-pressed={v === a || v === b}
                      onClick={() => setPicked({ ...picked, a: v.version })}
                    >
                      <b>v{v.version}</b>
                      <span>
                        {whenWords(v.at, zone)}
                        <small>
                          {v.author}
                          {v.reason && ` · ${v.reason}`}
                        </small>
                      </span>
                      {v === newest && <Badge tone="info">current</Badge>}
                    </button>
                  ))}
                </Card>
                <Card>
                  <div className={s.compare}>
                    <strong>Compare</strong>
                    <Select
                      label="Older version"
                      value={String(a.version)}
                      options={options}
                      onChange={(v) => setPicked({ ...picked, a: Number(v) })}
                    />
                    <Icon name="arrow-right" />
                    <Select
                      label="Newer version"
                      value={String(b.version)}
                      options={options}
                      onChange={(v) => setPicked({ ...picked, b: Number(v) })}
                    />
                    <Button
                      icon="undo-2"
                      disabled={a === newest}
                      loading={restoring.isLoading && 'Restoring'}
                      onClick={() => void back(a.version)}
                    >
                      Restore v{a.version}
                    </Button>
                  </div>
                  <SideBySide
                    before={text(a)}
                    after={text(b)}
                    labels={[`Version ${a.version}`, `Version ${b.version}`]}
                  />
                  <br />
                  <Notice tone="info" icon="info">
                    Restoring makes a <strong>new version</strong> with the old text. Nothing is deleted from
                    the history.
                  </Notice>
                </Card>
              </div>
            </>
          );
        }}
      </Loaded>
    </div>
  );
}
