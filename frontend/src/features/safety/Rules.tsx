import { useState } from 'react';
import { asProblem } from '@/api/http';
import { whenWords } from '@/lib/datetime';
import { useZone } from '@/lib/hooks';
import { useToast } from '@/store';
import { Badge, Button, Card, Field, IconButton, kit, Notice, PageHead, Switch } from '@/ui/kit';
import { Loaded, StatePanel } from '@/ui/states';
import {
  decisionWords, useDeleteRuleMutation, useRulesQuery, useSaveRuleMutation, useTestRuleMutation, type Decision, type Rule, type RuleAction, type RuleDraft,
  type Rules as Data, type Sample,
} from './api'; // prettier-ignore
import s from './safety.module.scss';

const actions: Record<RuleAction, string> = {
  any: 'Everything',
  read: 'Read',
  write: 'Create and change',
  delete: 'Delete',
  send: 'Send to other people',
};
const samples: Record<Sample['kind'], string> = {
  read: 'reads',
  create: 'creates',
  change: 'changes',
  delete: 'deletes',
  send: 'sends something to',
};
const kindOf: Record<RuleAction, Sample['kind']> = {
  any: 'change',
  read: 'read',
  write: 'change',
  delete: 'delete',
  send: 'send',
};
const whoWords = (who: string) => (who === '*' ? 'All assistants' : who);
const actionWords = (r: RuleDraft) =>
  r.area === 'any' ? actions[r.action] : `${actions[r.action]} (${r.area})`;

/** The same check as in the backend, so the mistake shows while typing. */
export function placeProblem(place: string) {
  const count = (c: string) => place.split(c).length - 1;
  if (!place.trim()) return 'Write * for anything.';
  if (count('[') > count(']')) return 'This pattern is not valid. Close the bracket or remove it.';
  if (count(']') > count('[')) return 'This pattern is not valid. Open the bracket or remove it.';
  return '';
}

