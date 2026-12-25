import { Fragment, useState } from 'react';
import { Link } from 'react-router';
import { dayText, shortWeekday, whenWords } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { seconds, usd, usdExact } from '@/lib/money';
import { Bars, LineChart } from '@/ui/Chart';
import { Badge, Card, kit, LinkButton, Notice, PageHead, Pagination, Segmented } from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import { useMessageCostsQuery, useUsageQuery, type MessageCost } from './api';
import { UsageTabs } from './UsageTabs';
import s from './usage.module.scss';

function Tries({ m }: { m: MessageCost }) {
  const failed = m.tries.find((t) => t.status === 'failed');
  return (
    <div className={s.detail}>
      {m.tries.map((t, i) => (
        <div key={t.id}>
          <Badge tone={t.status === 'ok' ? 'ok' : 'bad'}>Attempt {i + 1}</Badge>
          <span>
            {t.model} · <strong>{t.status === 'ok' ? `answered in ${seconds(t.ms)}` : t.error}</strong>
            {t.input_tokens + t.output_tokens > 0 &&
              ` · ${(t.input_tokens + t.output_tokens).toLocaleString()} tokens`}{' '}
            · {usdExact(t.cost_nano)}
            {t.estimated ? ' (estimate)' : ''}
          </span>
        </div>
      ))}
      <span>
        {failed && `Reason for fallback: ${failed.error}. `}Total waiting:{' '}
        {seconds(m.tries.reduce((n, t) => n + t.ms, 0))}. Total: {usdExact(m.cost_nano)}
      </span>
    </div>
  );
}

function Messages() {
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState('');
  const query = useMessageCostsQuery(page);
  const zone = useZone();
  return (
    <Card title="Messages">
      <Loaded query={query} what="the messages">
        {(d) =>
          d.total === 0 ? (
            <StatePanel
              art="list"
              title="No replies yet"
              text="Every reply in Chat shows up here with its cost."
            />
          ) : (
            <>
              <table className={kit.table}>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Chat</th>
                    <th>Model used</th>
                    <th>Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {d.items.map((m) => {
                    const fell = m.status !== 'failed' && m.tries.some((t) => t.status === 'failed');
                    return (
                      <Fragment key={m.id}>
                        <tr>
                          <td>{whenWords(m.at, zone)}</td>
                          <td>
                            <Link to={`/chat/${m.chat_id}`}>{m.title}</Link>
                          </td>
                          <td>
                            {m.model} {fell && <Badge tone="warn">fallback</Badge>}{' '}
                            {m.status === 'failed' && <Badge tone="bad">no answer</Badge>}
                          </td>
                          <td>
                            <LinkButton
                              aria-expanded={open === m.id}
                              aria-label={`${usd(m.cost_nano)}, show tries`}
                              onClick={() => setOpen(open === m.id ? '' : m.id)}
                            >
                              {usd(m.cost_nano)}
                            </LinkButton>
                          </td>
                        </tr>
                        {open === m.id && (
                          <tr>
                            <td colSpan={4}>
                              <Tries m={m} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
              {d.total > d.size && (
                <Pagination page={d.page} size={d.size} total={d.total} onPage={setPage} />
              )}
            </>
          )
        }
      </Loaded>
    </Card>
  );
}

export default function Usage() {
  const [days, setDays] = useState<'7' | '30'>('7');
  const query = useUsageQuery(Number(days));
  return (
    <div className={s.col}>
      <PageHead title="Usage & cost" sub="Everything the models cost, down to a single message">
        <UsageTabs at="usage" />
        <Segmented
          label="Period"
          value={days}
          onChange={setDays}
          items={[
            { value: '7', label: '7 days' },
            { value: '30', label: '30 days' },
          ]}
        />
      </PageHead>
      <Loaded query={query} what="your usage" rows={6}>
        {(u) => {
          const share = u.budget_nano ? u.month.cost_nano / u.budget_nano : 0;
          const most = u.days.reduce((a, b) => (b.cost_nano > a.cost_nano ? b : a), u.days[0]!);
          return (
            <>
              {share >= 0.8 && (
                <Notice tone={share >= 1 ? 'bad' : 'warn'} icon="coins" boxed>
                  <strong>
                    {share >= 1
                      ? 'The monthly budget is used up.'
                      : `${Math.round(share * 100)}% of the monthly budget is used.`}
                  </strong>{' '}
                  You can change it in <Link to="/settings">Settings</Link>.
                </Notice>
              )}
              <div className={s.stats}>
                {(
                  [
                    ['Today', usd(u.today.cost_nano, 2), `${u.today.calls} calls`],
                    ['Last 7 days', usd(u.week.cost_nano, 2), `${u.week.calls} calls`],
                    ['This month', usd(u.month.cost_nano, 2), `of ${usd(u.budget_nano, 2)} budget`],
                    ['Failed tries', u.failed.calls, `cost ${usd(u.failed.cost_nano, 2)} in ${days} days`],
                  ] as const
                ).map(([k, v, more]) => (
                  <div key={k}>
                    <small>{k}</small>
                    <strong>{v}</strong>
                    <small>{more}</small>
                  </div>
                ))}
              </div>
              <div className={s.two}>
                <div className={s.col}>
                  <Card>
                    <LineChart
                      title="Cost per day (USD)"
                      summary={`${usd(u.total_nano, 2)} in ${days} days. The most on ${dayText(most.day)}: ${usd(most.cost_nano, 2)}.`}
                      points={u.days.map((d, i) => ({
                        label:
                          i === u.days.length - 1
                            ? 'Today'
                            : days === '7'
                              ? shortWeekday(d.day)
                              : dayText(d.day).split(' ').slice(1).join(' '),
                        name: dayText(d.day),
                        value: d.cost_nano,
                      }))}
                      format={(n) => usd(n, 2)}
                    />
                  </Card>
                  <Card>
                    <Bars
                      title="By assistant"
                      points={u.by_assistant.map((g) => ({
                        label: g.name,
                        value: g.cost_nano,
                        name: `${g.calls} calls`,
                      }))}
                      format={(n) => usd(n, 2)}
                    />
                  </Card>
                  <Card>
                    <Bars
                      title="By model"
                      points={u.by_model.map((g) => ({
                        label: g.name,
                        value: g.cost_nano,
                        name: `${g.calls} calls`,
                      }))}
                      format={(n) => usd(n, 2)}
                    />
                  </Card>
                </div>
                <Messages />
              </div>
            </>
          );
        }}
      </Loaded>
    </div>
  );
}
