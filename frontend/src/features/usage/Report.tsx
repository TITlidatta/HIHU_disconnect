import { useState } from 'react';
import { Link } from 'react-router';
import { asProblem } from '@/api/http';
import { useSaveSettingsMutation } from '@/api/system';
import { runWords, stepWords } from '@/features/runs/api';
import { dayText, daysBetween, whenWords } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { seconds, usd } from '@/lib/money';
import { useToast } from '@/store';
import { Icon } from '@/ui/Icon';
import { Badge, Button, Card, Field, kit, Notice, PageHead } from '@/ui/kit';
import { Loaded } from '@/ui/states';
import { useLookupQuery, useReportQuery, type ReportData } from './api';
import { ForecastChart } from './ForecastChart';
import { UsageTabs } from './UsageTabs';
import s from './usage.module.scss';

const whole = (n: number) => usd(n, n < 10e9 ? 2 : 0);
/** In how many of ten likely outcomes the month stays within the budget. */
export function within(outcomes: number[], budget: number) {
  return outcomes.filter((x) => x <= budget).length / outcomes.length;
}
export function chance(share: number) {
  if (share <= 0.02) return 'in almost no likely outcome';
  if (share >= 0.98) return 'in nearly all likely outcomes';
  const ten = Math.min(9, Math.max(1, Math.round(share * 10)));
  return `in ${ten} of 10 likely outcomes`;
}

function WhatIf({ d }: { d: ReportData }) {
  const out = d.outcomes!;
  const max = Math.max(1, Math.ceil((Math.max(out.at(-1)!, d.budget_nano) * 1.3) / 1e9));
  const step = max > 200 ? 5 : max > 20 ? 1 : 0.5;
  const [budget, setBudget] = useState(d.budget_nano / 1e9);
  const [save, saving] = useSaveSettingsMutation();
  const toast = useToast();
  const share = within(out, budget * 1e9);
  const tone = share >= 0.8 ? 'ok' : share >= 0.4 ? 'warn' : 'bad';
  // Say what will most likely happen, never “stay within budget” in bold when that is unlikely.
  const likely = share >= 0.5 ? 'stay within budget' : 'go over budget';
  return (
    <Card title="What if my budget were…">
      <strong className={s.big}>${budget}</strong>
      <input
        type="range"
        className={s.slider}
        aria-label="Monthly budget in dollars"
        aria-valuetext={`$${budget}: you ${likely} ${chance(share >= 0.5 ? share : 1 - share)}`}
        min={0}
        max={max}
        step={step}
        value={budget}
        onChange={(e) => setBudget(Number(e.target.value))}
      />
      <Notice tone={tone} icon={tone === 'ok' ? 'circle-check' : 'triangle-alert'} boxed>
        At ${budget} you would <strong>{likely}</strong> {chance(share >= 0.5 ? share : 1 - share)}.
      </Notice>
      {budget * 1e9 !== d.budget_nano && budget >= 0.5 && (
        <Button
          size="sm"
          loading={saving.isLoading && 'Saving'}
          onClick={async () => {
            const r = await save({ monthly_budget: String(budget) });
            if (r.error)
              return toast(
                'bad',
                Object.values(asProblem(r.error).fields ?? {})[0] ?? asProblem(r.error).message,
              );
            toast('ok', `The monthly budget is now $${budget}`);
          }}
        >
          Make ${budget} my budget
        </Button>
      )}
    </Card>
  );
}

