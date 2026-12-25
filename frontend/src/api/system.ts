import { api } from './api';

export type Status = {
  version: string;
  started_at: string;
  now: string;
  llm_key: boolean;
  user_name: string;
  timezone: string;
  week_start: 'monday' | 'sunday' | 'saturday';
  revisions: Record<string, number>;
  dry_run: boolean;
  active_jobs: number;
  pending_approvals: number;
  cost_today_nano: number;
  unseen: number;
  notices: { id: string; tone: 'ok' | 'info' | 'warn' | 'bad'; text: string; link: string }[];
};
export type Setting = {
  key: string;
  label: string;
  kind: 'text' | 'int' | 'number' | 'time' | 'choice' | 'zone' | 'bool';
  options: string[];
  source: 'command line' | 'env' | 'file' | 'default';
  value: string;
  default: string;
  needs_restart: boolean;
  waiting_for_restart: boolean;
  locked: boolean;
  env_name: string;
};

export const systemApi = api.injectEndpoints({
  endpoints: (b) => ({
    status: b.query<Status, void>({
      query: () => ({ url: '/status', timeout: 8000 }),
      providesTags: ['Status'],
    }),
    settings: b.query<{ items: Setting[] }, void>({ query: () => '/settings', providesTags: ['Settings'] }),
    screenCrashed: b.mutation<unknown, { error: string; screen: string }>({
      query: (body) => ({ url: '/health/crash', method: 'POST', body }),
    }),
    saveSettings: b.mutation<{ items: Setting[] }, Record<string, string | null>>({
      query: (values) => ({ url: '/settings', method: 'PUT', body: { values } }),
      invalidatesTags: (r) => (r ? ['Settings', 'Status', 'Events', 'Usage'] : []),
    }),
  }),
});
export const {
  useStatusQuery,
  useLazyStatusQuery,
  useSettingsQuery,
  useSaveSettingsMutation,
  useScreenCrashedMutation,
} = systemApi;
