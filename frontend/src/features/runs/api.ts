import { api, qs } from '@/api/api';
import type { IconName } from '@/ui/Icon';
import type { Tone } from '@/ui/kit';

export type RunStatus = 'waiting' | 'running' | 'done' | 'partly' | 'failed' | 'cancelled' | 'undone';
export type StepStatus = 'waiting' | 'running' | 'done' | 'failed' | 'paused' | 'skipped' | 'undone';
export type RunItem = {
  id: number; kind: string; title: string; assistant: string; status: RunStatus; root: number; parent: number | null; relation: '' | 'replay' | 'branch';
  link: string; started_at: string; finished_at: string | null; main: boolean; ms: number; cost_nano: number; steps_done: number; steps_total: number;
  can_replay: boolean;
}; // prettier-ignore
export type RunStep = {
  key: string; n: number; layer: number; label: string; icon: IconName; needs: string[]; ai: boolean; status: StepStatus; input: string; text: string;
  error: string; ms: number; cost_nano: number; copied: boolean; started_at: string | null;
}; // prettier-ignore
export type RunDetail = RunItem & {
  steps: RunStep[]; models: string[]; options: { instructions?: Record<string, string>; model?: string; simulate?: boolean; note?: string };
  family: { id: number; relation: string; status: RunStatus; main: number; started_at: string }[];
}; // prettier-ignore
type Short = { status: StepStatus; ms: number; cost_nano: number; copied: boolean };
export type Comparison = {
  a: RunDetail & { text: string }; b: RunDetail & { text: string };
  steps: { key: string; label: string; a: Short; b: Short; result: 'same' | 'changed' | 'new' | 'missing' }[];
}; // prettier-ignore

export const runWords: Record<RunStatus, [Tone, string]> = {
  waiting: ['idle', 'Waiting'],
  running: ['info', 'Running'],
  done: ['ok', 'Done'],
  partly: ['bad', 'Partly failed'],
  failed: ['bad', 'Failed'],
  cancelled: ['idle', 'Stopped'],
  undone: ['bad', 'Undone'],
};
export const stepWords: Record<StepStatus, [Tone, string]> = {
  waiting: ['idle', 'Waiting'],
  running: ['info', 'Running'],
  done: ['ok', 'Done'],
  failed: ['bad', 'Failed'],
  paused: ['warn', 'Paused'],
  skipped: ['idle', 'Skipped'],
  undone: ['warn', 'Undone'],
};
export const isBusy = (r?: { status: RunStatus | '' }) => r?.status === 'running' || r?.status === 'waiting';
const after = ['Runs', 'Jobs', 'Meetings', 'Workflows'] as const;

export const runsApi = api.injectEndpoints({
  endpoints: (b) => ({
    runs: b.query<
      { items: RunItem[]; total: number; page: number; size: number; kinds: string[] },
      { kind: string; status: string; page: number }
    >({
      query: (p) => `/runs${qs(p)}`,
      providesTags: ['Runs'],
    }),
    run: b.query<RunDetail, number>({ query: (id) => `/runs/${id}`, providesTags: ['Runs'] }),
    resumeRun: b.mutation<RunDetail, number>({
      query: (id) => ({ url: `/runs/${id}/resume`, method: 'POST' }),
      invalidatesTags: [...after],
    }),
    replayRun: b.mutation<RunDetail, number>({
      query: (id) => ({ url: `/runs/${id}/replay`, method: 'POST' }),
      invalidatesTags: [...after],
    }),
    branchRun: b.mutation<RunDetail, { id: number; step: string; instructions: string; model: string }>({
      query: ({ id, ...body }) => ({ url: `/runs/${id}/branch`, method: 'POST', body }),
      invalidatesTags: (r) => (r ? [...after] : []),
    }),
    compareRuns: b.query<Comparison, { a: number; b: number }>({
      query: ({ a, b: other }) => `/runs/${a}/compare/${other}`,
      providesTags: ['Runs'],
    }),
    keepRun: b.mutation<RunDetail, number>({
      query: (id) => ({ url: `/runs/${id}/keep`, method: 'POST' }),
      invalidatesTags: [...after, 'Tasks'],
    }),
  }),
});
export const {
  useRunsQuery, useRunQuery, useResumeRunMutation, useReplayRunMutation, useBranchRunMutation, useCompareRunsQuery, useKeepRunMutation,
} = runsApi; // prettier-ignore