function Lookup() {
  const [text, setText] = useState('');
  const [id, setId] = useState('');
  const query = useLookupQuery(id, { skip: !id });
  const zone = useZone();
  const r = query.isError ? undefined : query.currentData;
  const problem = query.error ? asProblem(query.error) : null;
  return (
    <Card title="Find a run by id">
      <form
        className={s.find}
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim() === id) void query.refetch();
          else setId(text.trim());
        }}
      >
        <Field
          label="Run id"
          hideLabel
          icon="search"
          error={problem ? `${problem.message} ${problem.hint}` : undefined}
        >
          {(p) => (
            <input {...p} value={text} placeholder="run-812" onChange={(e) => setText(e.target.value)} />
          )}
        </Field>
        <Button type="submit" disabled={!text.trim()} loading={query.isFetching && 'Looking'}>
          Look up
        </Button>
        {r && (
          <span role="status">
            <strong>
              Run {r.id} · {r.assistant || 'Lumi'}
            </strong>{' '}
            · {whenWords(r.started_at, zone)} · {r.steps_total} {r.steps_total === 1 ? 'step' : 'steps'} ·{' '}
            {seconds(r.ms)} · <strong>{usd(r.cost_nano)}</strong>{' '}
            <Badge tone={runWords[r.status][0]}>{runWords[r.status][1]}</Badge>
          </span>
        )}
      </form>
      {r && (
        <>
          <div className={kit.tableWrap}>
            <table className={kit.table}>
              <thead>
                <tr>
                  <th>Step</th>
                  <th>What</th>
                  <th>Result</th>
                  <th>Time</th>
                  <th>Cost</th>
                </tr>
              </thead>
              <tbody>
                {r.steps.map((x) => (
                  <tr key={x.n}>
                    <td>{x.n}</td>
                    <td>
                      <Icon name={x.icon} size={14} /> {x.label}
                    </td>
                    <td>
                      <Badge tone={stepWords[x.status][0]}>{stepWords[x.status][1]}</Badge>
                    </td>
                    <td>{seconds(x.ms)}</td>
                    <td>{x.ai ? usd(x.cost_nano) : 'none'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <span className={s.muted}>
            <Icon name="lock" size={13} /> Private text is hidden here: titles, questions and answers are not
            shown.
            {r.models.length > 0 &&
              ` Model: ${r.models.join(', ')}. ${r.tokens.toLocaleString()} tokens in ${r.calls} calls.`}{' '}
            <Link to={`/runs/${r.id}`}>Open the full run</Link>
          </span>
        </>
      )}
    </Card>
  );
}

export default function Report() {
  const query = useReportQuery();
  return (
    <div className={s.col}>
      <PageHead title="Usage & cost report" sub="Spend so far, and where it is heading">
        <UsageTabs at="report" />
      </PageHead>
      <Loaded query={query} what="the report" rows={6}>
        {(d) => {
          const more = d.month ? d.month.mid - d.budget_nano : 0;
          return (
            <>
              <div className={s.stats}>
                <div>
                  <small>This month so far</small>
                  <strong>{usd(d.so_far_nano, 2)}</strong>
                  <small>
                    {d.known_days} full {d.known_days === 1 ? 'day' : 'days'} to learn from
                  </small>
                </div>
                <div>
                  <small>Forecast month end</small>
                  <strong>{d.month ? whole(d.month.mid) : 'Not known yet'}</strong>
                  <small>
                    {d.month
                      ? `range ${whole(d.month.low)} to ${whole(d.month.high)}`
                      : `needs ${d.needed_days} full days`}
                  </small>
                </div>
                <div>
                  <small>Budget</small>
                  <strong>{whole(d.budget_nano)}</strong>
                  <small>
                    <Link to="/settings">set by you</Link>
                  </small>
                </div>
                <div>
                  <small>Likely overspend</small>
                  <strong>{!d.month ? 'Not known yet' : more > 0 ? whole(more) : 'None'}</strong>
                  <small>
                    {d.over_day
                      ? `used up around ${dayText(d.over_day)}, ${daysBetween(d.over_day, d.month_end)} days early`
                      : d.month
                        ? `about ${whole(-more)} left at the end`
                        : 'comes with the forecast'}
                  </small>
                </div>
              </div>
              <div className={s.report}>
                <Card>
                  <ForecastChart d={d} />
                </Card>
                {d.enough ? (
                  <WhatIf d={d} />
                ) : (
                  <Card title="No forecast yet">
                    <span className={s.muted}>
                      A forecast from {d.known_days === 0 ? 'no' : `only ${d.known_days}`} full{' '}
                      {d.known_days === 1 ? 'day' : 'days'} would be a guess. After {d.needed_days} full days
                      of use it shows up here.
                    </span>
                  </Card>
                )}
              </div>
              {d.quarter && (
                <div className={s.report}>
                  <Card title={`Next quarter: ${d.quarter.name}`}>
                    <p className={s.quarter}>
                      Likely <strong>{whole(d.quarter.low)}</strong> to{' '}
                      <strong>{whole(d.quarter.high)}</strong>, with {whole(d.quarter.mid)} in the middle.
                      That is {d.quarter.days} days at about {usd(d.per_day_nano!, 2)} a day.
                    </p>
                  </Card>
                  <Card title="What this forecast does not know">
                    <ul className={s.unknown}>
                      <li>
                        It only repeats your last {d.known_days} full days
                        {d.weekends_apart
                          ? ', with weekdays and weekends apart'
                          : '. It gets better with more data'}
                        .
                      </li>
                      <li>New workflows, busier weeks, holidays and new prices are not in it.</li>
                      <li>Two of ten outcomes lie outside the range.</li>
                    </ul>
                  </Card>
                </div>
              )}
              <Lookup />
            </>
          );
        }}
      </Loaded>
    </div>
  );
}
