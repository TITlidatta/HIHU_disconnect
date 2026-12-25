import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { asProblem } from '@/api/http';
import { useStatusQuery } from '@/api/system';
import { greeting, whenWords } from '@/lib/datetime';
import { useLatest, useZone } from '@/lib/hooks';
import { useAppDispatch, useAppSelector, useToast } from '@/store';
import { ended, follow, put, stopFollowing } from '@/store/live';
import { Button, Chip, IconButton } from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import { useAddChatMutation, useAssistantsQuery, useChatQuery, useChatsQuery, useDeleteChatMutation, useSendMessageMutation, useStopReplyMutation, type ChatDetail, type Message } from './api'; // prettier-ignore
import { Mine, Reply } from './Bubbles';
import s from './chat.module.scss';
import { Composer } from './Composer';

const starters = ['What is on my calendar today?', 'Which tasks are late?', 'Plan my week'];

/** Tells a screen reader about new text about every two seconds, not at every word. */
function Announcer({ id }: { id: string | undefined }) {
  const text = useAppSelector((x) => (id ? x.live[id]?.text : undefined));
  const latest = useLatest(text);
  const [said, say] = useState('');
  useEffect(() => {
    if (!id) return;
    let at = latest.current?.length ?? 0;
    const t = setInterval(() => {
      const now = latest.current ?? '';
      if (now.length > at) say(now.slice(at));
      at = now.length;
    }, 2000);
    return () => {
      clearInterval(t);
      say('Reply finished');
    };
  }, [id, latest]);
  return (
    <div className="sr-only" aria-live="polite">
      {said}
    </div>
  );
}

function Thread({ chat, assistant }: { chat: ChatDetail; assistant: string }) {
  const dispatch = useAppDispatch();
  const toast = useToast();
  const assistants = useAssistantsQuery().data?.items;
  const [send] = useSendMessageMutation();
  const [stop] = useStopReplyMutation();
  const last = chat.messages.at(-1);
  const live = useAppSelector((x) => (last ? x.live[last.id] : undefined));
  const busy = live ? live.link !== 'lost' : last?.status === 'streaming';
  const link = useAppSelector((x) => x.session.link);

  // A reply that is still being written (other tab, reload) is picked up here.
  const open = useLatest(last);
  useEffect(() => {
    const m = open.current;
    if (m?.status === 'streaming' && link === 'connected') void dispatch(follow(m));
  }, [last?.id, last?.status, link, dispatch, open]);

  // Stay at the end while the user is there; leave them alone when they scrolled up.
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    if (atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [live?.text, live?.cards, chat.messages.length, last?.status]);

  const submit = async (text: string, files: Message['files']) => {
    const r = await send({ chat: chat.id, text, files, assistant });
    if (r.error) {
      const p = asProblem(r.error);
      toast('bad', `${p.message} Your text is kept.`);
      return false;
    }
    atEnd.current = true;
    dispatch(put(r.data.message));
    dispatch(put(r.data.reply));
    void dispatch(follow(r.data.reply));
    return true;
  };
  const halt = async () => {
    if (!last) return;
    const r = await stop(last.id);
    if (r.error) return toast('bad', asProblem(r.error).message);
    stopFollowing(last.id);
    dispatch(put(r.data));
    dispatch(ended(last.id));
  };
  return (
    <>
      <div
        className={s.scroll}
        ref={box}
        role="log"
        aria-live="off"
        aria-label="Conversation"
        tabIndex={0}
        onScroll={(e) => {
          const t = e.currentTarget;
          atEnd.current = t.scrollHeight - t.scrollTop - t.clientHeight < 60;
        }}
      >
        {chat.messages.map((m) =>
          m.role === 'user' ? (
            <Mine key={m.id} m={m} />
          ) : (
            <Reply
              key={m.id}
              m={m}
              last={m === last}
              assistant={assistants?.find((a) => a.id === m.assistant)}
            />
          ),
        )}
      </div>
      <Announcer id={busy ? last?.id : undefined} />
      <Composer
        key={chat.id}
        chat={chat.id}
        busy={Boolean(busy)}
        onSend={submit}
        onStop={() => void halt()}
      />
    </>
  );
}

export default function Chat() {
  const { id } = useParams();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const zone = useZone();
  const toast = useToast();
  const chats = useChatsQuery();
  const open = useChatQuery(id ?? '', { skip: !id });
  const assistants = useAssistantsQuery();
  const status = useStatusQuery().data;
  const [add] = useAddChatMutation();
  const [send] = useSendMessageMutation();
  const [remove] = useDeleteChatMutation();
  const [chosen, choose] = useState<{ chat: string | undefined; assistant: string } | null>(null);
  const assistant =
    chosen && chosen.chat === id ? chosen.assistant : (open.currentData?.assistant ?? 'personal');

  const begin = async (text: string, files: Message['files']) => {
    const c = await add(assistant);
    if (!c.data) {
      toast('bad', `${asProblem(c.error).message} Your text is kept.`);
      return false;
    }
    const r = await send({ chat: c.data.id, text, files, assistant });
    if (!r.data) {
      toast('bad', `${asProblem(r.error).message} Your text is kept.`);
      return false;
    }
    void dispatch(follow(r.data.reply));
    void navigate(`/chat/${c.data.id}`);
    return true;
  };
  const drop = async (chat: string) => {
    const r = await remove(chat);
    if (r.error) return toast('bad', asProblem(r.error).message);
    if (chat === id) void navigate('/chat');
  };
  return (
    <div className={s.layout}>
      <h1 className="sr-only">Chat</h1>
      <aside className={s.chats} aria-label="Chats">
        <Button variant="primary" icon="plus" wide onClick={() => void navigate('/chat')}>
          New chat
        </Button>
        <Loaded query={chats} what="your chats">
          {({ items }) => (
            <ul>
              {items.map((c) => (
                <li key={c.id} data-on={c.id === id}>
                  <Link to={`/chat/${c.id}`} aria-current={c.id === id ? 'page' : undefined}>
                    <strong>{c.title}</strong>
                    <small>{whenWords(c.updated_at, zone)}</small>
                  </Link>
                  <IconButton label={`Delete ${c.title}`} icon="trash-2" onClick={() => void drop(c.id)} />
                </li>
              ))}
            </ul>
          )}
        </Loaded>
      </aside>
      <section className={s.thread} aria-label="Conversation">
        <div className={s.who} role="group" aria-label="Assistant">
          {assistants.data?.items
            .filter((a) => a.enabled)
            .map((a) => (
              <Chip
                key={a.id}
                on={a.id === assistant}
                icon={a.icon}
                onClick={() => choose({ chat: id, assistant: a.id })}
              >
                {a.name.replace(/ assistant$/, '')}
              </Chip>
            ))}
        </div>
        {id ? (
          <Loaded query={open} what="this chat" rows={6}>
            {(chat) => <Thread chat={chat} assistant={assistant} />}
          </Loaded>
        ) : (
          <>
            <div className={s.scroll}>
              <StatePanel
                art="inbox"
                title={status ? `${greeting(status.timezone)}, ${status.user_name.split(' ')[0]}` : 'Hello'}
                text="Ask about your week, your notes or your documents."
              >
                {starters.map((t) => (
                  <Button key={t} onClick={() => void begin(t, [])}>
                    {t}
                  </Button>
                ))}
              </StatePanel>
            </div>
            <Composer chat="new" busy={false} onSend={begin} onStop={() => undefined} />
          </>
        )}
      </section>
    </div>
  );
}
