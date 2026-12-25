import { useState } from 'react';
import { Link } from 'react-router';
import { asProblem } from '@/api/http';
import { Uploads } from '@/features/uploads/Uploads';
import { timeOf, whenWords, zoneName } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { seconds } from '@/lib/money';
import { useToast } from '@/store';
import { Icon } from '@/ui/Icon';
import { Badge, Button, Card, IconButton, kit, Notice, PageHead, Switch } from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import {
  useDeleteReminderMutation,
  useRemindersQuery,
  useRunBriefingMutation,
  useSwitchBriefingMutation,
  type Briefing,
  type Reminder,
} from './api';
import { JobsSwitch } from './Jobs';
import s from './jobs.module.scss';
import { missedWords, ReminderDialog } from './ReminderDialog';

function DailyBriefing({ b }: { b: Briefing }) {
  const zone = useZone();
  const toast = useToast();
  const [flip] = useSwitchBriefingMutation();
  const [run] = useRunBriefingMutation();
  const go = async (p: Promise<{ error?: unknown }>, text: string) => {
    const r = await p;
    if (r.error) toast('bad', asProblem(r.error).message);
    else toast('ok', text);
  };
  const body = b.last?.body;
  return (
    <Card
      title="Daily briefing"
      actions={
        <Switch
          on={b.on}
          label="Daily briefing"
          onChange={(on) => void go(flip(on), on ? 'The briefing is on' : 'The briefing is off')}
        />
      }
    >
      <div className={s.brief}>
        <p>
          Every day at{' '}
          <strong>
            {b.time} {zoneName(zone)}
          </strong>
          . {b.last ? `Last run: ${whenWords(b.last.at, zone)} (took ${seconds(b.last.ms)}). ` : ''}
          If the computer was off, it runs late, but only until {b.until}.
        </p>
        {b.missed && (
          <Notice tone="warn" icon="triangle-alert">
            <strong>Missed while off:</strong> {b.missed}
          </Notice>
        )}
        {body && (
          <>
            <h3>Events</h3>
            {body.events.length ? (
              <ul>
                {body.events.map((e) => (
                  <li key={e.id + e.day}>
                    {e.all_day ? 'All day' : timeOf(e.start, zone)}{' '}
                    <Link to={`/calendar/day?d=${e.day}&e=${e.id}%7C${e.day}`}>{e.title}</Link>
                    {e.clashes.length > 0 && ` (clashes with ${e.clashes.join(', ')})`}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No events.</p>
            )}
            <h3>Due and late tasks</h3>
            {body.due.length + body.late.length ? (
              <ul>
                {[...body.late, ...body.due].map((t) => (
                  <li key={t.id}>
                    <Link to={`/tasks/${t.id}`}>{t.title}</Link>{' '}
                    {body.late.includes(t) && <Badge tone="bad">Late</Badge>}
                  </li>
                ))}
              </ul>
            ) : (
              <p>Nothing is due.</p>
            )}
          </>
        )}
        <div className={kit.actions}>
          <Button size="sm" icon="play" onClick={() => void go(run(), 'The briefing is on its way')}>
            Run now
          </Button>
        </div>
      </div>
    </Card>
  );
}

export default function Schedule() {
  const query = useRemindersQuery(undefined, { pollingInterval: 15_000 });
  const zone = useZone();
  const toast = useToast();
  const [remove] = useDeleteReminderMutation();
  const [editing, setEditing] = useState<Reminder | 'new' | null>(null);
  const drop = async (r: Reminder) => {
    const x = await remove(r.id);
    if (x.error) toast('bad', asProblem(x.error).message);
    else toast('ok', 'Reminder deleted');
  };
  return (
    <div className={s.col}>
      <PageHead
        title="Reminders, briefing & uploads"
        sub="Work that runs on a schedule, and files on their way in"
      >
        <JobsSwitch at="schedule" />
      </PageHead>
      <div className={s.schedule}>
        <div className={s.col}>
          <Loaded query={query} what="reminders" rows={5}>
            {({ items, briefing }) => (
              <>
                <Card
                  title="Reminders"
                  actions={
                    <Button icon="plus" onClick={() => setEditing('new')}>
                      New reminder
                    </Button>
                  }
                >
                  {items.length === 0 ? (
                    <StatePanel
                      art="list"
                      title="No reminders"
                      text="Lumi can remind you once or again and again."
                    />
                  ) : (
                    <div className={kit.rows}>
                      {items.map((r) => (
                        <div key={r.id}>
                          <Icon name="bell-ring" />
                          <div className={kit.main}>
                            <strong>{r.title}</strong>
                            <small>
                              {r.next_at ? whenWords(r.next_at, zone) : 'Done'} · {r.words}
                              {r.last_note && ` · ${r.last_note}`}
                            </small>
                          </div>
                          <Badge tone="outline">{missedWords[r.missed]}</Badge>
                          <IconButton label={`Edit ${r.title}`} icon="pencil" onClick={() => setEditing(r)} />
                          <IconButton
                            label={`Delete ${r.title}`}
                            icon="trash-2"
                            onClick={() => void drop(r)}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
                <DailyBriefing b={briefing} />
              </>
            )}
          </Loaded>
        </div>
        <Uploads />
      </div>
      {editing && (
        <ReminderDialog reminder={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}
