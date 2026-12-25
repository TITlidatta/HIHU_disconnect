import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '@/api/api';
import { asProblem } from '@/api/http';
import { whenWords } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { saveFile } from '@/lib/save';
import { useAppDispatch, useToast } from '@/store';
import { Dialog } from '@/ui/Dialog';
import { Icon, type IconName } from '@/ui/Icon';
import { Badge, Button, Card, Field, IconButton, kit, PageHead, Pagination, Switch } from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import {
  useAlertsQuery, useCountsQuery, useDropPersonMutation, useEraseMutation, usePrivacyQuery, useRevealMutation, useSavePersonMutation, useSeeAlertMutation,
  type Alert, type Hidden, type Person,
} from './api'; // prettier-ignore
import { SafetyTabs } from './SafetyTabs';
import s from './safety.module.scss';

const alertIcon: Record<Alert['kind'], IconName> = {
  spend: 'coins',
  limit: 'coins',
  budget: 'coins',
  files: 'folder-lock',
  injection: 'shield-alert',
};

/** Labels such as [PERSON_1] stand out in what the model saw. */
const Labels = ({ text }: { text: string }) =>
  text.split(/(\[[A-Z]+_\d+\])/).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));

function Left({ item, allowed }: { item: Hidden; allowed: boolean }) {
  const [reveal, state] = useRevealMutation();
  const zone = useZone();
  const n = Object.values(item.counts).reduce((a, b) => a + b, 0);
  return (
    <div className={s.left}>
      <div className={s.line}>
        <small>
          {item.assistant || 'Lumi'} · {whenWords(item.at, zone)}
        </small>
        <Badge tone={n ? 'ok' : 'idle'}>
          {n ? `${n} personal ${n === 1 ? 'detail' : 'details'} hidden` : 'Nothing to hide'}
        </Badge>
      </div>
      <div className={s.sides}>
        <div>
          <h3>Original</h3>
          {!n ? (
            <p>{item.text}</p>
          ) : state.data ? (
            <p>{state.data.text}</p>
          ) : allowed ? (
            <>
              <p className={s.muted}>Hidden here too. Each look is written to the audit log.</p>
              <Button
                size="sm"
                icon="eye"
                loading={state.isLoading && 'Loading'}
                onClick={() => void reveal(item.id)}
              >
                Show
              </Button>
            </>
          ) : (
            <p className={s.muted}>
              Showing it is switched off. <Link to="/settings">Settings</Link>
            </p>
          )}
          {state.error && <p role="alert">{asProblem(state.error).message}</p>}
        </div>
        <div className={s.saw}>
          <h3>The model saw</h3>
          <p>
            <Labels text={item.text} />
          </p>
        </div>
      </div>
    </div>
  );
}

