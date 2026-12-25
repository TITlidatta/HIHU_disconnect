import { useEffect, useState } from 'react';
import { asProblem } from '@/api/http';
import { useNow } from '@/lib/hooks';
import { useToast } from '@/store';
import { Dialog } from '@/ui/Dialog';
import { Avatar, Badge, Button, LinkButton } from '@/ui/kit';
import { useAnswerMutation, useApprovals, type Approval } from './api';
import s from './safety.module.scss';

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** Shows exactly what will happen. The keyboard starts on Deny, and closing it decides nothing. */
export function ApprovalDialog({ a, onClose }: { a: Approval; onClose: () => void }) {
  const [answer, answering] = useAnswerMutation();
  const toast = useToast();
  const now = useNow();
  const left = Math.max(0, Math.ceil((Date.parse(a.expires_at) - now) / 1000));
  const over = left === 0;
  const people = a.lines.length > 0 && a.lines.every(([, v]) => v === a.lines[0]![1]) && a.icon === 'send';
  // A question the user wrote as a step of a workflow. It changes nothing itself, so there is no dry run of it.
  const ownStep = a.rule === 'Workflow';
  const decide = async (approve: boolean, dry = false) => {
    const r = await answer({ id: a.id, approve, dry });
    if (r.error) toast('bad', `${asProblem(r.error).message} ${asProblem(r.error).hint}`);
    onClose();
  };
  return (
    <Dialog
      title={ownStep ? a.title : `Lumi wants to ${a.title.charAt(0).toLowerCase()}${a.title.slice(1)}`}
      sub={
        <>
          {a.who}
          {a.asked && ` · you asked: “${a.asked}”`}
        </>
      }
      icon="shield-alert"
      tone="ask"
      aside={<Badge tone={left < 60 ? 'bad' : 'ask'}>{over ? 'Expired' : `Expires in ${clock(left)}`}</Badge>}
      onClose={onClose}
      footer={
        over ? (
          <Button data-autofocus onClick={onClose}>
            Close
          </Button>
        ) : (
          <>
            <span className={s.push}>
              {!ownStep && (
                <LinkButton disabled={answering.isLoading} onClick={() => void decide(false, true)}>
                  Preview as a dry run
                </LinkButton>
              )}
            </span>
            <Button
              variant="danger"
              data-autofocus
              disabled={answering.isLoading}
              onClick={() => void decide(false)}
            >
              Deny
            </Button>
            <Button
              variant="primary"
              icon="check"
              loading={answering.isLoading && 'Sending'}
              onClick={() => void decide(true)}
            >
              Approve this time
            </Button>
          </>
        )
      }
    >
      <span className="sr-only" role="status">
        {over ? 'The request expired' : left <= 60 ? 'Less than one minute left' : ''}
      </span>
      {a.lines.length > 0 && (
        <dl className={s.lines}>
          {a.lines.map(([k, v], i) => (
            <div key={i}>
              <dt>
                {people && <Avatar name={k} />} {k}
              </dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className={s.why}>
        <div>
          <strong>Rule that asked:</strong> {a.rule} · {a.rule_words}
        </div>
        <div>
          <strong>Risk:</strong> {a.risk_words}{' '}
          <Badge tone={a.risk === 'High' ? 'bad' : a.risk === 'Medium' ? 'ask' : 'idle'}>{a.risk}</Badge>
        </div>
      </div>
      {over && <p>No answer in time counts as Deny. Nothing was done.</p>}
    </Dialog>
  );
}

/** Opens on every screen when something waits. A request put aside stays on the Approvals page. */
export default function ApprovalPopup() {
  const waiting = useApprovals().data?.waiting;
  const [open, setOpen] = useState<Approval | null>(null);
  const [aside, setAside] = useState<string[]>([]);
  useEffect(() => {
    if (!waiting) return;
    // Answered in another tab: close it here too. Run out of time: keep it, so the user sees why.
    if (open && !waiting.some((a) => a.id === open.id) && Date.parse(open.expires_at) > Date.now()) {
      setOpen(null);
      return;
    }
    if (!open) setOpen(waiting.find((a) => !aside.includes(a.id)) ?? null);
  }, [waiting, open, aside]);
  if (!open) return null;
  return (
    <ApprovalDialog
      key={open.id}
      a={open}
      onClose={() => {
        setAside((x) => [...x, open.id]);
        setOpen(null);
      }}
    />
  );
}
