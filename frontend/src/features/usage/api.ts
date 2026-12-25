import { api, qs } from '@/api/api';
import type { Try } from '@/features/chat/api';
import type { RunStatus, StepStatus } from '@/features/runs/api';
import type { IconName } from '@/ui/Icon';

type Part = { cost_nano: number; calls: number; failed: number; tokens: number };
type Group = { name: string; cost_nano: number; calls: number };
export type Usage = {
  today: Part; week: Part; month: Part; failed: Part; budget_nano: number; days: { day: string; cost_nano: number }[]; total_nano: number;
  by_assistant: Group[]; by_model: Group[];
}; // prettier-ignore
export type MessageCost = {
  id: string;
  chat_id: string;
  title: string;
  at: string;
  model: string;
  status: string;
  tries: Try[];
  cost_nano: number;
  tokens: number;
};

export type Span = { low: number; mid: number; high: number };
export type ReportData = {
  days: { day: string; cost_nano: number }[]; so_far_nano: number; budget_nano: number; known_days: number; needed_days: number; month_end: string; month_days: number;
  enough: boolean; forecast?: ({ day: string; total: Span } & Span)[]; month?: Span; over_day?: string | null; outcomes?: number[];
  quarter?: Span & { name: string; days: number }; per_day_nano?: number; weekends_apart?: boolean;
}; // prettier-ignore
export type Lookup = {
  id: number; kind: string; assistant: string; status: RunStatus; started_at: string; ms: number; cost_nano: number; steps_done: number; steps_total: number;
  models: string[]; calls: number; tokens: number;
  steps: { n: number; label: string; icon: IconName; ai: boolean; status: StepStatus; ms: number; cost_nano: number }[];
}; // prettier-ignore

export const usageApi = api.injectEndpoints({
  endpoints: (b) => ({
    usage: b.query<Usage, number>({ query: (days) => `/usage${qs({ days })}`, providesTags: ['Usage'] }),
    report: b.query<ReportData, void>({ query: () => '/usage/report', providesTags: ['Usage', 'Settings'] }),
    lookup: b.query<Lookup, string>({
      query: (id) => `/lookup/${encodeURIComponent(id)}`,
      providesTags: ['Runs'],
      keepUnusedDataFor: 0,
    }),
    messageCosts: b.query<{ items: MessageCost[]; total: number; page: number; size: number }, number>({
      query: (page) => `/usage/messages${qs({ page })}`,
      providesTags: ['Usage'],
    }),
  }),
});
export const { useUsageQuery, useMessageCostsQuery, useReportQuery, useLookupQuery } = usageApi;
