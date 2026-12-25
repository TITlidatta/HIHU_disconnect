import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { asProblem } from '@/api/http';
import { Mine, Reply } from '@/features/chat/Bubbles';
import { useAssistantsQuery, useChatQuery, type Assistant } from '@/features/chat/api';
import { whenWords } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { useAppDispatch, useAppSelector, useToast } from '@/store';
import { follow } from '@/store/live';
import { Icon } from '@/ui/Icon';
import { Button, Card, Field, LinkButton, Notice, PageHead } from '@/ui/kit';
import { Loaded, SkeletonRows, StatePanel } from '@/ui/states';
import {
  useAskMutation, useAsksQuery, useForgetLessonsMutation, useMoveAskMutation, type Ask, type Pick_,
} from './toolsApi'; // prettier-ignore
import s from './assistants.module.scss';

function Answer({ pick, assistant }: { pick: Pick_; assistant: Assistant | undefined }) {
  const chat = useChatQuery(pick.chat_id);
  const link = useAppSelector((x) => x.session.link);
  const dispatch = useAppDispatch();
  const m = chat.data?.messages.find((x) => x.id === pick.reply_id);
  useEffect(() => {
    if (m?.status === 'streaming' && link === 'connected') void dispatch(follow(m));
  }, [m, link, dispatch]);
  if (!m) return chat.isError ? null : <SkeletonRows rows={2} />;
  return <Reply m={m} assistant={assistant} last={chat.data?.messages.at(-1)?.id === m.id} />;
}

