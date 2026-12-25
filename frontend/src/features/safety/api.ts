import { api, qs } from '@/api/api';
import { useStatusQuery } from '@/api/system';
import type { IconName } from '@/ui/Icon';
import type { Tone } from '@/ui/kit';

export type Approval = {
  id: string; title: string; who: string; asked: string; icon: IconName; lines: [string, string][]; rule: string; rule_words: string;
  risk: 'Low' | 'Medium' | 'High'; risk_words: string; link: string; status: 'waiting' | 'approved' | 'denied' | 'expired' | 'cancelled' | 'would';
  at: string; expires_at: string; decided_at: string | null;
}; // prettier-ignore
export type Planned = { id: number; at: string; who: string; title: string; icon: IconName; note: string };
export type Approvals = {
  waiting: Approval[]; past: Approval[]; dry_run: boolean; planned: Planned[]; now: string; outbox: { name: string; at: string }[]; folder: string;
}; // prettier-ignore

export type RuleAction = 'any' | 'read' | 'write' | 'delete' | 'send';
export type Decision = 'allow' | 'ask' | 'block';
export type RuleDraft = {
  who: string;
  action: RuleAction;
  area: string;
  place: string;
  decision: Decision;
  enabled: boolean;
};
export type Rule = RuleDraft & {
  id: number;
  name: string;
  words: string;
  version: number;
  updated_at: string;
};
export type Rules = {
  items: Rule[]; who: string[]; areas: string[]; daily_limit: number; folders_rw: number; folders_ro: number; changed_at: string | null;
}; // prettier-ignore
export type Sample = {
  who: string;
  kind: 'read' | 'create' | 'change' | 'delete' | 'send';
  area: string;
  place: string;
};
export type TestResult = { decision: Decision; rule: string; words: string; matches: boolean };

export type Entry = {
  id: number;
  at: string;
  who: string;
  what: string;
  decision: string;
  rule: string;
  detail: string;
  link: string;
};
export type AuditFilter = { q: string; who: string; decision: string; period: string };
export type AuditPage = {
  items: Entry[]; total: number; page: number; size: number; all: number; people: string[]; decisions: string[]; revision: number;
}; // prettier-ignore
export type Verified = { ok: boolean; checked: number; bad_id: number | null; message: string; at: string };

export type Hidden = {
  id: string;
  at: string;
  purpose: string;
  assistant: string;
  text: string;
  counts: Record<string, number>;
};
export type Person = { id: string; name: string; email: string; hide: boolean };
export type Privacy = {
  items: Hidden[];
  total: number;
  page: number;
  size: number;
  people: Person[];
  allow_reveal: boolean;
};
export type Alert = {
  id: string; at: string; kind: 'spend' | 'limit' | 'budget' | 'files' | 'injection'; title: string; text: string; link: string; seen: 0 | 1;
}; // prettier-ignore

