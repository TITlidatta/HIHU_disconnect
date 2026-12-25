import { api } from '@/api/api';
import type { Assistant, Message } from '@/features/chat/api';
import type { IconName } from '@/ui/Icon';

export type ToolKind = 'read' | 'create' | 'change' | 'delete' | 'send';
export type ToolInfo = {
  name: string;
  label: string;
  kind: ToolKind;
  area: string;
  icon: IconName;
  own: boolean;
  fields: { name: string; help: string; required: boolean; many: boolean }[];
};
export type AssistantDraft = Pick<
  Assistant,
  'name' | 'icon' | 'description' | 'instructions' | 'tools' | 'model' | 'enabled'
>;
export type Plugin = {
  id: string; name: string; description: string; version: string; source: string; folder: string; enabled: boolean; permissions: string[]; blocked_by: string;
  tools: { name: string; label: string; kind: ToolKind }[];
}; // prettier-ignore
export type PluginCheck = {
  path: string; name: string; description: string; version: string; files: number; permissions: string[]; replaces: string;
  tools: { label: string; description: string; kind: ToolKind }[];
}; // prettier-ignore
export type Server = {
  id: string; name: string; target: string; mode: 'ask' | 'read'; enabled: boolean; remote: boolean; error: string; usable: number;
  decision: 'allow' | 'ask' | 'block'; blocked_by: string; tools: { name: string; description: string; read_only: boolean }[];
}; // prettier-ignore
export type Pick_ = {
  assistant: string;
  name: string;
  icon: IconName;
  part: string;
  why: string;
  chat_id: string;
  reply_id: string;
  reply: Message | null;
};
export type Ask = { id: string; text: string; picks: Pick_[]; missing: string; at: string };

export const toolsApi = api.injectEndpoints({
  endpoints: (b) => ({
    tools: b.query<{ items: ToolInfo[] }, void>({
      query: () => '/assistants/tools',
      providesTags: ['Assistants'],
    }),
    saveAssistant: b.mutation<Assistant, { id?: string; version?: number; draft: AssistantDraft }>({
      query: ({ id, version, draft }) =>
        id
          ? { url: `/assistants/${id}`, method: 'PUT', body: { ...draft, version } }
          : { url: '/assistants', method: 'POST', body: draft },
      invalidatesTags: (r) => (r ? ['Assistants', 'Rules'] : []),
    }),
    deleteAssistant: b.mutation<unknown, string>({
      query: (id) => ({ url: `/assistants/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Assistants', 'Chats'],
    }),
    plugins: b.query<{ items: Plugin[]; examples: string[] }, void>({
      query: () => '/plugins',
      providesTags: ['Assistants', 'Rules'],
    }),
    checkPlugin: b.mutation<PluginCheck, string>({
      query: (path) => ({ url: '/plugins/check', method: 'POST', body: { path } }),
    }),
    addPlugin: b.mutation<Plugin, string>({
      query: (path) => ({ url: '/plugins', method: 'POST', body: { path } }),
      invalidatesTags: (r) => (r ? ['Assistants'] : []),
    }),
    switchPlugin: b.mutation<Plugin, { id: string; enabled: boolean }>({
      query: ({ id, enabled }) => ({ url: `/plugins/${id}`, method: 'PUT', body: { enabled } }),
      invalidatesTags: ['Assistants'],
    }),
    removePlugin: b.mutation<unknown, string>({
      query: (id) => ({ url: `/plugins/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Assistants'],
    }),
    servers: b.query<{ items: Server[]; examples: { name: string; target: string }[] }, void>({
      query: () => '/servers',
      providesTags: ['Assistants', 'Rules'],
    }),
    addServer: b.mutation<Server, { name: string; target: string; mode: Server['mode'] }>({
      query: (body) => ({ url: '/servers', method: 'POST', body, timeout: 45_000 }),
      invalidatesTags: (r) => (r ? ['Assistants'] : []),
    }),
    editServer: b.mutation<Server, { id: string; mode: Server['mode']; enabled: boolean }>({
      query: ({ id, ...body }) => ({ url: `/servers/${id}`, method: 'PUT', body }),
      invalidatesTags: ['Assistants'],
    }),
    refreshServer: b.mutation<Server, string>({
      query: (id) => ({ url: `/servers/${id}/refresh`, method: 'POST', timeout: 45_000 }),
      invalidatesTags: ['Assistants'],
    }),
    removeServer: b.mutation<unknown, string>({
      query: (id) => ({ url: `/servers/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Assistants'],
    }),
    asks: b.query<{ items: Ask[]; lessons: number }, void>({
      query: () => '/asks',
      providesTags: [{ type: 'Assistants', id: 'asks' }],
    }),
    ask: b.mutation<Ask, string>({
      query: (text) => ({ url: '/asks', method: 'POST', body: { text }, timeout: 180_000 }),
      invalidatesTags: (r) =>
        r
          ? [
              { type: 'Assistants', id: 'asks' },
              { type: 'Chats', id: 'list' },
            ]
          : [],
    }),
    moveAsk: b.mutation<Ask, { id: string; wrong: string; right: string }>({
      query: ({ id, ...body }) => ({ url: `/asks/${id}/move`, method: 'POST', body }),
      invalidatesTags: (r) => (r ? [{ type: 'Assistants', id: 'asks' }, 'Chats'] : []),
    }),
    forgetLessons: b.mutation<unknown, void>({
      query: () => ({ url: '/asks/lessons', method: 'DELETE' }),
      invalidatesTags: [{ type: 'Assistants', id: 'asks' }],
    }),
  }),
});
export const {
  useToolsQuery, useSaveAssistantMutation, useDeleteAssistantMutation, usePluginsQuery, useCheckPluginMutation, useAddPluginMutation, useSwitchPluginMutation,
  useRemovePluginMutation, useServersQuery, useAddServerMutation, useEditServerMutation, useRefreshServerMutation, useRemoveServerMutation, useAsksQuery,
  useAskMutation, useMoveAskMutation, useForgetLessonsMutation,
} = toolsApi; // prettier-ignore
