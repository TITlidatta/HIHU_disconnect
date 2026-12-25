import { api, qs } from '@/api/api';

export type Repeat = {
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval: number;
  days?: string[] | null;
  until?: string | null;
};
export type Occurrence = {
  event_id: string;
  /** The day this one belongs to in its series, even when it was moved. */
  day: string;
  title: string;
  start: string;
  end: string;
  start_local: string;
  end_local: string;
  tz: string;
  end_tz: string;
  all_day: boolean;
  repeats: boolean;
  exception: 'moved' | null;
  project: string;
  location: string;
  people: string[];
  version: number;
  clashes: string[];
};
export type EventFields = {
  title: string;
  start_local: string;
  end_local: string;
  tz: string;
  end_tz: string;
  all_day: boolean;
  repeat: Repeat | null;
  project: string;
  location: string;
  people: string[];
};
export type Exception = {
  day: string;
  kind: 'moved' | 'skipped';
  title: string | null;
  start_local: string | null;
  reason: string;
};
export type ClockChange = { date: string; time: string; text: string };
export type EventDetail = EventFields & {
  id: string;
  version: number;
  updated_at: string;
  deleted_at: string | null;
  repeat_words: string;
  exceptions: Exception[];
  clock_change: ClockChange | null;
};
export type Understood = { start: string; end: string; repeat: Repeat | null; tz: string; words: string };
export type Check = {
  clashes: { title: string; start: string }[];
  clash_count: number;
  user_time: string;
  clock_change: ClockChange | null;
  skipped_hour: string | null;
};
export type Scope = 'this' | 'following' | 'all';

export const calendarApi = api.injectEndpoints({
  endpoints: (b) => ({
    events: b.query<{ items: Occurrence[]; revision: number }, { start: string; end: string }>({
      query: (range) => `/events${qs(range)}`,
      providesTags: ['Events'],
    }),
    event: b.query<EventDetail, string>({ query: (id) => `/events/${id}`, providesTags: ['Events'] }),
    understand: b.query<Understood, { text: string; tz: string }>({
      query: (body) => ({ url: '/events/understand', method: 'POST', body }),
      keepUnusedDataFor: 0,
    }),
    checkEvent: b.query<Check, { ignore: string; body: EventFields }>({
      query: ({ ignore, body }) => ({ url: `/events/check${qs({ ignore })}`, method: 'POST', body }),
      providesTags: ['Events'],
    }),
    addEvent: b.mutation<EventDetail, EventFields>({
      query: (body) => ({ url: '/events', method: 'POST', body, saveKey: 'event' }),
      invalidatesTags: (r) => (r ? ['Events', 'Status'] : []),
    }),
    saveEvent: b.mutation<
      EventDetail,
      { id: string; body: EventFields & { version: number; scope: Scope; day: string } }
    >({
      query: ({ id, body }) => ({ url: `/events/${id}`, method: 'PUT', body, saveKey: 'event' }),
      invalidatesTags: (r) => (r ? ['Events', 'Status'] : []),
    }),
    deleteEvent: b.mutation<unknown, { id: string; scope: Scope; day: string }>({
      query: ({ id, ...where }) => ({ url: `/events/${id}${qs(where)}`, method: 'DELETE' }),
      invalidatesTags: ['Events'],
    }),
    undoException: b.mutation<EventDetail, { id: string; day: string }>({
      query: ({ id, day }) => ({ url: `/events/${id}/exceptions/${day}`, method: 'DELETE' }),
      invalidatesTags: ['Events'],
    }),
  }),
});
export const {
  useEventsQuery, useEventQuery, useUnderstandQuery, useCheckEventQuery, useAddEventMutation, useSaveEventMutation,
  useDeleteEventMutation, useUndoExceptionMutation,
} = calendarApi; // prettier-ignore
