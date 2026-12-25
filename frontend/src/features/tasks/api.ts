import { api, qs } from '@/api/api';

export type Priority = 'high' | 'medium' | 'low';
export type Task = {
  id: string;
  title: string;
  notes: string;
  project: string;
  priority: Priority;
  due_at: string | null;
  done: boolean;
  version: number;
  updated_at: string;
  deleted_at: string | null;
};
export type TaskFields = Pick<Task, 'title' | 'notes' | 'project' | 'priority' | 'due_at'>;
export type TaskQuery = {
  q: string;
  status: 'open' | 'today' | 'done' | 'all';
  project: string;
  sort: string;
  page: number;
  size: number;
};
export type TaskPage = {
  items: Task[];
  total: number;
  page: number;
  size: number;
  counts: { all: number; open: number };
  projects: string[];
  revision: number;
};

export const tasksApi = api.injectEndpoints({
  endpoints: (b) => ({
    tasks: b.query<TaskPage, TaskQuery>({ query: (p) => `/tasks${qs(p)}`, providesTags: ['Tasks'] }),
    task: b.query<Task, string>({ query: (id) => `/tasks/${id}`, providesTags: ['Tasks'] }),
    addTask: b.mutation<Task, TaskFields>({
      query: (body) => ({ url: '/tasks', method: 'POST', body, saveKey: 'task' }),
      invalidatesTags: (r) => (r ? ['Tasks', 'Status'] : []),
    }),
    saveTask: b.mutation<Task, Task>({
      query: ({ id, ...body }) => ({ url: `/tasks/${id}`, method: 'PUT', body, saveKey: 'task' }),
      // The tick box answers at once and goes back if the save fails.
      async onQueryStarted(task, { dispatch, queryFulfilled, getState }) {
        const undo = tasksApi.util
          .selectInvalidatedBy(getState(), ['Tasks'])
          .filter((e) => e.endpointName === 'tasks')
          .map((e) =>
            dispatch(
              tasksApi.util.updateQueryData('tasks', e.originalArgs as TaskQuery, (d) => {
                const row = d.items.find((t) => t.id === task.id);
                if (row) row.done = task.done;
              }),
            ),
          );
        await queryFulfilled.catch(() => undo.forEach((u) => u.undo()));
      },
      invalidatesTags: (r) => (r ? ['Tasks', 'Status'] : []),
    }),
    deleteTask: b.mutation<Task, string>({
      query: (id) => ({ url: `/tasks/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Tasks', 'Status'],
    }),
    restoreTask: b.mutation<Task, string>({
      query: (id) => ({ url: `/tasks/${id}/restore`, method: 'POST' }),
      invalidatesTags: ['Tasks', 'Status'],
    }),
  }),
});
export const {
  useTasksQuery,
  useTaskQuery,
  useLazyTaskQuery,
  useAddTaskMutation,
  useSaveTaskMutation,
  useDeleteTaskMutation,
  useRestoreTaskMutation,
} = tasksApi;
