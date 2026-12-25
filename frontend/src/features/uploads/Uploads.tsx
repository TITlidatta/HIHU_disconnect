import { useEffect, useRef, useState } from 'react';
import { asProblem } from '@/api/http';
import { bytes } from '@/lib/money';
import { useAppDispatch, useAppSelector, useToast } from '@/store';
import { addFiles, cancelUpload, hasFile, pauseUpload, resumeUpload } from '@/store/uploads';
import { Icon } from '@/ui/Icon';
import { Badge, Button, Card, IconButton, kit, Progress } from '@/ui/kit';
import { Loaded } from '@/ui/states';
import s from '../jobs/jobs.module.scss';
import { useUploadsQuery, type Upload } from './api';

export function Uploads() {
  const sending = useAppSelector((x) => x.uploads);
  const [fast, setFast] = useState(false);
  const query = useUploadsQuery(undefined, { pollingInterval: fast ? 2000 : 15_000 });
  const active = query.data?.items.some((u) => u.status === 'importing') ?? false;
  useEffect(() => setFast(active), [active]);
  const dispatch = useAppDispatch();
  const toast = useToast();
  const picker = useRef<HTMLInputElement>(null);
  const again = useRef<{ input: HTMLInputElement | null; upload: Upload | null }>({
    input: null,
    upload: null,
  });
  const [over, setOver] = useState(false);

  const add = async (files: File[]) => {
    try {
      for (const u of await dispatch(addFiles(files)))
        if (u.status === 'blocked') toast('bad', `${u.name}: ${u.reason}`);
    } catch (e) {
      toast('bad', asProblem(e).message);
    }
  };
  const resume = (u: Upload) => {
    if (hasFile(u.id)) dispatch(resumeUpload(u));
    else {
      again.current.upload = u;
      again.current.input?.click();
    }
  };
  const row = (u: Upload) => {
    const here = u.id in sending;
    const got = sending[u.id] ?? u.received;
    const part = u.size ? got / u.size : 0;
    const pct = `${Math.floor(part * 100)}%`;
    const paused = !here && (u.status === 'paused' || u.status === 'uploading');
    return (
      <div key={u.id} className={s.upload}>
        <Icon name="file-text" />
        <div className={kit.main}>
          <strong>{u.name}</strong>
          <small>
            {u.status === 'blocked' || u.status === 'cancelled'
              ? u.reason
              : `${bytes(u.size)} · ${here ? 'uploading' : paused ? `paused at ${pct}` : u.status === 'importing' ? u.note || 'importing' : u.reason || 'imported'}`}
          </small>
        </div>
        {here && <Badge tone="info">{pct}</Badge>}
        {paused && <Badge tone="warn">Paused</Badge>}
        {u.status === 'importing' && <Badge tone="info">Importing</Badge>}
        {u.status === 'done' && <Badge tone="ok">Done</Badge>}
        {u.status === 'blocked' && <Badge tone="bad">Safety check</Badge>}
        {here && (
          <IconButton
            label={`Pause ${u.name}`}
            icon="pause"
            onClick={() => void dispatch(pauseUpload(u.id))}
          />
        )}
        {paused && (
          <Button size="sm" onClick={() => resume(u)}>
            Resume
          </Button>
        )}
        {u.status === 'importing' ? (
          <Button size="sm" variant="danger" onClick={() => void dispatch(cancelUpload(u.id))}>
            Cancel import
          </Button>
        ) : (
          <IconButton
            label={here || paused ? `Cancel ${u.name}` : `Remove ${u.name} from the list`}
            icon="x"
            onClick={() => void dispatch(cancelUpload(u.id))}
          />
        )}
        {(here || paused || u.status === 'importing') && (
          <Progress value={u.status === 'importing' ? (u.progress ?? 0) : part} label={u.name} />
        )}
      </div>
    );
  };
  return (
    <Card
      title="Uploads and imports"
      actions={
        <Button icon="upload" onClick={() => picker.current?.click()}>
          Add files
        </Button>
      }
    >
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        aria-label="Choose files"
        onChange={(e) => (void add([...(e.target.files ?? [])]), (e.target.value = ''))}
      />
      <input
        ref={(el) => void (again.current.input = el)}
        type="file"
        hidden
        aria-label="Choose the same file again"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file && again.current.upload && !dispatch(resumeUpload(again.current.upload, file)))
            toast('bad', 'That is a different file. Choose the same one to resume.');
          e.target.value = '';
        }}
      />
      <div
        className={s.drop}
        data-over={over}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void add([...e.dataTransfer.files]);
        }}
      >
        Drop files here
      </div>
      <Loaded query={query} what="uploads">
        {({ items }) => <div className={kit.rows}>{items.map(row)}</div>}
      </Loaded>
    </Card>
  );
}
