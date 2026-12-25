import { api } from '@/api/api';
import type { RunStatus } from '@/features/runs/api';

export type MeetingItem = {
  id: string;
  title: string;
  held_at: string;
  path: string;
  minutes: number | null;
  run_id: number;
  people: string[];
  status: RunStatus | '';
};
export type Meeting = MeetingItem & {
  summary: string; decisions: { text: string; line: number }[];
  actions: { title: string; owner: string; due: string; line: number; task_id: string; done: boolean }[];
  topics: { name: string; decided: boolean }[]; quotes: { who: string; at: string; text: string }[]; failed: { label: string; error: string }[];
}; // prettier-ignore
export type Trend = {
  meetings: { id: string; title: string; held_at: string; open: number }[];
  topic: string;
  times: number;
  of: number;
};
export type Template = 'clean' | 'dark' | 'bold';
export type Presentation = {
  id: string; topic: string; template: Template; title: string; slides: { title: string; bullets: string[]; notes: string }[]; sources: string[];
  can_undo: boolean; updated_at: string;
}; // prettier-ignore
export type Draft = {
  id: string;
  mail_id: string;
  recipient: string;
  subject: string;
  body: string;
  version: number;
  updated_at: string;
};
export type Mail = {
  id: string; path: string; name: string; address: string; subject: string; at: string; body: string; status: 'draft' | 'needs_reply' | 'read'; draft: Draft | null;
}; // prettier-ignore
const slow = 180_000;

export const assistantsApi = api.injectEndpoints({
  endpoints: (b) => ({
    meetings: b.query<{ items: MeetingItem[]; trend: Trend }, void>({
      query: () => '/meetings',
      providesTags: ['Meetings'],
    }),
    meeting: b.query<Meeting, string>({
      query: (id) => `/meetings/${id}`,
      providesTags: ['Meetings', 'Tasks'],
    }),
    transcripts: b.query<{ items: { path: string; name: string }[] }, void>({
      query: () => '/transcripts',
      providesTags: ['Files'],
    }),
    addMeeting: b.mutation<Meeting, { title: string; path: string; text: string; held_at: string }>({
      query: (body) => ({ url: '/meetings', method: 'POST', body }),
      invalidatesTags: (r) => (r ? ['Meetings', 'Runs', 'Jobs'] : []),
    }),
    runMeeting: b.mutation<Meeting, string>({
      query: (id) => ({ url: `/meetings/${id}/run`, method: 'POST' }),
      invalidatesTags: ['Meetings', 'Runs', 'Jobs'],
    }),
    deleteMeeting: b.mutation<unknown, string>({
      query: (id) => ({ url: `/meetings/${id}`, method: 'DELETE' }),
      invalidatesTags: (r) => (r ? ['Meetings', 'Runs'] : []),
    }),
    presentations: b.query<{ items: Presentation[] }, void>({
      query: () => '/presentations',
      providesTags: ['Presentations'],
    }),
    makePresentation: b.mutation<Presentation, { topic: string; template: Template }>({
      query: (body) => ({ url: '/presentations', method: 'POST', body, timeout: slow }),
      invalidatesTags: (r) => (r ? ['Presentations', 'Usage'] : []),
    }),
    changePresentation: b.mutation<Presentation, { id: string; wish: string }>({
      query: ({ id, wish }) => ({
        url: `/presentations/${id}/change`,
        method: 'POST',
        body: { wish },
        timeout: slow,
      }),
      invalidatesTags: (r) => (r ? ['Presentations', 'Usage'] : []),
    }),
    undoPresentation: b.mutation<Presentation, string>({
      query: (id) => ({ url: `/presentations/${id}/undo`, method: 'POST' }),
      invalidatesTags: ['Presentations'],
    }),
    stylePresentation: b.mutation<Presentation, { id: string; template: Template }>({
      query: ({ id, template }) => ({
        url: `/presentations/${id}/template`,
        method: 'PUT',
        body: { template },
      }),
      invalidatesTags: ['Presentations'],
    }),
    deletePresentation: b.mutation<unknown, string>({
      query: (id) => ({ url: `/presentations/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Presentations'],
    }),
    emails: b.query<{ items: Mail[]; drafts: Draft[] }, void>({
      query: () => '/emails',
      providesTags: ['Emails', 'Folders'],
    }),
    writeDraft: b.mutation<Mail, { id: string; wish: string }>({
      query: ({ id, wish }) => ({
        url: `/emails/${id}/draft`,
        method: 'POST',
        body: { wish },
        timeout: slow,
      }),
      invalidatesTags: (r) => (r ? ['Emails', 'Usage'] : []),
    }),
    editDraft: b.mutation<Draft, Pick<Draft, 'id' | 'subject' | 'body' | 'version'>>({
      query: ({ id, ...body }) => ({ url: `/drafts/${id}`, method: 'PUT', body }),
      invalidatesTags: ['Emails'],
    }),
    deleteDraft: b.mutation<unknown, string>({
      query: (id) => ({ url: `/drafts/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Emails'],
    }),
  }),
});
export const {
  useMeetingsQuery, useMeetingQuery, useTranscriptsQuery, useAddMeetingMutation, useRunMeetingMutation, useDeleteMeetingMutation,
  usePresentationsQuery, useMakePresentationMutation, useChangePresentationMutation, useUndoPresentationMutation, useStylePresentationMutation,
  useDeletePresentationMutation, useEmailsQuery, useWriteDraftMutation, useEditDraftMutation, useDeleteDraftMutation,
} = assistantsApi; // prettier-ignore
