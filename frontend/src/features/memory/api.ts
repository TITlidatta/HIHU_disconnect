import { api, qs } from '@/api/api';

export type MemoryItem = {
  id: string; text: string; status: 'active' | 'conflict' | 'dropped'; reason: string; source: 'chat' | 'you' | 'mail'; source_title: string; link: string;
  quote: string; merged: string[]; used_by: Record<string, number>; uses: number; used_at: string | null; conflict: { id: string; text: string } | null;
  version: number; created_at: string; updated_at: string;
}; // prettier-ignore

export const memoryApi = api.injectEndpoints({
  endpoints: (b) => ({
    memory: b.query<{ items: MemoryItem[]; revision: number }, string>({
      query: (q) => `/memory${qs({ q })}`,
      providesTags: ['Memory'],
    }),
    addMemory: b.mutation<MemoryItem & { result: 'added' | 'merged' | 'conflict' }, string>({
      query: (text) => ({ url: '/memory', method: 'POST', body: { text }, timeout: 120_000 }),
      invalidatesTags: (r) => (r ? ['Memory'] : []),
    }),
    editMemory: b.mutation<MemoryItem, { id: string; text: string; version: number }>({
      query: ({ id, ...body }) => ({ url: `/memory/${id}`, method: 'PUT', body }),
      invalidatesTags: ['Memory'],
    }),
    deleteMemory: b.mutation<unknown, string>({
      query: (id) => ({ url: `/memory/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Memory'],
    }),
    chooseMemory: b.mutation<MemoryItem, { id: string; keep: string }>({
      query: ({ id, keep }) => ({ url: `/memory/${id}/choose`, method: 'POST', body: { keep } }),
      invalidatesTags: ['Memory'],
    }),
    restoreMemory: b.mutation<MemoryItem, string>({
      query: (id) => ({ url: `/memory/${id}/restore`, method: 'POST' }),
      invalidatesTags: ['Memory'],
    }),
    cleanMemory: b.mutation<{ merged: number; conflicts: number; dropped: number }, void>({
      query: () => ({ url: '/memory/clean', method: 'POST', timeout: 180_000 }),
      invalidatesTags: ['Memory', 'Usage'],
    }),
  }),
});
export const {
  useMemoryQuery, useAddMemoryMutation, useEditMemoryMutation, useDeleteMemoryMutation, useChooseMemoryMutation, useRestoreMemoryMutation,
  useCleanMemoryMutation,
} = memoryApi; // prettier-ignore