export const safetyApi = api.injectEndpoints({
  endpoints: (b) => ({
    approvals: b.query<Approvals, number>({
      query: () => '/approvals',
      providesTags: ['Approvals'],
      keepUnusedDataFor: 5,
    }),
    answer: b.mutation<Approval, { id: string; approve: boolean; dry?: boolean }>({
      query: ({ id, ...body }) => ({ url: `/approvals/${id}`, method: 'POST', body }),
      invalidatesTags: ['Approvals', 'Status'],
    }),
    dryRun: b.mutation<{ on: boolean }, boolean>({
      query: (on) => ({ url: '/dry-run', method: 'PUT', body: { on } }),
      invalidatesTags: ['Approvals', 'Status', 'Audit'],
    }),
    runPlanned: b.mutation<{ results: { id: number; ok: boolean; text: string }[] }, number[]>({
      // Some of these actions may ask first, so this can wait for the user.
      query: (ids) => ({ url: '/planned/run', method: 'POST', body: { ids }, timeout: 30 * 60_000 }),
      invalidatesTags: ['Approvals', 'Status', 'Tasks', 'Notes', 'Events', 'Files', 'Audit', 'Memory'],
    }),
    clearPlanned: b.mutation<unknown, void>({
      query: () => ({ url: '/planned/clear', method: 'POST' }),
      invalidatesTags: ['Approvals'],
    }),

    rules: b.query<Rules, void>({ query: () => '/rules', providesTags: ['Rules'] }),
    saveRule: b.mutation<Rule, { id?: number; version?: number; rule: RuleDraft }>({
      query: ({ id, version, rule }) =>
        id
          ? { url: `/rules/${id}`, method: 'PUT', body: { ...rule, version } }
          : { url: '/rules', method: 'POST', body: rule },
      invalidatesTags: (r) => (r ? ['Rules', 'Audit'] : []),
    }),
    deleteRule: b.mutation<unknown, number>({
      query: (id) => ({ url: `/rules/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Rules', 'Audit'],
    }),
    testRule: b.mutation<TestResult, { rule: RuleDraft; rule_id?: number; sample: Sample }>({
      query: (body) => ({ url: '/rules/test', method: 'POST', body }),
    }),

    audit: b.query<AuditPage, AuditFilter & { page: number; size: number }>({
      query: (p) => `/audit${qs(p)}`,
      providesTags: ['Audit'],
      keepUnusedDataFor: 30,
    }),
    verify: b.mutation<Verified, void>({
      query: () => ({ url: '/audit/verify', method: 'POST', timeout: 60_000 }),
    }),

    privacy: b.query<Privacy, number>({
      query: (page) => `/privacy${qs({ page, size: 5 })}`,
      providesTags: ['Privacy'],
    }),
    reveal: b.mutation<{ text: string }, string>({
      query: (id) => ({ url: `/privacy/${id}/reveal`, method: 'POST' }),
      invalidatesTags: ['Audit'],
    }),
    savePerson: b.mutation<unknown, Omit<Person, 'id'> & { id?: string }>({
      query: ({ id, ...body }) =>
        id ? { url: `/people/${id}`, method: 'PUT', body } : { url: '/people', method: 'POST', body },
      invalidatesTags: (r) => (r ? ['Privacy'] : []),
    }),
    dropPerson: b.mutation<unknown, string>({
      query: (id) => ({ url: `/people/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Privacy'],
    }),
    alerts: b.query<{ items: Alert[] }, void>({ query: () => '/alerts', providesTags: ['Privacy'] }),
    seeAlert: b.mutation<unknown, string>({
      query: (id) => ({ url: `/alerts/${id}/seen`, method: 'POST' }),
      invalidatesTags: ['Privacy'],
    }),
    counts: b.query<Record<string, number>, void>({
      query: () => '/privacy/counts',
      keepUnusedDataFor: 0,
    }),
    erase: b.mutation<unknown, string>({
      query: (word) => ({ url: '/privacy/erase', method: 'POST', body: { word }, timeout: 120_000 }),
    }),
  }),
});
export const {
  useAnswerMutation, useDryRunMutation, useRunPlannedMutation, useClearPlannedMutation, useRulesQuery, useSaveRuleMutation, useDeleteRuleMutation,
  useTestRuleMutation, useAuditQuery, useVerifyMutation, usePrivacyQuery, useRevealMutation, useSavePersonMutation, useDropPersonMutation,
  useAlertsQuery, useSeeAlertMutation, useCountsQuery, useEraseMutation,
} = safetyApi; // prettier-ignore

/** Loads again whenever the backend says something about approvals changed. */
export function useApprovals() {
  const revision = useStatusQuery().data?.revisions['approvals'] ?? 0;
  return safetyApi.useApprovalsQuery(revision);
}

export const decisionWords: Record<Decision, [Tone, string]> = {
  allow: ['ok', 'Allow'],
  ask: ['ask', 'Ask first'],
  block: ['bad', 'Block'],
};
export const auditTone = (d: string): Tone =>
  ({
    Allowed: 'ok', 'Approved by you': 'info', 'Denied by you': 'idle', Expired: 'idle', Blocked: 'bad', Failed: 'warn', 'Would do': 'ai', Undone: 'idle',
  } as Record<string, Tone>)[d] ?? 'idle'; // prettier-ignore
