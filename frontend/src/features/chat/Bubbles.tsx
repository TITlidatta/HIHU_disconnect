import { memo, useState } from 'react';
import { Link } from 'react-router';
import { asProblem } from '@/api/http';
import { seconds, usd, usdExact } from '@/lib/money';
import { useAppDispatch, useAppSelector, useToast } from '@/store';
import { follow, put } from '@/store/live';
import { Icon } from '@/ui/Icon';
import { Badge, Button, LinkButton, Notice } from '@/ui/kit';
import { Markdown } from '@/ui/Markdown';
import { ActionCard } from './ActionCard';
import { useAgainReplyMutation, useReplyCostQuery, type Assistant, type Message } from './api';
import s from './chat.module.scss';

const LONG = 1200;

export const Mine = memo(function Mine({ m }: { m: Message }) {
  const [all, setAll] = useState(false);
  const long = m.text.length > LONG;
  return (
    <div className={s.mine}>
      <span className="sr-only">You:</span>
      {/* Cut by characters as people see them, never in the middle of an emoji. */}
      <p dir="auto">{long && !all ? `${[...m.text.slice(0, LONG + 1)].slice(0, -1).join('')}…` : m.text}</p>
      {long && (
        <LinkButton onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show more (${m.text.length.toLocaleString()} characters)`}
        </LinkButton>
      )}
      {m.files.map((f) => (
        <Badge key={f.id} tone="outline">
          {f.name}
        </Badge>
      ))}
    </div>
  );
});

/** Every try with its cost. The rows always add up to the total, to the last digit. */
function Cost({ id }: { id: string }) {
  const { data, error } = useReplyCostQuery(id);
  if (error) return <p role="alert">{asProblem(error).message}</p>;
  if (!data) return <p role="status">Loading the detail…</p>;
  return (
    <div className={s.tries}>
      <table>
        <thead>
          <tr>
            <th>Model</th>
            <th>Result</th>
            <th>In</th>
            <th>Out</th>
            <th>Time</th>
            <th>Cost</th>
          </tr>
        </thead>
        <tbody>
          {data.tries.map((t) => (
            <tr key={t.id}>
              <td>{t.model}</td>
              <td>{t.status === 'ok' ? 'Answered' : t.error || t.status}</td>
              <td>{t.input_tokens.toLocaleString()}</td>
              <td>{t.output_tokens.toLocaleString()}</td>
              <td>{seconds(t.ms)}</td>
              <td>
                {usdExact(t.cost_nano)}
                {t.estimated ? ' (estimate)' : ''}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={5}>Total</td>
            <td>{usdExact(data.cost_nano)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export const Reply = memo(function Reply({
  m,
  assistant,
  last,
}: {
  m: Message;
  assistant: Assistant | undefined;
  last: boolean;
}) {
  const live = useAppSelector((x) => x.live[m.id]);
  const dispatch = useAppDispatch();
  const toast = useToast();
  const [again, sending] = useAgainReplyMutation();
  const [detail, setDetail] = useState(false);
  const now = live ?? m;
  const writing = live !== undefined && live.link !== 'lost';
  const dropped = live?.link === 'lost' || (!live && m.status === 'dropped');

  const go = async (how: 'continue' | 'retry') => {
    const r = await again({ id: m.id, how });
    if (r.error) return toast('bad', asProblem(r.error).message);
    // After a retry the old text is gone; after "continue" it stays and grows.
    const next: Message =
      how === 'retry'
        ? { ...r.data, text: '', cards: r.data.cards.filter((c) => c.status === 'done') }
        : r.data;
    dispatch(put({ ...next, status: 'streaming', error: null }));
    void dispatch(follow(next));
  };
  const actions = (primary: string) => (
    <div className={s.meta}>
      <Button icon="refresh-cw" disabled={!last || sending.isLoading} onClick={() => void go('retry')}>
        Retry
      </Button>
      {now.text && (
        <Button variant="primary" disabled={!last || sending.isLoading} onClick={() => void go('continue')}>
          {primary}
        </Button>
      )}
    </div>
  );
  return (
    <article className={s.reply} aria-label={`${assistant?.name ?? 'Lumi'} replied`} aria-busy={writing}>
      <span className={s.face}>
        <Icon name="bot" />
      </span>
      <div className={s.bubble} data-lost={dropped}>
        {now.text ? (
          <div dir="auto">
            <Markdown text={now.text}>{writing && <span className={s.cursor} aria-hidden="true" />}</Markdown>
          </div>
        ) : (
          writing && (
            <p>
              Thinking <span className={s.cursor} aria-hidden="true" />
            </p>
          )
        )}
        {now.cards.map((c) => (
          <ActionCard key={c.key} card={c} />
        ))}
        {live?.link === 'reconnecting' && (
          <Notice tone="warn" icon="wifi-off">
            <strong>Connection lost.</strong> Reconnecting. The backend keeps writing.
          </Notice>
        )}
        {dropped && (
          <>
            <Notice tone="bad" icon="wifi-off">
              <strong>{live ? 'Connection lost.' : 'Interrupted.'}</strong> This reply is incomplete.{' '}
              {!live && m.error?.message}
            </Notice>
            {actions('Continue from here')}
          </>
        )}
        {!live && m.status === 'stopped' && (
          <div className={s.meta}>
            <Badge tone="warn">Stopped by you</Badge>
            <Button icon="play" disabled={!last || sending.isLoading} onClick={() => void go('continue')}>
              Continue
            </Button>
          </div>
        )}
        {!live && m.status === 'failed' && (
          <>
            <Notice tone="bad" icon="circle-x">
              <strong>{m.error?.message}</strong> {m.error?.hint}
              {m.error?.tries && (
                <ul>
                  {m.error.tries.map((t) => (
                    <li key={t.model}>
                      {t.model}: {t.reason}
                    </li>
                  ))}
                </ul>
              )}
            </Notice>
            <div className={s.meta}>
              <Button
                icon="refresh-cw"
                disabled={!last || sending.isLoading}
                onClick={() => void go('retry')}
              >
                Try again
              </Button>
              {m.error?.code === 'daily_limit' && <Link to="/settings">Open Settings</Link>}
              {m.error?.code === 'all_models_failed' && <Link to="/models">Check the models</Link>}
            </div>
          </>
        )}
        {(live?.reconnected || (!live && m.resumed && m.status === 'finished')) && (
          <span className={s.meta}>
            <Icon name="rotate-ccw" size={12} /> {live ? 'Resumed after reconnecting' : 'Continued'} · no text
            was repeated
          </span>
        )}
        <div className={s.meta}>
          <Badge tone="ai">{assistant?.name ?? 'Lumi'}</Badge>
          <span>
            {writing ? 'streaming' : now.model && `model: ${now.model}`}
            {now.tokens > 0 && ` · ${now.tokens.toLocaleString()} tokens · `}
            {now.tokens > 0 && <strong>{usd(now.cost_nano)}</strong>}
          </span>
          {!writing && now.text && (
            <LinkButton
              onClick={() => void navigator.clipboard.writeText(now.text).then(() => toast('ok', 'Copied'))}
            >
              Copy
            </LinkButton>
          )}
          {!live && m.model && (
            <LinkButton aria-expanded={detail} onClick={() => setDetail(!detail)}>
              {detail ? 'Hide cost detail' : 'Show cost detail'}
            </LinkButton>
          )}
        </div>
        {detail && !live && <Cost id={m.id} />}
      </div>
    </article>
  );
});