function Editor({ rule, data, onClose }: { rule: Rule | null; data: Data; onClose: () => void }) {
  const [draft, setDraft] = useState<RuleDraft>(
    rule ?? { who: '*', action: 'send', area: 'any', place: '*', decision: 'ask', enabled: true },
  );
  const [sample, setSample] = useState<Sample>({
    who: rule && rule.who !== '*' ? rule.who : (data.who[0] ?? 'Lumi'),
    kind: kindOf[rule?.action ?? 'send'],
    area: rule?.area ?? 'any',
    place: '',
  });
  const [save, saving] = useSaveRuleMutation();
  const [remove] = useDeleteRuleMutation();
  const [test, testing] = useTestRuleMutation();
  const toast = useToast();
  const set = (part: Partial<RuleDraft>) => {
    setDraft({ ...draft, ...part });
    testing.reset();
    saving.reset();
  };
  const problem = saving.error ? asProblem(saving.error) : null;
  const placeError = placeProblem(draft.place) || problem?.fields?.['place'];
  const body = {
    who: draft.who,
    action: draft.action,
    area: draft.area,
    place: draft.place,
    decision: draft.decision,
    enabled: draft.enabled,
  };
  const submit = async () => {
    const r = await save(rule ? { id: rule.id, version: rule.version, rule: body } : { rule: body });
    if (r.error) return;
    toast('ok', `Rule ${r.data.name} saved`);
    onClose();
  };
  const result = testing.data;
  return (
    <Card
      title={rule ? `Edit rule ${rule.name}` : 'New rule'}
      actions={<IconButton label="Close the editor" icon="x" onClick={onClose} />}
    >
      <form
        className={s.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (!placeError) void submit();
        }}
      >
        <Field label="Who" error={problem?.fields?.['who']}>
          {(p) => (
            <select {...p} value={draft.who} onChange={(e) => set({ who: e.target.value })}>
              {['*', ...new Set([...data.who, ...(rule && rule.who !== '*' ? [rule.who] : [])])].map((w) => (
                <option key={w} value={w}>
                  {whoWords(w)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <div className={s.pair}>
          <Field label="Action">
            {(p) => (
              <select
                {...p}
                value={draft.action}
                onChange={(e) => {
                  const action = e.target.value as RuleAction;
                  set({ action });
                  setSample({ ...sample, kind: kindOf[action] });
                }}
              >
                {Object.entries(actions).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Area" error={problem?.fields?.['area']}>
            {(p) => (
              <select
                {...p}
                value={draft.area}
                onChange={(e) => {
                  set({ area: e.target.value });
                  setSample({ ...sample, area: e.target.value });
                }}
              >
                {data.areas.map((a) => (
                  <option key={a} value={a}>
                    {a === 'any' ? 'All areas' : a.charAt(0).toUpperCase() + a.slice(1)}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <Field label="Where" error={placeError} help="A folder, an address or a name. * stands for anything.">
          {(p) => (
            <input
              {...p}
              className={s.mono}
              value={draft.place}
              maxLength={500}
              spellCheck={false}
              onChange={(e) => set({ place: e.target.value })}
            />
          )}
        </Field>
        <Field label="Decision">
          {(p) => (
            <select
              {...p}
              value={draft.decision}
              onChange={(e) => set({ decision: e.target.value as Decision })}
            >
              {Object.entries(decisionWords).map(([k, [, v]]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          )}
        </Field>
        <div className={s.line}>
          <span>This rule is on</span>
          <Switch label="This rule is on" on={draft.enabled} onChange={(enabled) => set({ enabled })} />
        </div>
        <fieldset className={s.test}>
          <legend>Test this rule</legend>
          <span className={s.muted}>
            Sample action: {sample.who} {samples[sample.kind]} {sample.place || 'something'}
          </span>
          <div className={s.pair}>
            <Field label="Sample assistant" hideLabel>
              {(p) => (
                <select
                  {...p}
                  value={sample.who}
                  onChange={(e) => setSample({ ...sample, who: e.target.value })}
                >
                  {data.who.map((w) => (
                    <option key={w}>{w}</option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Sample target" hideLabel>
              {(p) => (
                <input
                  {...p}
                  value={sample.place}
                  placeholder="ahmed@helio.example"
                  onChange={(e) => setSample({ ...sample, place: e.target.value })}
                />
              )}
            </Field>
          </div>
          <div className={s.line}>
            <Button
              size="sm"
              disabled={Boolean(placeError)}
              loading={testing.isLoading && 'Testing'}
              onClick={() => void test({ rule: body, sample, ...(rule && { rule_id: rule.id }) })}
            >
              Run test
            </Button>
            <span role="status">
              {result && (
                <Badge tone={decisionWords[result.decision][0]}>
                  Result: {decisionWords[result.decision][1]} ({result.rule})
                </Badge>
              )}
            </span>
          </div>
          {result && !result.matches && (
            <span className={s.muted}>This rule does not fit the sample. Decided by: {result.words}.</span>
          )}
        </fieldset>
        {problem && !problem.fields && (
          <Notice tone="bad" icon="circle-alert" boxed>
            {problem.kind === 'conflict'
              ? 'This rule was changed somewhere else. Close the editor and open it again.'
              : `${problem.message} ${problem.hint}`}
          </Notice>
        )}
        <div className={s.foot}>
          {rule && (
            <Button
              variant="danger"
              icon="trash-2"
              onClick={async () => {
                const r = await remove(rule.id);
                if (r.error) return toast('bad', asProblem(r.error).message);
                toast('ok', `Rule ${rule.name} deleted`);
                onClose();
              }}
            >
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={Boolean(placeError)}
            loading={saving.isLoading && 'Saving'}
          >
            Save rule
          </Button>
        </div>
      </form>
    </Card>
  );
}

export default function Rules() {
  const query = useRulesQuery();
  const [open, setOpen] = useState<number | 'new' | null>(null);
  const zone = useZone();
  return (
    <div className={s.col}>
      <PageHead title="Rules" sub="What each assistant may do. Rules are settings, not code.">
        <Button variant="primary" icon="plus" onClick={() => setOpen('new')}>
          Add rule
        </Button>
      </PageHead>
      <Loaded query={query} what="the rules" rows={5}>
        {(data) => {
          const rule = data.items.find((r) => r.id === open) ?? null;
          return (
            <div className={open ? s.withPanel : s.col}>
              <div className={s.col}>
                {data.items.length ? (
                  <div className={kit.tableWrap}>
                    <table className={kit.table}>
                      <thead>
                        <tr>
                          <th>Rule</th>
                          <th>Who</th>
                          <th>Action</th>
                          <th>Where</th>
                          <th>Decision</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.items.map((r) => (
                          <tr
                            key={r.id}
                            aria-selected={r.id === open}
                            className={r.enabled ? undefined : s.off}
                          >
                            <td>
                              <button
                                type="button"
                                className={s.pick}
                                aria-label={`Edit rule ${r.name}`}
                                onClick={() => setOpen(r.id)}
                              >
                                {r.name}
                              </button>
                            </td>
                            <td>{whoWords(r.who)}</td>
                            <td>{actionWords(r)}</td>
                            <td>
                              <code>{r.place === '*' ? 'anything' : r.place}</code>
                            </td>
                            <td>
                              {r.enabled ? (
                                <Badge tone={decisionWords[r.decision][0]}>
                                  {decisionWords[r.decision][1]}
                                </Badge>
                              ) : (
                                <Badge>Off</Badge>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <Card>
                    <StatePanel
                      art="list"
                      title="No rules yet"
                      text="Without rules, reading and writing is allowed, and sending and deleting asks first."
                    />
                  </Card>
                )}
                <Card>
                  <dl className={s.facts}>
                    <div>
                      <dt>Daily spend limit</dt>
                      <dd>${data.daily_limit.toFixed(2)} per assistant</dd>
                    </div>
                    <div>
                      <dt>Folders (all assistants)</dt>
                      <dd>
                        {data.folders_rw} read and write · {data.folders_ro} read only
                      </dd>
                    </div>
                    <div>
                      <dt>Last change</dt>
                      <dd>{data.changed_at ? whenWords(data.changed_at, zone) : 'Never'}</dd>
                    </div>
                  </dl>
                </Card>
                <span className={s.muted}>
                  When several rules fit, the strictest one decides: Block, then Ask first, then Allow.
                </span>
              </div>
              {open && (
                <Editor
                  key={rule ? `${rule.id}-${rule.version}` : 'new'}
                  rule={rule}
                  data={data}
                  onClose={() => setOpen(null)}
                />
              )}
            </div>
          );
        }}
      </Loaded>
    </div>
  );
}
