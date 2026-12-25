import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { asProblem } from '@/api/http';
import { cx } from '@/lib/cx';
import { dayWords } from '@/lib/datetime';
import { useDebounced, useStale, useZone } from '@/lib/hooks';
import { useToast } from '@/store';
import { Button, Chip, IconButton, kit, PageHead, Pagination, SearchBox, Select } from '@/ui/kit';
import { ProjectTag } from '@/ui/ProjectTag';
import { Loaded, StaleStrip, StatePanel } from '@/ui/states';
import { useSaveTaskMutation, useTaskQuery, useTasksQuery, type Task, type TaskQuery } from './api';
import { TaskPanel } from './TaskPanel';
import s from './tasks.module.scss';

const sorts = [
  { value: 'due', label: 'Due date ↑' },
  { value: '-due', label: 'Due date ↓' },
  { value: 'priority', label: 'Priority' },
  { value: 'title', label: 'Title' },
  { value: 'updated', label: 'Last changed' },
];

export default function Tasks() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const zone = useZone();
  const toast = useToast();
  const [typed, setTyped] = useState(params.get('q') ?? '');
  const q = useDebounced(typed);
  const status = (params.get('status') ?? 'open') as TaskQuery['status'];
  const project = params.get('project') ?? '';
  const sort = params.get('sort') ?? 'due';
  const page = Number(params.get('page') ?? 1);
  const query = useTasksQuery({ q, status, project, sort, page: q === typed ? page : 1, size: 20 });
  const [save] = useSaveTaskMutation();
  const open = useTaskQuery(id ?? '', { skip: !id || id === 'new' });
  const stale = useStale('tasks', query.data?.revision, query.isFetching);

  const set = (values: Record<string, string>) =>
    setParams(
      (p) => {
        p.delete('page');
        for (const [k, v] of Object.entries(values))
          if (v) p.set(k, v);
          else p.delete(k);
        return p;
      },
      { replace: true },
    );
  const search = `?${params.toString()}`;
  const toggle = async (t: Task) => {
    const r = await save({ ...t, done: !t.done });
    if (!r.error) return;
    const p = asProblem(r.error);
    toast('bad', p.kind === 'conflict' ? 'This task changed elsewhere. The list was refreshed.' : p.message);
    if (p.kind === 'conflict') void query.refetch();
  };
  const clear = () => {
    setTyped('');
    set({ q: '', status: 'all', project: '' });
  };

  return (
    <div className={cx(s.layout, id && s.withPanel)}>
      <div className={s.col}>
        <PageHead
          title="Tasks"
          sub={query.data ? `${query.data.counts.all} tasks · ${query.data.counts.open} open` : ' '}
        >
          <Button variant="primary" icon="plus" onClick={() => void navigate(`/tasks/new${search}`)}>
            New task
          </Button>
        </PageHead>
        <div className={s.filters}>
          <SearchBox label="Search tasks" value={typed} onChange={setTyped} />
          {(['open', 'today', 'done'] as const).map((v) => (
            <Chip key={v} on={status === v} onClick={() => set({ status: status === v ? 'all' : v })}>
              {{ open: 'Open', today: 'Due today', done: 'Done' }[v]}
            </Chip>
          ))}
          <Select
            label="Project"
            prefix="Project"
            value={project}
            onChange={(v) => set({ project: v })}
            options={[
              { value: '', label: 'All' },
              ...(query.data?.projects ?? []).map((p) => ({ value: p, label: p })),
            ]}
          />
          <Select
            label="Sort"
            prefix="Sort"
            value={sort}
            onChange={(v) => set({ sort: v })}
            options={sorts}
          />
        </div>
        <div className={kit.tableWrap}>
          {stale && <StaleStrip onRefresh={() => void query.refetch()} />}
          <Loaded query={query} what="tasks" rows={8}>
            {(data) =>
              data.items.length === 0 ? (
                data.counts.all === 0 ? (
                  <StatePanel art="list" title="No tasks yet" text="Add one, or ask Lumi in Chat.">
                    <Button variant="primary" icon="plus" onClick={() => void navigate('/tasks/new')}>
                      New task
                    </Button>
                  </StatePanel>
                ) : (
                  <StatePanel
                    art="search"
                    title={q ? `No matches for “${q}”` : 'Nothing here'}
                    text="Try fewer words or remove a filter."
                  >
                    <Button onClick={clear}>Clear filters</Button>
                  </StatePanel>
                )
              ) : (
                <>
                  <table className={kit.table}>
                    <thead>
                      <tr>
                        <th>
                          <span className="sr-only">Done</span>
                        </th>
                        <th>Task</th>
                        <th>Project</th>
                        <th>Due</th>
                        <th>Priority</th>
                        <th>
                          <span className="sr-only">Open</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.items.map((t) => {
                        const late = !t.done && t.due_at !== null && Date.parse(t.due_at) < Date.now();
                        const edit = () => void navigate(`/tasks/${t.id}${search}`);
                        return (
                          <tr key={t.id} aria-selected={t.id === id}>
                            <td>
                              <input
                                type="checkbox"
                                className={kit.check}
                                checked={t.done}
                                aria-label={`Done: ${t.title}`}
                                onChange={() => void toggle(t)}
                              />
                            </td>
                            <td>
                              <button type="button" className={cx(s.title, t.done && s.done)} onClick={edit}>
                                {t.title}
                              </button>
                            </td>
                            <td>
                              <ProjectTag name={t.project} />
                            </td>
                            <td className={cx(late && s.late)}>
                              {t.due_at ? dayWords(t.due_at, zone) : '—'}
                              {late && <span className="sr-only"> (late)</span>}
                            </td>
                            <td>
                              <span className={s.priority} data-level={t.priority}>
                                {t.priority}
                              </span>
                            </td>
                            <td>
                              <IconButton label={`Open ${t.title}`} icon="chevron-right" onClick={edit} />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <Pagination
                    page={data.page}
                    size={data.size}
                    total={data.total}
                    note={`sorted by ${sorts
                      .find((x) => x.value === sort)
                      ?.label.replace(/ .$/, '')
                      .toLowerCase()}`}
                    onPage={(p) => set({ page: String(p) })}
                  />
                </>
              )
            }
          </Loaded>
        </div>
      </div>
      {id === 'new' && (
        <TaskPanel
          key="new"
          task={null}
          projects={query.data?.projects ?? []}
          onClose={() => void navigate(`/tasks${search}`)}
        />
      )}
      {id && id !== 'new' && (
        <div>
          <Loaded query={open} what="this task">
            {(t) => (
              <TaskPanel
                key={t.id}
                task={t}
                projects={query.data?.projects ?? []}
                onClose={() => void navigate(`/tasks${search}`)}
              />
            )}
          </Loaded>
        </div>
      )}
    </div>
  );
}
