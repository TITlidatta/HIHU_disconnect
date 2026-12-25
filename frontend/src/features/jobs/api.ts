import { api, qs } from '@/api/api';
import type { Repeat } from '@/features/calendar/api';

export type JobStatus = 'running' | 'waiting' | 'failed' | 'finished' | 'dead' | 'cancelled';
export type Job = {
  id: number; kind: string; title: string; detail: string; priority: number; status: JobStatus; progress: number; note: string; tries: number;
  max_tries: number; run_at: string; error: string; link: string; finished_at: string | null; wait_seconds: number | null;
}; // prettier-ignore
export type JobPage = {
  items: Job[]; total: number; page: number; size: number; counts: Record<'running' | 'waiting' | 'failed' | 'dead' | 'finished', number>;
  finished_today: number; limit: number; paused: boolean; revision: number;
}; // prettier-ignore
export type Missed = 'late' | 'merge' | 'drop';
export type Reminder = {
  id: string;
  title: string;
  start_local: string;
  tz: string;
  repeat: Repeat | null;
  missed: Missed;
  next_at: string | null;
  last_note: string;
  words: string;
};
type BriefItem = { id: string; title: string };
export type Briefing = {
  on: boolean; time: string; until: string; missed: string;
  last: { day: string; at: string; ms: number; late_for: string; body: { events: (BriefItem & { start: string; all_day: boolean; clashes: string[]; day: string })[]; due: BriefItem[]; late: BriefItem[]; failed_jobs: number } } | null;
}; // prettier-ignore
export type Notification = {
  id: string;
  at: string;
  title: string;
  text: string;
  link: string;
  tone: 'ok' | 'info' | 'warn' | 'bad';
  seen: number;
};

export const jobsApi = api.injectEndpoints({
  endpoints: (b) => ({
    jobs: b.query<JobPage, { status: string; page: number }>({
      query: (p) => `/jobs${qs(p)}`,
      providesTags: ['Jobs'],
    }),
    cancelJob: b.mutation<Job, number>({
      query: (id) => ({ url: `/jobs/${id}/cancel`, method: 'POST' }),
      invalidatesTags: ['Jobs', 'Status', 'Uploads'],
    }),
    retryJob: b.mutation<Job, number>({
      query: (id) => ({ url: `/jobs/${id}/retry`, method: 'POST' }),
      invalidatesTags: ['Jobs', 'Status'],
    }),
    pauseJobs: b.mutation<unknown, boolean>({
      query: (paused) => ({ url: '/jobs/pause', method: 'PUT', body: { paused } }),
      invalidatesTags: ['Jobs'],
    }),
    reminders: b.query<{ items: Reminder[]; briefing: Briefing }, void>({
      query: () => '/reminders',
      providesTags: ['Reminders'],
    }),
    saveReminder: b.mutation<
      Reminder,
      Partial<Reminder> & Pick<Reminder, 'title' | 'start_local' | 'missed'>
    >({
      query: ({ id, title, start_local, tz, repeat, missed }) => ({
        url: `/reminders${id ? `/${id}` : ''}`,
        method: id ? 'PUT' : 'POST',
        body: { title, start_local, tz, repeat, missed },
      }),
      invalidatesTags: (r) => (r ? ['Reminders', 'Jobs'] : []),
    }),
    deleteReminder: b.mutation<unknown, string>({
      query: (id) => ({ url: `/reminders/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Reminders', 'Jobs'],
    }),
    switchBriefing: b.mutation<unknown, boolean>({
      query: (on) => ({ url: '/briefing', method: 'PUT', body: { on } }),
      invalidatesTags: ['Reminders', 'Jobs'],
    }),
    runBriefing: b.mutation<unknown, void>({
      query: () => ({ url: '/briefing/run', method: 'POST' }),
      invalidatesTags: ['Jobs', 'Status'],
    }),
    notifications: b.query<{ items: Notification[] }, void>({
      query: () => '/notifications',
      keepUnusedDataFor: 0,
    }),
    seeNotifications: b.mutation<unknown, void>({
      query: () => ({ url: '/notifications/seen', method: 'POST' }),
      invalidatesTags: ['Status'],
    }),
  }),
});
export const {
  useJobsQuery, useCancelJobMutation, useRetryJobMutation, usePauseJobsMutation, useRemindersQuery, useSaveReminderMutation,
  useDeleteReminderMutation, useSwitchBriefingMutation, useRunBriefingMutation, useLazyNotificationsQuery, useSeeNotificationsMutation,
} = jobsApi; // prettier-ignore
