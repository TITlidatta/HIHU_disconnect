import { api, qs } from '@/api/api';
import type { Try } from '@/features/chat/api';

type Part = { cost_nano: number; calls: number; failed: number; tokens: number };
type Group = { name: string; cost_nano: number; calls: number };
export type Usage = {
  today: Part; week: Part; month: Part; failed: Part; budget_nano: number; days: { day: string; cost_nano: number }[]; total_nano: number;
  by_assistant: Group[]; by_model: Group[];
}; // prettier-ignore
export type MessageCost = {
  id: string;
  chat_id: string;
  title: string;
  at: string;
  model: string;
  status: string;
  tries: Try[];
  cost_nano: number;
  tokens: number;
};

export const usageApi = api.injectEndpoints({
  endpoints: (b) => ({
    usage: b.query<Usage, number>({ query: (days) => `/usage${qs({ days })}`, providesTags: ['Usage'] }),
    messageCosts: b.query<{ items: MessageCost[]; total: number; page: number; size: number }, number>({
      query: (page) => `/usage/messages${qs({ page })}`,
      providesTags: ['Usage'],
    }),
  }),
});
export const { useUsageQuery, useMessageCostsQuery } = usageApi;
