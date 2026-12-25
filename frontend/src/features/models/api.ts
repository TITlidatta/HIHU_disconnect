import { api } from '@/api/api';

export type Model = {
  id: string; label: string; provider: string; input_nano: number; output_nano: number; context: number; long_from: number; long_input_nano: number;
  long_output_nano: number; place: number | null; status: 'available' | 'unavailable' | 'unknown' | 'no_key'; why: string; at: string | null;
}; // prettier-ignore
export type DefaultCheck = {
  ok: boolean;
  default: string;
  checks: { label: string; ok: boolean; detail: string }[];
};

export const modelsApi = api.injectEndpoints({
  endpoints: (b) => ({
    models: b.query<{ items: Model[]; timeout: number }, void>({
      query: () => '/models',
      providesTags: ['Models'],
    }),
    makeDefault: b.mutation<DefaultCheck, string>({
      query: (model) => ({ url: '/models/default', method: 'POST', body: { model }, timeout: 40_000 }),
      invalidatesTags: ['Models', 'Usage'],
    }),
    setOrder: b.mutation<unknown, string[]>({
      query: (models) => ({ url: '/models/order', method: 'PUT', body: { models } }),
      invalidatesTags: ['Models'],
    }),
    refreshModels: b.mutation<unknown, void>({
      query: () => ({ url: '/models/refresh', method: 'POST', timeout: 40_000 }),
      invalidatesTags: ['Models'],
    }),
  }),
});
export const { useModelsQuery, useMakeDefaultMutation, useSetOrderMutation, useRefreshModelsMutation } =
  modelsApi;