function Routed({ ask, assistants }: { ask: Ask; assistants: Assistant[] }) {
  const [why, setWhy] = useState(false);
  const [moving, setMoving] = useState(false);
  const [move, busy] = useMoveAskMutation();
  const toast = useToast();
  const navigate = useNavigate();
  const [wrong, setWrong] = useState(ask.picks[0]?.assistant ?? '');
  const others = assistants.filter((a) => a.enabled && !ask.picks.some((p) => p.assistant === a.id));
  const [right, setRight] = useState('');
  const to = right || (others[0]?.id ?? '');
  const send = async () => {
    const r = await move({
      id: ask.id,
      wrong: ask.picks.length ? wrong || ask.picks[0]!.assistant : '',
      right: to,
    });
    if (r.error) return toast('bad', `${asProblem(r.error).message} ${asProblem(r.error).hint}`);
    setMoving(false);
    setWrong(r.data.picks[0]?.assistant ?? '');
    toast('ok', 'Sent again. Lumi will remember this choice.');
  };
  const choose = (
    <div className={s.move}>
      {ask.picks.length > 1 && (
        <Field label="Which one was wrong?">
          {(p) => (
            <select {...p} value={wrong} onChange={(e) => setWrong(e.target.value)}>
              {ask.picks.map((x) => (
                <option key={x.assistant} value={x.assistant}>
                  {x.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      <Field label="Who should do it?">
        {(p) => (
          <select {...p} value={to} onChange={(e) => setRight(e.target.value)}>
            {others.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Button
        variant="primary"
        disabled={!to}
        loading={busy.isLoading && 'Sending'}
        onClick={() => void send()}
      >
        Send
      </Button>
    </div>
  );
  if (!ask.picks.length)
    return (
      <Card>
        <StatePanel
          art="search"
          title="No assistant fits this request"
          text={`“${ask.text.length > 80 ? `${ask.text.slice(0, 80)}…` : ask.text}”: ${ask.missing}`}
        >
          <Button icon="plus" onClick={() => void navigate('/assistants')}>
            Create an assistant
          </Button>
          <Button variant="ghost" icon="plug" onClick={() => void navigate('/assistants')}>
            Add a tool
          </Button>
          <LinkButton aria-expanded={moving} onClick={() => setMoving(!moving)}>
            Choose one anyway
          </LinkButton>
        </StatePanel>
        {moving && choose}
      </Card>
    );
  return (
    <section className={s.routed} aria-label="Who got the request">
      <div className={s.line}>
        <strong>
          <Icon name="route" size={16} />{' '}
          {ask.picks.length === 1
            ? `Sent to ${ask.picks[0]!.name}`
            : `Sent to ${ask.picks.length} assistants`}
        </strong>
        <LinkButton aria-expanded={why} onClick={() => setWhy(!why)}>
          {why ? 'Hide why' : 'Why?'}
        </LinkButton>
      </div>
      <div className={s.picks}>
        {ask.picks.map((p) => (
          <div key={p.assistant}>
            <strong>{p.name}</strong>
            <small>
              “{p.part}”: {p.why}
            </small>
          </div>
        ))}
      </div>
      {why && (
        <p className={s.muted}>
          Lumi compared your request with what each assistant is good for and which tools it has
          {ask.picks.some((p) => p.why === 'You chose it') && ', and then followed your own choice'}. You can
          change those descriptions under <Link to="/assistants">Assistants</Link>.
        </p>
      )}
      <div className={s.wrong}>
        <span>Wrong choice?</span>
        <Button size="sm" icon="refresh-cw" aria-expanded={moving} onClick={() => setMoving(!moving)}>
          Send to a different assistant
        </Button>
        <span className={s.muted}>Lumi learns from this.</span>
      </div>
      {moving && choose}
    </section>
  );
}

export default function AskBox() {
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState('');
  const query = useAsksQuery();
  const assistants = useAssistantsQuery().data?.items ?? [];
  const [ask, asking] = useAskMutation();
  const [forget] = useForgetLessonsMutation();
  const [open, setOpen] = useState('');
  const zone = useZone();
  const send = async (value: string) => {
    if (!value.trim() || asking.isLoading) return;
    const r = await ask(value.trim());
    if (r.error) return setText(value);
    setText('');
    setOpen(r.data.id);
  };
  // The palette sends a question here in the address. It is asked once, then taken out of the address.
  const given = params.get('q');
  const sent = useRef('');
  useEffect(() => {
    if (!given || sent.current === given) return;
    sent.current = given;
    setParams({}, { replace: true });
    void send(given);
  });
  const problem = asking.error ? asProblem(asking.error) : null;
  return (
    <div className={s.col}>
      <PageHead title="One place to ask" sub="Lumi works out which assistant should help" />
      <form
        className={s.askbox}
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <textarea
          aria-label="Ask anything"
          placeholder="Ask anything..."
          rows={2}
          maxLength={20_000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(text);
            }
          }}
        />
        <Button
          type="submit"
          variant="primary"
          icon="send"
          disabled={!text.trim()}
          loading={asking.isLoading && 'Finding who fits'}
        >
          Go
        </Button>
      </form>
      {problem && (
        <Notice tone="bad" icon="circle-x" boxed>
          <strong>{problem.message}</strong> {problem.hint}
        </Notice>
      )}
      <Loaded query={query} what="your questions" rows={4}>
        {({ items, lessons }) => {
          const now = items.find((a) => a.id === open) ?? items[0];
          return (
            <>
              {now ? (
                <div className={s.thread} key={now.id}>
                  <Mine
                    m={{
                      id: now.id, chat_id: '', role: 'user', text: now.text, status: 'finished', assistant: '', model: '', cards: [], files: [], error: null,
                      extra: {}, resumed: false, tokens: 0, cost_nano: 0, at: now.at,
                    }} // prettier-ignore
                  />
                  <Routed ask={now} assistants={assistants} />
                  {now.picks.map((p) => (
                    <div key={p.reply_id}>
                      <Answer pick={p} assistant={assistants.find((a) => a.id === p.assistant)} />
                      <Link className={s.on} to={`/chat/${p.chat_id}`}>
                        Go on in Chat with {p.name}
                      </Link>
                    </div>
                  ))}
                </div>
              ) : (
                <Card>
                  <StatePanel
                    art="list"
                    title="Ask for anything"
                    text="For example: Sort out my week, and tell me what the cutover plan says about rollback."
                  />
                </Card>
              )}
              {items.length > 1 && (
                <Card title="Earlier">
                  <ul className={s.pick}>
                    {items
                      .filter((a) => a.id !== now?.id)
                      .map((a) => (
                        <li key={a.id}>
                          <button type="button" onClick={() => setOpen(a.id)}>
                            <span>
                              <strong>{a.text.length > 120 ? `${a.text.slice(0, 120)}…` : a.text}</strong>
                              <small>
                                {a.picks.map((p) => p.name).join(', ') || 'Nobody fitted'} ·{' '}
                                {whenWords(a.at, zone)}
                              </small>
                            </span>
                          </button>
                        </li>
                      ))}
                  </ul>
                </Card>
              )}
              {lessons > 0 && (
                <span className={s.muted}>
                  Lumi remembers {lessons} {lessons === 1 ? 'correction' : 'corrections'}.{' '}
                  <LinkButton onClick={() => void forget()}>Forget them</LinkButton>
                </span>
              )}
            </>
          );
        }}
      </Loaded>
    </div>
  );
}
