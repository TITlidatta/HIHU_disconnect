import { api, qs } from '@/api/api';

export type Folder = { id: string; path: string; mode: 'rw' | 'ro'; added_at: string; exists: boolean };
export type Entry = { name: string; path: string; is_dir: boolean; size: number; modified: string };
export type Listing = {
  path: string;
  folder: string;
  mode: 'rw' | 'ro';
  parent: string | null;
  items: Entry[];
  total: number;
};

export const filesApi = api.injectEndpoints({
  endpoints: (b) => ({
    folders: b.query<{ items: Folder[] }, void>({ query: () => '/folders', providesTags: ['Folders'] }),
    addFolder: b.mutation<Folder, { path: string; mode: 'rw' | 'ro' }>({
      query: (body) => ({ url: '/folders', method: 'POST', body }),
      invalidatesTags: (r) => (r ? ['Folders', 'Files', 'Documents'] : []),
    }),
    removeFolder: b.mutation<unknown, string>({
      query: (id) => ({ url: `/folders/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Folders', 'Files', 'Documents'],
    }),
    files: b.query<Listing, string>({ query: (path) => `/files${qs({ path })}`, providesTags: ['Files'] }),
  }),
});
export const { useFoldersQuery, useAddFolderMutation, useRemoveFolderMutation, useFilesQuery } = filesApi;
