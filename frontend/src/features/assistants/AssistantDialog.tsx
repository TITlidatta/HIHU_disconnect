import { useState } from 'react';
import { asProblem } from '@/api/http';
import type { Assistant } from '@/features/chat/api';
import { useModelsQuery } from '@/features/models/api';
import { useToast } from '@/store';
import { Dialog } from '@/ui/Dialog';
import { Icon } from '@/ui/Icon';
import { Badge, Button, Field, Notice, Switch, type Tone } from '@/ui/kit';
import {
  useDeleteAssistantMutation, useSaveAssistantMutation, useToolsQuery, type AssistantDraft, type ToolInfo, type ToolKind,
} from './toolsApi'; // prettier-ignore
import s from './assistants.module.scss';

export const kindWords: Record<ToolKind, [Tone, string]> = {
  read: ['ok', 'Reads'],
  create: ['info', 'Adds'],
  change: ['info', 'Changes'],
  delete: ['ask', 'Deletes'],
  send: ['ask', 'Asks first'],
};
const empty: AssistantDraft = {
  name: '',
  icon: 'bot',
  description: '',
  instructions: '',
  tools: [],
  model: '',
  enabled: true,
};
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export function AssistantDialog({ a, onClose }: { a: Assistant | null; onClose: () => void }) {
  const [draft, setDraft] = useState<AssistantDraft>(() =>
    a
      ? {
          name: a.name,
          icon: a.icon,
          description: a.description,
          instructions: a.instructions,
          tools: a.tools,
          model: a.model,
          enabled: a.enabled,
        }
      : empty,
  );
  const tools = useToolsQuery().data?.items ?? [];
  const models = useModelsQuery().data;
  const [save, saving] = useSaveAssistantMutation();
  const [remove] = useDeleteAssistantMutation();
  const toast = useToast();
  const set = (part: Partial<AssistantDraft>) => setDraft((d) => ({ ...d, ...part }));
  const problem = saving.error ? asProblem(saving.error) : null;
  const fixed = Boolean(a?.builtin);
  const areas = [...new Set(tools.map((t) => t.area))];
  const send = async () => {
    const r = await save({ draft, ...(a && { id: a.id, version: a.version }) });
    if (r.error) return;
    toast('ok', `${r.data.name} saved`);
    onClose();
  };
  const toggle = (t: ToolInfo) =>
    set({
      tools: draft.tools.includes(t.name)
        ? draft.tools.filter((x) => x !== t.name)
        : [...draft.tools, t.name],
    });
  const chosen = tools.filter((t) => draft.tools.includes(t.name) && t.kind !== 'read');
  return (
    <Dialog
      wide
      title={a ? a.name : 'New assistant'}
      sub={
        fixed
          ? 'This assistant is part of Lumi. You can choose its model and switch it off.'
          : 'Give it a job and only the tools it needs. Your rules always apply as well.'
      }
      icon="bot"
      tone="ai"
      onClose={onClose}
      footer={
        <>
          {a && !fixed && (
            <span className={s.push}>
              <Button
                variant="danger"
                icon="trash-2"
                onClick={async () => {
                  const r = await remove(a.id);
                  if (r.error) return toast('bad', asProblem(r.error).message);
                  toast('ok', `${a.name} deleted. Its chats stay.`);
                  onClose();
                }}
              >
                Delete
              </Button>
            </span>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!fixed && (draft.name.trim().length < 2 || !draft.instructions.trim())}
            loading={saving.isLoading && 'Saving'}
            onClick={() => void send()}
          >
            Save assistant
          </Button>
        </>
      }
    >
      <div className={s.form}>
        {!fixed && (
          <>
            <Field label="Name" required error={problem?.fields?.['name']}>
              {(p) => (
                <input
                  {...p}
                  data-autofocus
                  value={draft.name}
                  maxLength={60}
                  placeholder="Weekly planner"
                  onChange={(e) => set({ name: e.target.value })}
                />
              )}
            </Field>
            <Field label="What is it good for?" help="The ask box reads this to decide who gets a request">
              {(p) => (
                <input
                  {...p}
                  value={draft.description}
                  maxLength={300}
                  onChange={(e) => set({ description: e.target.value })}
                />
              )}
            </Field>
            <Field label="How should it work?" required error={problem?.fields?.['instructions']}>
              {(p) => (
                <textarea
                  {...p}
                  rows={5}
                  maxLength={8000}
                  value={draft.instructions}
                  placeholder="Look at my week, find free blocks and suggest what to do when."
                  onChange={(e) => set({ instructions: e.target.value })}
                />
              )}
            </Field>
            <fieldset className={s.tools}>
              <legend>What may it use?</legend>
              {areas.map((area) => (
                <div key={area}>
                  <strong>{capital(area)}</strong>
                  <ul>
                    {tools
                      .filter((t) => t.area === area)
                      .map((t) => (
                        <li key={t.name}>
                          <label>
                            <input
                              type="checkbox"
                              checked={draft.tools.includes(t.name)}
                              onChange={() => toggle(t)}
                            />
                            {t.label}
                          </label>
                          <Badge tone={kindWords[t.kind][0]}>{kindWords[t.kind][1]}</Badge>
                        </li>
                      ))}
                  </ul>
                </div>
              ))}
            </fieldset>
            <Notice tone={chosen.length ? 'info' : 'ok'} icon="shield-check" boxed>
              {chosen.length
                ? `Besides reading, it can: ${chosen.map((t) => t.label.toLowerCase()).join(', ')}.`
                : 'It can only read. It changes nothing.'}
            </Notice>
          </>
        )}
        <Field label="Model" error={problem?.fields?.['model']}>
          {(p) => (
            <select {...p} value={draft.model} onChange={(e) => set({ model: e.target.value })}>
              <option value="">Lumi&apos;s default model</option>
              {models?.items.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <div className={s.line}>
          <span>Switched on</span>
          <Switch label="Switched on" on={draft.enabled} onChange={(enabled) => set({ enabled })} />
        </div>
        {problem && !problem.fields && (
          <Notice tone="bad" icon="circle-alert" boxed>
            {problem.message}{' '}
            {problem.kind === 'conflict' ? 'Close this window and open it again.' : problem.hint}
          </Notice>
        )}
        {problem?.fields?.['tools'] && (
          <Notice tone="bad" icon="circle-alert" boxed>
            <Icon name="wrench" size={14} /> {problem.fields['tools']}
          </Notice>
        )}
      </div>
    </Dialog>
  );
}
