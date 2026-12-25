import { useState } from 'react';
import { useNavigate } from 'react-router';
import { asProblem } from '@/api/http';
import { useAddChatMutation, useAssistantsQuery, type Assistant } from '@/features/chat/api';
import { useToast } from '@/store';
import { Icon, type IconName } from '@/ui/Icon';
import { Badge, Button, Card, IconButton, kit, Notice, PageHead, Switch } from '@/ui/kit';
import { Loaded } from '@/ui/states';
import { PluginDialog, ServerDialog } from './AddDialogs';
import { AssistantDialog } from './AssistantDialog';
import { AssistantTabs } from './AssistantTabs';
import {
  useEditServerMutation, usePluginsQuery, useRefreshServerMutation, useRemovePluginMutation, useRemoveServerMutation, useServersQuery,
  useSwitchPluginMutation, type Server,
} from './toolsApi'; // prettier-ignore
import s from './assistants.module.scss';

const screens: { to: string; icon: IconName; name: string; text: string }[] = [
  {
    to: '/assistants/meetings',
    icon: 'users',
    name: 'Meeting notes',
    text: 'Turns a transcript into a summary, decisions and tasks',
  },
  {
    to: '/assistants/present',
    icon: 'presentation',
    name: 'Presentation & email',
    text: 'Slides and drafts. It cannot send anything',
  },
  {
    to: '/documents/ask',
    icon: 'book-open',
    name: 'Documents',
    text: 'Answers from your files with the exact passage',
  },
];

function Row({ a, onEdit }: { a: Assistant; onEdit: () => void }) {
  const [create, creating] = useAddChatMutation();
  const navigate = useNavigate();
  const toast = useToast();
  const talk = async () => {
    const r = await create(a.id);
    if (r.error) return toast('bad', asProblem(r.error).message);
    void navigate(`/chat/${r.data.id}`);
  };
  const rights = a.permissions.map((p) => (
    <Badge key={p} tone="outline">
      {p}
    </Badge>
  ));
  return (
    <div>
      <Icon name={a.icon} />
      <div className={kit.main}>
        <strong>{a.name}</strong>
        <small>{a.description || `${a.tools.length} tools`}</small>
        {a.permissions.length > 1 && <span className={s.under}>{rights}</span>}
      </div>
      <span className={s.badges}>
        {a.permissions.length === 1 && rights}
        <Badge tone={a.enabled ? 'ok' : 'idle'}>{a.enabled ? 'On' : 'Off'}</Badge>
      </span>
      <Button
        size="sm"
        icon="message-square"
        disabled={!a.enabled || creating.isLoading}
        aria-label={`Chat with ${a.name}`}
        onClick={() => void talk()}
      >
        Chat
      </Button>
      <IconButton label={`Edit ${a.name}`} icon="pencil" onClick={onEdit} />
    </div>
  );
}

function Plugins() {
  const query = usePluginsQuery();
  const [turn] = useSwitchPluginMutation();
  const [remove] = useRemovePluginMutation();
  const toast = useToast();
  return (
    <Loaded query={query} what="the plug-ins" rows={1}>
      {({ items }) =>
        items.length > 0 && (
          <div className={kit.rows}>
            {items.map((p) => (
              <div key={p.id}>
                <Icon name="puzzle" />
                <div className={kit.main}>
                  <strong>{p.name}</strong>
                  <small>
                    Plug-in {p.version} · runs in {p.folder}
                  </small>
                </div>
                <span className={s.badges}>
                  {p.blocked_by ? (
                    <Badge tone="bad">Blocked by rule {p.blocked_by}</Badge>
                  ) : (
                    <Badge tone="outline">
                      {p.tools.every((t) => t.kind === 'read') ? 'Read only' : 'Changes its own data'} · no
                      network
                    </Badge>
                  )}
                </span>
                <Switch
                  label={`Use ${p.name}`}
                  on={p.enabled}
                  onChange={async (enabled) => {
                    const r = await turn({ id: p.id, enabled });
                    if (r.error) toast('bad', asProblem(r.error).message);
                  }}
                />
                <IconButton label={`Remove ${p.name}`} icon="trash-2" onClick={() => void remove(p.id)} />
              </div>
            ))}
          </div>
        )
      }
    </Loaded>
  );
}

