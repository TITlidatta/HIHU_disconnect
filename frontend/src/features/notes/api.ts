import { api, qs } from '@/api/api';

export type Note = {
  id: string;
  title: string;
  body: string;
  project: string;
  tags: string[];
  pinned: boolean;
  version: number;
  versions: number;
  updated_at: string;
  deleted_at: string | null;
};
export type NoteHit = Omit<Note, 'body' | 'versions'> & { snippet: string; marked_title: string };
export type NoteQuery = { q: string; view: 'all' | 'pinned'; page: number; size: number };
export type NotePage = {
  items: NoteHit[];
  total: number;
  page: number;
  size: number;
  counts: { all: number; pinned: number; trash: number };
  revision: number;
};
export type Version = {
  note_id: string;
  version: number;
  title: string;
  body: string;
  author: string;
  reason: string;
  at: string;
};
export type NoteSave = Pick<Note, 'id' | 'title' | 'body' | 'project' | 'tags' | 'pinned' | 'version'> & {
  reason?: string;
};
export type TrashItem = { id: string; title: string; deleted_at: string; kind: 'task' | 'note' | 'event' };

export const notesApi = api.injectEndpoints({
  endpoints: (b) => ({
    notes: b.query<NotePage, NoteQuery>({ query: (p) => `/notes${qs(p)}`, providesTags: ['Notes'] }),
    note: b.query<Note, string>({
      query: (id) => `/notes/${id}`,
      providesTags: (_r, _e, id) => [{ type: 'Notes', id }],
    }),
    addNote: b.mutation<Note, Partial<Note>>({
      query: (body) => ({ url: '/notes', method: 'POST', body }),
      invalidatesTags: ['Notes'],
    }),
    saveNote: b.mutation<Note, NoteSave>({
      query: ({ id, ...body }) => ({ url: `/notes/${id}`, method: 'PUT', body, saveKey: `note-${id}` }),
      invalidatesTags: (r) => (r ? ['Notes', 'Status'] : []),
    }),
    deleteNote: b.mutation<Note, string>({
      query: (id) => ({ url: `/notes/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Notes'],
    }),
    versions: b.query<{ note: Note; items: Version[] }, string>({
      query: (id) => `/notes/${id}/versions`,
      providesTags: ['Notes'],
    }),
    restoreVersion: b.mutation<Note, { id: string; version: number }>({
      query: ({ id, version }) => ({ url: `/notes/${id}/versions/${version}/restore`, method: 'POST' }),
      invalidatesTags: ['Notes'],
    }),
    trash: b.query<{ items: TrashItem[]; days: number }, void>({
      query: () => '/trash',
      providesTags: ['Notes', 'Tasks', 'Events'],
    }),
    restoreItem: b.mutation<{ ok: boolean }, TrashItem>({
      query: ({ kind, id }) => ({ url: `/trash/${kind}/${id}/restore`, method: 'POST' }),
      invalidatesTags: ['Notes', 'Tasks', 'Events'],
    }),
  }),
});
export const {
  useNotesQuery, useNoteQuery, useAddNoteMutation, useSaveNoteMutation, useDeleteNoteMutation, useVersionsQuery,
  useRestoreVersionMutation, useTrashQuery, useRestoreItemMutation,
} = notesApi; // prettier-ignore
