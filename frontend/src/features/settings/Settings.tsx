import { useState } from 'react';
import {
  useLazyStatusQuery,
  useSaveSettingsMutation,
  useSettingsQuery,
  useStatusQuery,
  type Setting,
} from '@/api/system';
import { asProblem } from '@/api/http';
import { ago } from '@/lib/datetime';
import { useAppDispatch, useAppSelector, useToast } from '@/store';
import { setTheme, type Theme } from '@/store/session';
import { Badge, Button, Card, Field, IconButton, kit, Notice, PageHead, Segmented } from '@/ui/kit';
import { Loaded } from '@/ui/states';
import s from './settings.module.scss';

function ValueInput({
  item,
  value,
  error,
  onChange,
}: {
  item: Setting;
  value: string;
  error?: string | undefined;
  onChange: (v: string) => void;
}) {
  return (
    <Field
      label={item.label}
      hideLabel
      error={error}
      help={item.locked ? `Set by ${item.env_name}. Change it in the .env file.` : undefined}
    >
      {(p) =>
        item.kind === 'choice' || item.kind === 'bool' ? (
          <select {...p} value={value} disabled={item.locked} onChange={(e) => onChange(e.target.value)}>
            {(item.kind === 'bool' ? ['true', 'false'] : item.options).map((o) => (
              <option key={o} value={o}>
                {{ true: 'Yes', false: 'No' }[o] ?? o}
              </option>
            ))}
          </select>
        ) : (
          <input {...p} value={value} disabled={item.locked} onChange={(e) => onChange(e.target.value)} />
        )
      }
    </Field>
  );
}

export default function Settings() {
  const query = useSettingsQuery();
  const [save, saving] = useSaveSettingsMutation();
  const [test, testing] = useLazyStatusQuery();
  const { data: status } = useStatusQuery();
  const { address, link, since, theme } = useAppSelector((x) => x.session);
  const dispatch = useAppDispatch();
  const toast = useToast();
  const [draft, setDraft] = useState<Record<string, string | null>>({});
  const errors = saving.error ? (asProblem(saving.error).fields ?? {}) : {};
  const dirty = Object.keys(draft).length > 0;

  const discard = () => {
    setDraft({});
    saving.reset();
  };
  const submit = async () => {
    const r = await save(draft);
    if (r.error) return toast('bad', asProblem(r.error).message);
    setDraft({});
    toast(
      'ok',
      r.data.items.some((i) => i.waiting_for_restart)
        ? 'Saved. Restart the backend to use the marked settings.'
        : 'Settings saved',
    );
  };
  const runTest = async () => {
    const r = await test();
    if (r.isSuccess) toast('ok', 'The backend answered. Everything is connected.');
    else toast('bad', asProblem(r.error).message);
  };

  return (
    <div className={s.layout}>
      <div className={s.col}>
        <PageHead
          title="Settings"
          sub="Change what is safe while Lumi is running. Settings that need a restart say so."
        >
          <Button variant="ghost" disabled={!dirty} onClick={discard}>
            Discard
          </Button>
          <Button
            variant="primary"
            icon="check"
            disabled={!dirty}
            loading={saving.isLoading && 'Saving'}
            onClick={() => void submit()}
          >
            Save changes
          </Button>
        </PageHead>
        <Loaded query={query} what="settings" rows={8}>
          {({ items }) => (
            <div className={kit.tableWrap}>
              <table className={kit.table}>
                <thead>
                  <tr>
                    <th>Setting</th>
                    <th>Value</th>
                    <th>Comes from</th>
                    <th>When it applies</th>
                    <th>
                      <span className="sr-only">Reset</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((i) => (
                    <tr key={i.key}>
                      <td>
                        <strong>{i.label}</strong>
                      </td>
                      <td className={s.value}>
                        <ValueInput
                          item={i}
                          value={i.key in draft ? (draft[i.key] ?? i.default) : i.value}
                          error={errors[i.key]}
                          onChange={(v) => setDraft((d) => ({ ...d, [i.key]: v }))}
                        />
                      </td>
                      <td>
                        <Badge tone="outline">{i.source}</Badge>
                      </td>
                      <td>
                        {i.waiting_for_restart ? (
                          <Badge tone="warn">Saved, restart to use</Badge>
                        ) : i.needs_restart ? (
                          <Badge tone="warn">Needs restart</Badge>
                        ) : (
                          <Badge tone="ok">Applies now</Badge>
                        )}
                      </td>
                      <td>
                        <IconButton
                          label={`Reset ${i.label} to its default`}
                          icon="rotate-ccw"
                          disabled={i.locked || i.source === 'default'}
                          onClick={() => setDraft((d) => ({ ...d, [i.key]: null }))}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Loaded>
      </div>
      <div className={s.col}>
        <Card title="Connection">
          <div className={s.col}>
            <span>
              {address} · {link === 'connected' ? `connected ${ago(since)}` : 'not connected'}
            </span>
            <Button icon="plug" loading={testing.isFetching && 'Testing'} onClick={() => void runTest()}>
              Test connection
            </Button>
          </div>
        </Card>
        {status && !status.llm_key && (
          <div id="llm-key">
            <Notice tone="warn" icon="key-round" boxed>
              <strong>Add your Anthropic key</strong>
              <ol className={s.list}>
                <li>Open the .env file in the Lumi folder</li>
                <li>Paste the key after ANTHROPIC_API_KEY=</li>
                <li>Restart the backend</li>
              </ol>
            </Notice>
          </div>
        )}
        <Card title="Appearance">
          <Segmented<Theme>
            label="Theme"
            value={theme}
            onChange={(t) => dispatch(setTheme(t))}
            items={[
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
              { value: 'system', label: 'System' },
              { value: 'contrast', label: 'Contrast' },
            ]}
          />
        </Card>
        <Card title="Which value wins">
          <ol className={s.list}>
            <li>Command line</li>
            <li>Environment (.env)</li>
            <li>Settings file</li>
            <li>Built-in default</li>
          </ol>
        </Card>
      </div>
    </div>
  );
}
