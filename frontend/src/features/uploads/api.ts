import { api } from '@/api/api';

export type Upload = {
  id: string;
  name: string;
  size: number;
  received: number;
  status: 'uploading' | 'paused' | 'importing' | 'done' | 'blocked' | 'cancelled';
  reason: string;
  at: string;
  progress: number | null;
  note: string | null;
};
export const uploadsApi = api.injectEndpoints({
  endpoints: (b) => ({
    uploads: b.query<{ items: Upload[]; piece: number }, void>({
      query: () => '/uploads',
      providesTags: ['Uploads'],
    }),
    startUpload: b.mutation<Upload, { name: string; size: number }>({
      query: (body) => ({ url: '/uploads', method: 'POST', body }),
      invalidatesTags: ['Uploads'],
    }),
    pauseUpload: b.mutation<Upload, string>({
      query: (id) => ({ url: `/uploads/${id}/pause`, method: 'POST' }),
      invalidatesTags: ['Uploads'],
    }),
    cancelUpload: b.mutation<unknown, string>({
      query: (id) => ({ url: `/uploads/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Uploads', 'Jobs'],
    }),
  }),
});
export const { useUploadsQuery, usePauseUploadMutation, useCancelUploadMutation } = uploadsApi;
