import { api } from '@/api/api';

export type Gap = {
  gap: number;
  half: number | null;
  verdict: 'better' | 'worse' | 'noise' | 'few';
  needed: number | null;
};
export type Kind = {
  kind: string; name: string; assistant: string; cases: number; score: number | null; low?: number; high?: number; n?: number; at?: string; change?: Gap;
  marks?: { n: number; score: number; request: string; why: string }[];
}; // prettier-ignore
export type Test = {
  id: string; at: string; assistant: string; name: string; version: number; current: string; proposed: string; requests: string[]; runs: number;
  status: 'running' | 'done' | 'failed'; error: string; pairs: number; sides: [Side, Side] | null;
} & Partial<Gap>; // prettier-ignore
type Side = { score: number; half: number | null };
type Busy = { id: number; progress: number; note: string; status: string; error: string } | null;
export type QualityData = { kinds: Kind[]; measuring: Busy; comparing: Busy; tests: Test[] };
export type CrashReport = Record<
  'at' | 'part' | 'error' | 'step' | 'screen' | 'lumi' | 'system' | 'python',
  string
>;
export type Health = {
  state: 'ok' | 'damaged'; last_backup: string | null; backups: number; last_recovery: { at: string; ms: number } | null; crash_reports: boolean;
  last_crash: CrashReport | null; crash_folder: string; crash_files: number; example: CrashReport;
}; // prettier-ignore

export const qualityApi = api.injectEndpoints({
  endpoints: (b) => ({
    judged: b.query<QualityData, void>({ query: () => '/quality', providesTags: ['Quality'] }),
    measure: b.mutation<QualityData, void>({
      query: () => ({ url: '/quality/measure', method: 'POST' }),
      invalidatesTags: ['Quality', 'Jobs'],
    }),
    compare: b.mutation<
      QualityData,
      { assistant: string; proposed: string; requests: string[]; runs: number }
    >({
      query: (body) => ({ url: '/quality/compare', method: 'POST', body }),
      invalidatesTags: (r) => (r ? ['Quality', 'Jobs'] : []),
    }),
    dropTest: b.mutation<QualityData, string>({
      query: (id) => ({ url: `/quality/tests/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Quality'],
    }),
    health: b.query<Health, void>({ query: () => '/health', providesTags: ['Status'] }),
    backUp: b.mutation<Health, void>({
      query: () => ({ url: '/health/backup', method: 'POST' }),
      invalidatesTags: ['Status'],
    }),
    crashReports: b.mutation<Health, boolean>({
      query: (on) => ({ url: '/health/crash-reports', method: 'PUT', body: { on } }),
      invalidatesTags: ['Status'],
    }),
  }),
});
export const {
  useJudgedQuery, useMeasureMutation, useCompareMutation, useDropTestMutation, useHealthQuery, useBackUpMutation, useCrashReportsMutation,
} = qualityApi; // prettier-ignore