function ServerRow({ x }: { x: Server }) {
  const [edit] = useEditServerMutation();
  const [refresh, reading] = useRefreshServerMutation();
  const [remove] = useRemoveServerMutation();
  const toast = useToast();
  return (
    <div>
      <Icon name="webhook" />
      <div className={kit.main}>
        <strong>{x.name}</strong>
        <small>
          MCP server · {x.usable} of {x.tools.length} {x.tools.length === 1 ? 'tool' : 'tools'} in use
          {x.remote && ' · outside your computer'}
        </small>
        {x.error && <small role="alert">{x.error}</small>}
      </div>
      {x.blocked_by ? (
        <Badge tone="bad">Blocked by rule {x.blocked_by}</Badge>
      ) : (
        <button
          type="button"
          className={s.mode}
          title="Click to change"
          aria-label={`${x.name}: ${x.mode === 'read' ? 'read only' : 'asks first'}. Change`}
          onClick={() =>
            void edit({ id: x.id, enabled: x.enabled, mode: x.mode === 'read' ? 'ask' : 'read' })
          }
        >
          <Badge tone={x.mode === 'read' ? 'ok' : 'ask'}>
            {x.mode === 'read' ? 'Read only' : 'Ask first'}
          </Badge>
        </button>
      )}
      <Switch
        label={`Use ${x.name}`}
        on={x.enabled}
        onChange={async (enabled) => {
          const r = await edit({ id: x.id, mode: x.mode, enabled });
          if (r.error) toast('bad', asProblem(r.error).message);
        }}
      />
      <IconButton
        label={`Read the tools of ${x.name} again`}
        icon="refresh-cw"
        disabled={reading.isLoading}
        onClick={() => void refresh(x.id)}
      />
      <IconButton label={`Disconnect ${x.name}`} icon="trash-2" onClick={() => void remove(x.id)} />
    </div>
  );
}

export default function Assistants() {
  const query = useAssistantsQuery();
  const servers = useServersQuery();
  const navigate = useNavigate();
  const [open, setOpen] = useState<Assistant | 'new' | 'plugin' | 'server' | null>(null);
  return (
    <div className={s.col}>
      <PageHead title="Assistants, plug-ins & tools" sub="Make Lumi do more, within your rules">
        <Button icon="route" onClick={() => void navigate('/ask')}>
          Ask box
        </Button>
        <Button icon="puzzle" onClick={() => setOpen('plugin')}>
          Add plug-in
        </Button>
        <Button variant="primary" icon="plus" onClick={() => setOpen('new')}>
          New assistant
        </Button>
      </PageHead>
      <AssistantTabs at="all" />
      <div className={s.two} data-even="true">
        <div className={s.col}>
          <Loaded query={query} what="the assistants">
            {({ items }) => {
              const own = items.filter((a) => !a.builtin);
              const row = (a: Assistant) => <Row key={a.id} a={a} onEdit={() => setOpen(a)} />;
              return (
                <>
                  <Card title="Your assistants">
                    {own.length > 0 && <div className={kit.rows}>{own.map(row)}</div>}
                    <Plugins />
                    {own.length === 0 && (
                      <span className={s.muted}>
                        None yet. Create one with its own job, for example a weekly planner that only sees
                        your calendar and tasks.
                      </span>
                    )}
                    <Notice tone="idle" icon="shield-check" boxed>
                      Plug-ins run only inside their own folder. The personal assistant can use every plug-in
                      and outside tool that is on. Rules from the Rules screen apply to all of them.
                    </Notice>
                  </Card>
                  <Card title="Part of Lumi">
                    <div className={kit.rows}>
                      {items.filter((a) => a.builtin).map(row)}
                      {screens.map((x) => (
                        <div key={x.name}>
                          <Icon name={x.icon} />
                          <div className={kit.main}>
                            <strong>{x.name}</strong>
                            <small>{x.text}</small>
                          </div>
                          <Button
                            size="sm"
                            icon="arrow-right"
                            aria-label={`Open ${x.name}`}
                            onClick={() => void navigate(x.to)}
                          >
                            Open
                          </Button>
                        </div>
                      ))}
                    </div>
                  </Card>
                </>
              );
            }}
          </Loaded>
        </div>
        <Card
          title="Outside tools (MCP)"
          actions={
            <Button size="sm" icon="plug" onClick={() => setOpen('server')}>
              Connect
            </Button>
          }
        >
          <Loaded query={servers} what="the outside tools" rows={2}>
            {({ items }) =>
              items.length ? (
                <div className={kit.rows}>
                  {items.map((x) => (
                    <ServerRow key={x.id} x={x} />
                  ))}
                </div>
              ) : (
                <span className={s.muted}>
                  Nothing connected. Connect a program or server that speaks MCP, such as a company wiki.
                </span>
              )
            }
          </Loaded>
        </Card>
      </div>
      {open === 'plugin' && <PluginDialog onClose={() => setOpen(null)} />}
      {open === 'server' && <ServerDialog onClose={() => setOpen(null)} />}
      {(open === 'new' || (open && typeof open === 'object')) && (
        <AssistantDialog a={open === 'new' ? null : open} onClose={() => setOpen(null)} />
      )}
    </div>
  );
}
