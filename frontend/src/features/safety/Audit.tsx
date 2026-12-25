import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { asProblem } from '@/api/http';
import { dayAndMonth, dayOf, timeOf, today } from '@/lib/datetime';
import { useDebounced, useStale, useZone } from '@/lib/hooks';
import { saveFile } from '@/lib/save';
import { useToast } from '@/store';
import { Icon } from '@/ui/Icon';
import { Badge, Button, kit, Notice, PageHead, SearchBox, Select } from '@/ui/kit';
import { Loaded, StaleStrip, StatePanel } from '@/ui/states';
import { WindowedList, type PageProps } from '@/ui/WindowedList';
import { auditTone, useAuditQuery, useVerifyMutation, type AuditFilter } from './api';
import { SafetyTabs } from './SafetyTabs';
import s from './safety.module.scss';

const SIZE = 100;
const seconds = new Intl.DateTimeFormat('en-GB', { second: '2-digit' });

function Rows({ page, from, to, rowProps, filter }: PageProps & { filter: AuditFilter }) {
  const { data } = useAuditQuery({ ...filter, page, size: SIZE });
  const zone = useZone();
  return Array.from({ length: to - from }, (_, k) => {
    const e = data?.items[from + k];
    if (!e) return <div key={from + k} {...rowProps(from + k)} className={s.entry} />;
    const day = dayOf(e.at, zone);
    const second = seconds.format(new Date(e.at)).padStart(2, '0');
    return (
      <div key={from + k} {...rowProps(from + k)} className={s.entry}>
        <span role="gridcell" className={s.mono}>
          {day !== today(zone) && `${dayAndMonth(day)} `}
          {timeOf(e.at, zone)}:{second}
        </span>
        <span role="gridcell">{e.who}</span>
        <span role="gridcell" className={s.what} title={e.detail ? `${e.what}\n${e.detail}` : e.what}>
          <strong>{e.what}</strong>
          {e.detail && <small>{e.detail}</small>}
        </span>
        <span role="gridcell">
          <Badge tone={auditTone(e.decision)}>{e.decision}</Badge>
        </span>
        <span role="gridcell">{e.rule}</span>
        <span role="gridcell">
          {e.link && (
            <Link to={e.link} aria-label={`Open: ${e.what}`} title="Open">
              <Icon name="link" size={15} />
            </Link>
          )}
        </span>
      </div>
    );
  });
}

export default function Audit() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const [typed, setTyped] = useState(get('q'));
  const q = useDebounced(typed);
  const filter: AuditFilter = {
    q,
    who: get('who'),
    decision: get('decision'),
    period: get('period') || 'all',
  };
  const put = (k: string, v: string) =>
    setParams(
      (p) => {
        if (v) p.set(k, v);
        else p.delete(k);
        return p;
      },
      { replace: true },
    );
  useEffect(() => {
    put('q', q);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new search changes the address
  }, [q]);
  const query = useAuditQuery({ ...filter, page: 1, size: SIZE });
  const stale = useStale('audit', query.data?.revision, query.isFetching);
  const [verify, checking] = useVerifyMutation();
  const toast = useToast();
  const filtered = Boolean(filter.q || filter.who || filter.decision || filter.period !== 'all');
  const clear = () => {
    setTyped('');
    setParams({}, { replace: true });
  };
  const all = (label: string, items: string[] = [], now: string) => [
    { value: '', label },
    ...[...new Set([...items, ...(now ? [now] : [])])].map((v) => ({ value: v, label: v })),
  ];
  return (
    <div className={s.col}>
      <PageHead title="Audit log" sub="Everything the assistants did, and why it was allowed">
        <SafetyTabs at="audit" />
        <Button
          variant="primary"
          icon="shield-check"
          loading={checking.isLoading && 'Checking'}
          onClick={async () => {
            const r = await verify();
            if (r.error) toast('bad', asProblem(r.error).message);
          }}
        >
          Verify log
        </Button>
        <Button
          icon="download"
          onClick={() =>
            void saveFile('/audit/export', 'lumi-audit.csv').catch((e: unknown) =>
              toast('bad', asProblem(e).message),
            )
          }
        >
          Export
        </Button>
      </PageHead>
      <div role="status">
        {checking.data && (
          <Notice
            tone={checking.data.ok ? 'ok' : 'bad'}
            icon={checking.data.ok ? 'badge-check' : 'shield-alert'}
            boxed
          >
            <strong>{checking.data.ok ? 'Verified' : 'Problem found'}</strong>
            <br />
            {checking.data.message}
            {!checking.data.ok && ' Entries before it are fine. Later ones cannot be trusted.'}
          </Notice>
        )}
      </div>
      <div className={s.filters}>
        <SearchBox label="Search the log" value={typed} onChange={setTyped} />
        <Select
          label="Who"
          prefix="Who"
          value={filter.who}
          options={all('All', query.data?.people, filter.who)}
          onChange={(v) => put('who', v)}
        />
        <Select
          label="Decision"
          prefix="Decision"
          value={filter.decision}
          options={all('All', query.data?.decisions, filter.decision)}
          onChange={(v) => put('decision', v)}
        />
        <Select
          label="Period"
          value={filter.period}
          options={[
            { value: 'all', label: 'All time' },
            { value: 'today', label: 'Today' },
            { value: 'week', label: 'Last 7 days' },
            { value: 'month', label: 'Last 30 days' },
          ]}
          onChange={(v) => put('period', v === 'all' ? '' : v)}
        />
      </div>
      {stale && <StaleStrip onRefresh={() => void query.refetch()} />}
      <Loaded query={query} what="the audit log" rows={8}>
        {(data) =>
          data.total === 0 ? (
            <div className={kit.card}>
              <StatePanel
                art={filtered ? 'search' : 'list'}
                title={filtered ? 'No entry fits' : 'Nothing happened yet'}
                text={
                  filtered ? 'Try fewer filters.' : 'Every action of an assistant will be written down here.'
                }
              >
                {filtered && <Button onClick={clear}>Clear filters</Button>}
              </StatePanel>
            </div>
          ) : (
            <div className={kit.tableWrap}>
              <div className={s.log}>
                <div className={s.logHead} aria-hidden="true">
                  {['Time', 'Who', 'What', 'Decision', 'Rule', ''].map((h) => (
                    <span key={h}>{h}</span>
                  ))}
                </div>
                <WindowedList
                  key={JSON.stringify(filter)}
                  label="Audit log"
                  total={data.total}
                  rowHeight={52}
                  pageSize={SIZE}
                  height="calc(100vh - 330px)"
                  Page={(p) => <Rows {...p} filter={filter} />}
                />
              </div>
            </div>
          )
        }
      </Loaded>
      {query.data && query.data.total > 0 && (
        <span className={s.muted}>
          {query.data.total.toLocaleString()} of {query.data.all.toLocaleString()} entries · the list loads
          more as you scroll
        </span>
      )}
    </div>
  );
}
