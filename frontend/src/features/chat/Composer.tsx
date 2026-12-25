import { useEffect, useRef, useState } from 'react';
import { asProblem } from '@/api/http';
import { useAppDispatch, useAppSelector, useToast } from '@/store';
import { addFiles } from '@/store/uploads';
import { Badge, Button, IconButton, LinkButton } from '@/ui/kit';
import { useUploadsQuery } from '@/features/uploads/api';
import type { Message } from './api';
import s from './chat.module.scss';

const slot = (chat: string) => `lumi.composer.${chat}`;

export function Composer({
  chat,
  busy,
  onSend,
  onStop,
}: {
  chat: string;
  busy: boolean;
  onSend: (text: string, files: Message['files']) => Promise<boolean>;
  onStop: () => void;
}) {
  // What was typed stays when the user looks at another page or reloads.
  const [text, setText] = useState(() => sessionStorage.getItem(slot(chat)) ?? '');
  const [files, setFiles] = useState<Message['files']>([]);
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const dispatch = useAppDispatch();
  const toast = useToast();
  const moving = useAppSelector((x) => x.uploads);
  const uploads = useUploadsQuery(undefined, {
    skip: files.length === 0,
    pollingInterval: files.length ? 1500 : 0,
  });
  const waiting = files.some(
    (f) =>
      f.id in moving ||
      !['done'].includes(uploads.data?.items.find((u) => u.id === f.id)?.status ?? 'importing'),
  );

  useEffect(() => {
    const t = box.current!;
    t.style.height = 'auto';
    t.style.height = `${t.scrollHeight}px`;
    if (text) sessionStorage.setItem(slot(chat), text);
    else sessionStorage.removeItem(slot(chat));
  }, [text, chat]);

  const send = async () => {
    if (!text.trim() || busy || sending || waiting) return;
    setSending(true);
    const ok = await onSend(text.trim(), files);
    setSending(false);
    if (!ok) return;
    setText('');
    setFiles([]);
    box.current?.focus();
  };
  const attach = async (list: File[]) => {
    try {
      const added = await dispatch(addFiles(list));
      for (const u of added) if (u.status === 'blocked') toast('bad', `${u.name}: ${u.reason}`);
      setFiles((f) => [
        ...f,
        ...added.filter((u) => u.status !== 'blocked').map(({ id, name }) => ({ id, name })),
      ]);
    } catch (e) {
      toast('bad', asProblem(e).message);
    }
  };
  return (
    <form
      className={s.composer}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      {files.length > 0 && (
        <div className={s.files}>
          {files.map((f) => (
            <Badge key={f.id} tone="outline">
              {f.name}
              <LinkButton
                aria-label={`Remove ${f.name}`}
                onClick={() => setFiles(files.filter((x) => x !== f))}
              >
                ×
              </LinkButton>
            </Badge>
          ))}
          {waiting && <small role="status">Getting the files ready…</small>}
        </div>
      )}
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(e) => (void attach([...(e.target.files ?? [])]), (e.target.value = ''))}
      />
      <IconButton label="Attach files" icon="paperclip" onClick={() => picker.current?.click()} />
      <textarea
        ref={box}
        rows={1}
        value={text}
        maxLength={200_000}
        aria-label="Message"
        placeholder={busy ? 'Waiting for the reply...' : 'Message Lumi...'}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // While a word is being composed (Hindi, Japanese), Enter belongs to the keyboard.
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          void send();
        }}
      />
      <small>Enter to send · Shift+Enter for a new line</small>
      {busy ? (
        <Button variant="danger" icon="square" onClick={onStop}>
          Stop
        </Button>
      ) : (
        <Button
          type="submit"
          variant="primary"
          icon="send"
          disabled={!text.trim() || waiting}
          loading={sending && 'Sending'}
        >
          Send
        </Button>
      )}
    </form>
  );
}
