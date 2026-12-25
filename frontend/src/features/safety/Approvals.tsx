import { useState } from 'react';
import { Link } from 'react-router';
import { asProblem } from '@/api/http';
import { whenWords } from '@/lib/datetime';
import { useNow, useZone } from '@/lib/hooks';
import { saveFile } from '@/lib/save';
import { useToast } from '@/store';
import { Icon } from '@/ui/Icon';
import { Badge, Button, Card, IconButton, kit, Notice, PageHead, Switch, type Tone } from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import { ApprovalDialog } from './ApprovalDialog';
import {
  useApprovals, useClearPlannedMutation, useDryRunMutation, useRunPlannedMutation, type Approval, type Approvals as Data,
} from './api'; // prettier-ignore
import s from './safety.module.scss';

const past: Record<Approval['status'], [Tone, string]> = {
  waiting: ['ask', 'Waiting'],
  approved: ['info', 'Approved by you'],
  denied: ['idle', 'Denied by you'],
  expired: ['idle', 'Expired, not done'],
  cancelled: ['idle', 'Taken back'],
  would: ['ai', 'Dry run only'],
};

function Waiting({ items }: { items: Approval[] }) {
  const [open, setOpen] = useState<Approval | null>(null);
  const now = useNow();
  if (!items.length)
    return (
      <StatePanel
        art="success"
        title="Nothing waits for you"
        text="Lumi asks here before it sends or deletes something."
      />
    );
  return (
    <div className={kit.rows}>
      {items.map((a) => {
        const left = Math.max(0, Math.ceil((Date.parse(a.expires_at) - now) / 60_000));
        return (
          <div key={a.id}>
            <Icon name={a.icon} />
            <div className={kit.main}>
              <strong>{a.title}</strong>
              <small>
                {a.who} · {a.rule} · expires in {left <= 1 ? 'less than a minute' : `${left} min`}
              </small>
            </div>
            <Button size="sm" variant="primary" aria-label={`Review: ${a.title}`} onClick={() => setOpen(a)}>
              Review
            </Button>
          </div>
        );
      })}
      {open && <ApprovalDialog a={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function DryRun({ data }: { data: Data }) {
  const [turn] = useDryRunMutation();
  const [run, running] = useRunPlannedMutation();
  const [clear] = useClearPlannedMutation();
  const toast = useToast();
  const forReal = async (ids: number[]) => {
    const r = await run(ids);
    if (r.error) return toast('bad', `${asProblem(r.error).message} ${asProblem(r.error).hint}`);
    const bad = r.data.results.filter((x) => !x.ok);
    if (bad.length) toast('warn', `${ids.length - bad.length} done, ${bad.length} not done. ${bad[0]!.text}`);
    else toast('ok', ids.length === 1 ? 'Done for real' : `${ids.length} actions done for real`);
  };
  return (
    <Card
      title="Dry run"
      actions={
        <Switch
          label="Dry run"
          on={data.dry_run}
          onChange={async (on) => {
            const r = await turn(on);
            if (r.error) toast('bad', asProblem(r.error).message);
          }}
        />
      }
    >
      <span className={s.muted}>
        {data.dry_run
          ? 'On. Assistants only list what they would do.'
          : 'Off. Turn it on to see what assistants would do, without any change.'}
      </span>
      {data.planned.length > 0 && (
        <>
          <Notice tone="ai" icon="eye" boxed>
            <strong>What Lumi would do.</strong> Nothing was changed.
          </Notice>
          <div className={kit.rows}>
            {data.planned.map((p) => (
              <div key={p.id}>
                <Icon name={p.icon} />
                <div className={kit.main}>
                  <strong>{p.title}</strong>
                  <small>
                    {p.who}
                    {p.note && ` · ${p.note}`}
                  </small>
                </div>
                <Badge tone="ai">Would do</Badge>
                <IconButton
                  label={`Run only this: ${p.title}`}
                  icon="play"
                  disabled={data.dry_run || running.isLoading}
                  onClick={() => void forReal([p.id])}
                />
              </div>
            ))}
          </div>
          <div className={s.actions}>
            <Button
              variant="primary"
              disabled={data.dry_run}
              loading={running.isLoading && 'Running'}
              onClick={() => void forReal(data.planned.map((p) => p.id))}
            >
              Run it for real
            </Button>
            <Button variant="ghost" onClick={() => void clear()}>
              Clear the list
            </Button>
          </div>
          {data.dry_run && <span className={s.muted}>Turn dry run off first to run these for real.</span>}
        </>
      )}
    </Card>
  );
}

export default function Approvals() {
  const query = useApprovals();
  const zone = useZone();
  const toast = useToast();
  const get = async (name: string) => {
    try {
      await saveFile(`/outbox/${encodeURIComponent(name)}`, name);
    } catch (e) {
      toast('bad', asProblem(e).message);
    }
  };
  return (
    <div className={s.col}>
      <PageHead title="Approvals" sub="Risky actions wait for your yes. No answer counts as a no." />
      <Loaded query={query} what="the approvals" rows={5}>
        {(data) => (
          <div className={s.even}>
            <div className={s.col}>
              <Card title="Waiting for you">
                <Waiting items={data.waiting} />
              </Card>
              {data.past.length > 0 && (
                <Card title="Answered">
                  <div className={kit.rows}>
                    {data.past.slice(0, 20).map((a) => (
                      <div key={a.id}>
                        <Icon name={a.icon} />
                        <div className={kit.main}>
                          <strong>{a.title}</strong>
                          <small>
                            {a.who} · {whenWords(a.decided_at ?? a.expires_at, zone)}
                            {a.link && (
                              <>
                                {' '}
                                · <Link to={a.link}>Open chat</Link>
                              </>
                            )}
                          </small>
                        </div>
                        <Badge tone={past[a.status][0]}>{past[a.status][1]}</Badge>
                      </div>
                    ))}
                  </div>
                </Card>
              )}
            </div>
            <div className={s.col}>
              <DryRun data={data} />
              <Card title="Outbox">
                <span className={s.muted}>
                  Lumi has no mail account. What you approve for sending lies here as a file. Open it with
                  your mail program and send it from there.
                </span>
                {data.outbox.length > 0 && (
                  <div className={kit.rows}>
                    {data.outbox.map((f) => (
                      <div key={f.name}>
                        <Icon name="send" />
                        <div className={kit.main}>
                          <strong>{f.name}</strong>
                          <small>{whenWords(f.at, zone)}</small>
                        </div>
                        <IconButton
                          label={`Download ${f.name}`}
                          icon="download"
                          onClick={() => void get(f.name)}
                        />
                      </div>
                    ))}
                  </div>
                )}
                <code className={s.path}>{data.folder}</code>
              </Card>
            </div>
          </div>
        )}
      </Loaded>
    </div>
  );
}