function People({ people }: { people: Person[] }) {
  const [save, saving] = useSavePersonMutation();
  const [drop] = useDropPersonMutation();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const toast = useToast();
  const error = saving.error ? asProblem(saving.error).fields?.['name'] : undefined;
  return (
    <Card title="Names to hide">
      <span className={s.muted}>
        E-mail addresses, phone and card numbers are found by their form. Names are only hidden when they are
        on this list.
      </span>
      {people.length > 0 && (
        <div className={kit.rows}>
          {people.map((p) => (
            <div key={p.id}>
              <Icon name="user" />
              <div className={kit.main}>
                <strong>{p.name}</strong>
                {p.email && <small>{p.email}</small>}
              </div>
              <Switch
                label={`Hide ${p.name}`}
                on={p.hide}
                onChange={async (hide) => {
                  const r = await save({ ...p, hide });
                  if (r.error) toast('bad', asProblem(r.error).message);
                }}
              />
              <IconButton label={`Remove ${p.name}`} icon="trash-2" onClick={() => void drop(p.id)} />
            </div>
          ))}
        </div>
      )}
      <form
        className={s.person}
        onSubmit={async (e) => {
          e.preventDefault();
          if (name.trim().length < 2) return;
          const r = await save({ name, email, hide: true });
          if (r.error) return;
          setName('');
          setEmail('');
        }}
      >
        <Field label="Name" error={error}>
          {(p) => <input {...p} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label="E-mail (optional)">
          {(p) => <input {...p} value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Button type="submit" disabled={name.trim().length < 2}>
          Add
        </Button>
      </form>
    </Card>
  );
}

function Alerts() {
  const query = useAlertsQuery();
  const [see] = useSeeAlertMutation();
  const zone = useZone();
  return (
    <Card title="Alerts">
      <Loaded query={query} what="the alerts" rows={2}>
        {({ items }) =>
          items.length ? (
            <div className={kit.rows}>
              {items.slice(0, 8).map((a) => (
                <div key={a.id} className={a.seen ? s.off : undefined}>
                  <Icon name={alertIcon[a.kind] ?? 'bell'} />
                  <div className={kit.main}>
                    <strong>{a.title}</strong>
                    <small>
                      {a.text} · {whenWords(a.at, zone)}
                    </small>
                  </div>
                  <Link to={a.link} aria-label={`Review: ${a.title}`} onClick={() => void see(a.id)}>
                    Review
                  </Link>
                </div>
              ))}
            </div>
          ) : (
            <span className={s.muted}>
              Nothing unusual. Lumi watches spend, file access and hidden instructions.
            </span>
          )
        }
      </Loaded>
    </Card>
  );
}

function EraseDialog({ onClose }: { onClose: () => void }) {
  const [word, setWord] = useState('');
  const [erase, erasing] = useEraseMutation();
  const { data } = useCountsQuery();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const toast = useToast();
  const list = data
    ? Object.entries(data)
        .filter(([, n]) => n > 0)
        .map(([what, n]) => `${n.toLocaleString()} ${what}`)
        .join(', ')
    : 'all tasks, notes, events, chats, memory and logs';
  const go = async () => {
    const r = await erase(word);
    if (r.error) return;
    onClose();
    void navigate('/chat');
    dispatch(api.util.resetApiState());
    toast('ok', 'All data was erased from Lumi');
  };
  return (
    <Dialog
      title="Erase all your data?"
      icon="trash-2"
      tone="bad"
      sub={`This removes ${list || 'everything Lumi stored'} from this computer. It cannot be undone. The files in your own folders and your settings stay.`}
      onClose={() => !erasing.isLoading && onClose()}
      footer={
        <>
          <Button variant="ghost" disabled={erasing.isLoading} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={word !== 'ERASE'}
            loading={erasing.isLoading && 'Erasing'}
            onClick={() => void go()}
          >
            Erase everything
          </Button>
        </>
      }
    >
      <Field label="Type ERASE to confirm" error={erasing.error && asProblem(erasing.error).message}>
        {(p) => (
          <input
            {...p}
            data-autofocus
            autoComplete="off"
            spellCheck={false}
            value={word}
            onChange={(e) => setWord(e.target.value)}
          />
        )}
      </Field>
    </Dialog>
  );
}

export default function Privacy() {
  const [page, setPage] = useState(1);
  const query = usePrivacyQuery(page);
  const [erasing, setErasing] = useState(false);
  const [packing, setPacking] = useState(false);
  const toast = useToast();
  const take = async () => {
    setPacking(true);
    try {
      await saveFile('/privacy/export', `lumi-${new Date().toISOString().slice(0, 10)}.zip`, 300_000);
    } catch (e) {
      toast('bad', asProblem(e).message);
    }
    setPacking(false);
  };
  return (
    <div className={s.col}>
      <PageHead title="Privacy & control" sub="Hidden details, alerts, and your data">
        <SafetyTabs at="privacy" />
      </PageHead>
      <div className={s.even}>
        <div className={s.col}>
          <Card title="What left your computer">
            <Loaded query={query} what="the privacy log" rows={3}>
              {(data) =>
                data.total ? (
                  <>
                    {data.items.map((i) => (
                      <Left key={i.id} item={i} allowed={data.allow_reveal} />
                    ))}
                    <span className={s.muted}>
                      The same person is always the same label inside one chat. Hidden items are put back in
                      the answer on your screen.
                    </span>
                    {data.total > data.size && (
                      <Pagination page={page} size={data.size} total={data.total} onPage={setPage} />
                    )}
                  </>
                ) : (
                  <StatePanel
                    art="list"
                    title="Nothing has left yet"
                    text="When a message goes to a model, you can see here what it saw."
                  />
                )
              }
            </Loaded>
          </Card>
          <Card title="Take my data with me">
            <span className={s.muted}>
              Download everything Lumi stores as one file. To use it on another computer, start Lumi there
              with <code>python start.py --restore</code> and the file name. The access token and API key are
              not in it.
            </span>
            <div className={s.actions}>
              <Button icon="download" loading={packing && 'Packing'} onClick={() => void take()}>
                Export my data
              </Button>
            </div>
          </Card>
        </div>
        <div className={s.col}>
          <Alerts />
          {query.data && <People people={query.data.people} />}
          <Card title={<span className={s.danger}>Erase my data</span>} className={s.dangerCard}>
            <span className={s.muted}>
              Removes all records, memory, indexes and logs. This cannot be undone.
            </span>
            <div className={s.actions}>
              <Button variant="danger" icon="trash-2" onClick={() => setErasing(true)}>
                Erase everything...
              </Button>
            </div>
          </Card>
        </div>
      </div>
      {erasing && <EraseDialog onClose={() => setErasing(false)} />}
    </div>
  );
}
