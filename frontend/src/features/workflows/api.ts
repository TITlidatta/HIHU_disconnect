import { api } from '@/api/api';
import type { RunItem, RunStatus } from '@/features/runs/api';
import type { Graph, Issue } from './graph';

export type WorkflowItem = {
  id: string; name: string; version: number; enabled: boolean; steps: number; starts: string[]; problems: number; updated_at: string; next_at: string | null;
  last_run: { id: number; status: RunStatus; started_at: string } | null;
}; // prettier-ignore
export type Workflow = WorkflowItem & { graph: Graph; issues: Issue[]; simulated: boolean };
export type Version = { n: number; note: string; at: string; text: string; current: boolean };
export type WorkflowRun = RunItem & { version: number; trigger: string; simulated: boolean; note: string };

export const workflowsApi = api.injectEndpoints({
  endpoints: (b) => ({
    workflows: b.query<{ items: WorkflowItem[] }, void>({
      query: () => '/workflows',
      providesTags: ['Workflows'],
    }),
    workflow: b.query<Workflow, string>({ query: (id) => `/workflows/${id}`, providesTags: ['Workflows'] }),
    addWorkflow: b.mutation<Workflow, { name: string; graph?: Graph }>({
      query: (body) => ({ url: '/workflows', method: 'POST', body }),
      invalidatesTags: (r) => (r ? ['Workflows'] : []),
    }),
    saveWorkflow: b.mutation<
      Workflow,
      { id: string; name: string; graph: Graph; version: number; note: string }
    >({
      query: ({ id, ...body }) => ({ url: `/workflows/${id}`, method: 'PUT', body }),
      // Also after a conflict, so the newer version is there to look at.
      invalidatesTags: ['Workflows', 'Rules'],
    }),
    deleteWorkflow: b.mutation<unknown, string>({
      query: (id) => ({ url: `/workflows/${id}`, method: 'DELETE' }),
      invalidatesTags: (r) => (r ? ['Workflows'] : []),
    }),
    switchWorkflow: b.mutation<Workflow, { id: string; on: boolean }>({
      query: ({ id, on }) => ({ url: `/workflows/${id}/enabled`, method: 'PUT', body: { on } }),
      invalidatesTags: ['Workflows'],
    }),
    switchTrigger: b.mutation<Workflow, { id: string; trigger: string; on: boolean }>({
      query: ({ id, trigger, on }) => ({
        url: `/workflows/${id}/triggers/${trigger}`,
        method: 'PUT',
        body: { on },
      }),
      invalidatesTags: ['Workflows'],
    }),
    checkWorkflow: b.query<{ issues: Issue[] }, { graph: Graph; workflow_id: string }>({
      query: (body) => ({ url: '/workflows/check', method: 'POST', body }),
      providesTags: ['Assistants', 'Workflows'],
      keepUnusedDataFor: 5,
    }),
    simulateWorkflow: b.mutation<
      { run: number },
      { graph: Graph; workflow_id: string; name: string; version: number }
    >({
      query: (body) => ({ url: '/workflows/simulate', method: 'POST', body }),
      invalidatesTags: ['Runs', 'Jobs'],
    }),
    versions: b.query<{ items: Version[] }, string>({
      query: (id) => `/workflows/${id}/versions`,
      providesTags: ['Workflows'],
    }),
    restoreVersion: b.mutation<Workflow, { id: string; n: number }>({
      query: ({ id, n }) => ({ url: `/workflows/${id}/restore/${n}`, method: 'POST' }),
      invalidatesTags: ['Workflows'],
    }),
    workflowRuns: b.query<{ items: WorkflowRun[] }, string>({
      query: (id) => `/workflows/${id}/runs`,
      providesTags: ['Workflows', 'Runs'],
    }),
    runWorkflow: b.mutation<{ run: number }, { id: string; anyway: boolean }>({
      query: ({ id, anyway }) => ({ url: `/workflows/${id}/run`, method: 'POST', body: { anyway } }),
      invalidatesTags: (r) => (r ? ['Workflows', 'Runs', 'Jobs'] : []),
    }),
  }),
});
export const {
  useWorkflowsQuery, useWorkflowQuery, useAddWorkflowMutation, useSaveWorkflowMutation, useDeleteWorkflowMutation, useSwitchWorkflowMutation,
  useSwitchTriggerMutation, useCheckWorkflowQuery, useSimulateWorkflowMutation, useVersionsQuery, useRestoreVersionMutation, useWorkflowRunsQuery,
  useRunWorkflowMutation,
} = workflowsApi; // prettier-ignore
