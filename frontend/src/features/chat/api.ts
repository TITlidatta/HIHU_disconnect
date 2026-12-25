import { api, qs } from '@/api/api';
import type { IconName } from '@/ui/Icon';

export type ChatInfo = {
  id: string;
  title: string;
  assistant: string;
  created_at: string;
  updated_at: string;
};
export type ActionCard = {
  key: string;
  icon: IconName;
  title: string;
  text: string;
  link: string;
  action: string;
  status: 'running' | 'waiting' | 'done' | 'failed' | 'denied' | 'blocked' | 'would';
  approval?: string;
};
export type ReplyError = {
  code?: string;
  message: string;
  hint: string;
  tries?: { model: string; reason: string }[];
};
export type Message = {
  id: string;
  chat_id: string;
  role: 'user' | 'assistant';
  text: string;
  status: 'streaming' | 'finished' | 'stopped' | 'dropped' | 'failed';
  assistant: string;
  model: string;
  cards: ActionCard[];
  files: { id: string; name: string }[];
  error: ReplyError | null;
  extra: Record<string, unknown>;
  resumed: boolean;
  tokens: number;
  cost_nano: number;
  at: string;
};
export type Try = {
  id: string; model: string; status: 'ok' | 'failed' | 'stopped' | 'dropped'; error: string; input_tokens: number; output_tokens: number;
  cost_nano: number; ms: number; estimated: number;
}; // prettier-ignore
export type Assistant = {
  id: string; name: string; icon: IconName; description: string; instructions: string; tools: string[]; model: string;
  builtin: boolean; enabled: boolean; version: number; permissions: string[];
}; // prettier-ignore
export type ChatDetail = ChatInfo & { messages: Message[] };

export const chatApi = api.injectEndpoints({
  endpoints: (b) => ({
    assistants: b.query<{ items: Assistant[] }, void>({
      query: () => '/assistants',
      providesTags: ['Assistants'],
    }),
    chats: b.query<{ items: ChatInfo[] }, void>({
      query: () => `/chats${qs({ size: 100 })}`,
      providesTags: [{ type: 'Chats', id: 'list' }],
    }),
    chat: b.query<ChatDetail, string>({
      query: (id) => `/chats/${id}`,
      providesTags: (_r, _e, id) => [{ type: 'Chats', id }],
    }),
    addChat: b.mutation<ChatInfo, string>({
      query: (assistant) => ({ url: '/chats', method: 'POST', body: { assistant } }),
      invalidatesTags: (r) => (r ? [{ type: 'Chats', id: 'list' }] : []),
    }),
    renameChat: b.mutation<ChatInfo, { id: string; title: string }>({
      query: ({ id, title }) => ({ url: `/chats/${id}`, method: 'PUT', body: { title } }),
      invalidatesTags: ['Chats'],
    }),
    deleteChat: b.mutation<unknown, string>({
      query: (id) => ({ url: `/chats/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Chats'],
    }),
    sendMessage: b.mutation<
      { message: Message; reply: Message },
      { chat: string; text: string; files: Message['files']; assistant: string }
    >({
      query: ({ chat, ...body }) => ({ url: `/chats/${chat}/messages`, method: 'POST', body }),
    }),
    stopReply: b.mutation<Message, string>({
      query: (id) => ({ url: `/replies/${id}/stop`, method: 'POST' }),
    }),
    againReply: b.mutation<Message, { id: string; how: 'continue' | 'retry' }>({
      query: ({ id, how }) => ({ url: `/replies/${id}/${how}`, method: 'POST' }),
    }),
    replyCost: b.query<{ tries: Try[]; cost_nano: number; tokens: number }, string>({
      query: (id) => `/replies/${id}`,
      keepUnusedDataFor: 0,
    }),
  }),
});
export const {
  useAssistantsQuery, useChatsQuery, useChatQuery, useAddChatMutation, useRenameChatMutation, useDeleteChatMutation, useSendMessageMutation,
  useStopReplyMutation, useAgainReplyMutation, useReplyCostQuery,
} = chatApi; // prettier-ignore
