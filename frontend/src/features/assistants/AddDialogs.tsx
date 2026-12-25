/* Adding things from outside: first what they may do, then the button. */
import { useState } from 'react';
import { asProblem } from '@/api/http';
import { useToast } from '@/store';
import { Dialog } from '@/ui/Dialog';
import { Badge, Button, Field, LinkButton, Notice } from '@/ui/kit';
import { kindWords } from './AssistantDialog';
import {
  useAddPluginMutation, useAddServerMutation, useCheckPluginMutation, usePluginsQuery, useServersQuery, type Server,
} from './toolsApi'; // prettier-ignore
import s from './assistants.module.scss';

const said = (e: unknown, field: string) => {
  if (!e) return undefined;
  const p = asProblem(e);
  return p.fields?.[field] ?? `${p.message} ${p.hint}`;
};

export function PluginDialog({ onClose }: { onClose: () => void }) {
  const [path, setPath] = useState('');
  const [check, checking] = useCheckPluginMutation();
  const [add, adding] = useAddPluginMutation();
  const examples = usePluginsQuery().data?.examples ?? [];
  const toast = useToast();
  const found = checking.data;
  const change = (v: string) => {
    setPath(v);
    checking.reset();
    adding.reset();
  };
  return (
    <Dialog
      title="Add a plug-in"
      sub="A plug-in is a folder with plugin.json and main.py. Lumi copies it and runs it apart from everything else."
      icon="puzzle"
      tone="ai"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {found ? (
            <Button
              variant="primary"
              loading={adding.isLoading && 'Adding'}
              onClick={async () => {
                const r = await add(found.path);
                if (r.error) return;
                toast('ok', `${r.data.name} added`);
                onClose();
              }}
            >
              Add with these permissions
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!path.trim()}
              loading={checking.isLoading && 'Looking'}
              onClick={() => void check(path.trim())}
            >
              Look at it first
            </Button>
          )}
        </>
      }
    >
      <div className={s.form}>
        <Field
          label="Folder of the plug-in"
          error={said(checking.error ?? adding.error, 'path')}
          help="It must be inside a folder you allowed"
        >
          {(p) => (
            <input
              {...p}
              data-autofocus
              value={path}
              spellCheck={false}
              placeholder="D:\Work\Plugins\invoice"
              onChange={(e) => change(e.target.value)}
            />
          )}
        </Field>
        {!found &&
          examples.map((e) => (
            <LinkButton key={e} onClick={() => change(e)}>
              Use the example “{e.split(/[\\/]/).at(-1)}”
            </LinkButton>
          ))}
        {found && (
          <div className={s.found}>
            <strong>
              {found.name} {found.version}
            </strong>
            <p>{found.description}</p>
            <div className={s.badges}>
              {found.permissions.map((p) => (
                <Badge key={p} tone="ok">
                  {p}
                </Badge>
              ))}
            </div>
            <ul>
              {found.tools.map((t) => (
                <li key={t.label}>
                  {t.label} <Badge tone={kindWords[t.kind][0]}>{kindWords[t.kind][1]}</Badge>
                </li>
              ))}
            </ul>
            {found.replaces && <p>This replaces version {found.replaces}.</p>}
          </div>
        )}
        <Notice tone="warn" icon="shield-alert" boxed>
          These limits stop mistakes and simple misuse, not an expert attacker. Only add plug-ins you trust.
        </Notice>
      </div>
    </Dialog>
  );
}

export function ServerDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [mode, setMode] = useState<Server['mode']>('ask');
  const [add, adding] = useAddServerMutation();
  const examples = useServersQuery().data?.examples ?? [];
  const toast = useToast();
  const remote = /^https?:\/\//i.test(target.trim());
  return (
    <Dialog
      title="Connect outside tools"
      sub="Outside tools speak MCP. They are other programs, so by default each call asks you first."
      icon="plug"
      tone="ai"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={name.trim().length < 2 || target.trim().length < 3}
            loading={adding.isLoading && 'Connecting'}
            onClick={async () => {
              const r = await add({ name, target, mode });
              if (r.error) return;
              toast('ok', `${r.data.name} connected with ${r.data.tools.length} tools`);
              onClose();
            }}
          >
            {remote ? 'Connect' : 'Start and connect'}
          </Button>
        </>
      }
    >
      <div className={s.form}>
        <Field label="Name" error={asFields(adding.error)?.['name']}>
          {(p) => (
            <input
              {...p}
              data-autofocus
              value={name}
              maxLength={40}
              placeholder="Company wiki"
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Field
          label="Command or address"
          error={asFields(adding.error)?.['name'] ? undefined : said(adding.error, 'target')}
        >
          {(p) => (
            <input
              {...p}
              value={target}
              spellCheck={false}
              placeholder="python D:\Tools\wiki.py"
              onChange={(e) => {
                setTarget(e.target.value);
                adding.reset();
              }}
            />
          )}
        </Field>
        {examples.map((e) => (
          <LinkButton
            key={e.target}
            onClick={() => {
              setName(e.name);
              setTarget(e.target);
              adding.reset();
            }}
          >
            Use the example “{e.name}”
          </LinkButton>
        ))}
        <Field label="How much do you trust it?">
          {(p) => (
            <select {...p} value={mode} onChange={(e) => setMode(e.target.value as Server['mode'])}>
              <option value="ask">Ask me before each call</option>
              <option value="read">
                Read only: just the tools that say they change nothing, without asking
              </option>
            </select>
          )}
        </Field>
        <Notice tone="warn" icon="shield-alert" boxed>
          {remote
            ? 'What an assistant sends to these tools leaves your computer.'
            : 'This starts a program on your computer with your rights. Only use one you trust.'}
        </Notice>
      </div>
    </Dialog>
  );
}
const asFields = (e: unknown) => (e ? asProblem(e).fields : undefined);
