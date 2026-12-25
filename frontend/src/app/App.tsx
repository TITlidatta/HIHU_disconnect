import { lazy, useEffect } from 'react';
import { createBrowserRouter, Navigate, RouterProvider, useRouteError, type RouteObject } from 'react-router';
import { useAppSelector } from '@/store';
import { useScreenCrashedMutation } from '@/api/system';
import { Connect } from '@/features/connect/Connect';
import { Button } from '@/ui/kit';
import { StatePanel } from '@/ui/states';
import { Shell } from './Shell';

const Settings = lazy(() => import('@/features/settings/Settings'));
const Chat = lazy(() => import('@/features/chat/Chat'));
const Tasks = lazy(() => import('@/features/tasks/Tasks'));
const Notes = lazy(() => import('@/features/notes/Notes'));
const NoteHistory = lazy(() => import('@/features/notes/NoteHistory'));
const Calendar = lazy(() => import('@/features/calendar/Calendar'));
const Documents = lazy(() => import('@/features/documents/Documents'));
const Ask = lazy(() => import('@/features/documents/Ask'));
const DocQuality = lazy(() => import('@/features/documents/Quality'));
const Runs = lazy(() => import('@/features/runs/Runs'));
const Run = lazy(() => import('@/features/runs/Run'));
const CompareRuns = lazy(() => import('@/features/runs/Compare'));
const Assistants = lazy(() => import('@/features/assistants/Assistants'));
const AskBox = lazy(() => import('@/features/assistants/AskBox'));
const Workflows = lazy(() => import('@/features/workflows/Workflows'));
const Builder = lazy(() => import('@/features/workflows/Builder'));
const WorkflowHistory = lazy(() => import('@/features/workflows/History'));
const Meetings = lazy(() => import('@/features/assistants/Meetings'));
const Present = lazy(() => import('@/features/assistants/Present'));
const Memory = lazy(() => import('@/features/memory/Memory'));
const Approvals = lazy(() => import('@/features/safety/Approvals'));
const Rules = lazy(() => import('@/features/safety/Rules'));
const Audit = lazy(() => import('@/features/safety/Audit'));
const Privacy = lazy(() => import('@/features/safety/Privacy'));
const Models = lazy(() => import('@/features/models/Models'));
const Usage = lazy(() => import('@/features/usage/Usage'));
const Report = lazy(() => import('@/features/usage/Report'));
const Quality = lazy(() => import('@/features/quality/Quality'));
const Jobs = lazy(() => import('@/features/jobs/Jobs'));
const Schedule = lazy(() => import('@/features/jobs/Schedule'));
const Files = lazy(() => import('@/features/files/Files'));

/** Tells the backend which kind of error it was and on which screen, nothing else. */
function Crashed() {
  const error = useRouteError();
  const [tell] = useScreenCrashedMutation();
  useEffect(() => {
    const kind = error instanceof Error && /^[A-Za-z]{1,80}$/.test(error.name) ? error.name : 'Error';
    void tell({ error: kind, screen: location.pathname });
  }, [error, tell]);
  return (
    <main role="alert">
      <StatePanel
        art="error"
        title="This screen stopped working"
        text="Your data is safe in the backend. Reload to carry on."
      >
        <Button variant="primary" icon="refresh-cw" onClick={() => location.reload()}>
          Reload
        </Button>
      </StatePanel>
    </main>
  );
}
const NotFound = () => (
  <>
    <h1 className="sr-only">Not found</h1>
    <StatePanel art="missing" title="This page does not exist" text="Pick an area on the left to carry on." />
  </>
);

export const routes: RouteObject[] = [
  {
    element: <Shell />,
    errorElement: <Crashed />,
    children: [
      { index: true, element: <Navigate to="/chat" replace /> },
      { path: 'chat/:id?', element: <Chat /> },
      { path: 'tasks/:id?', element: <Tasks /> },
      { path: 'notes/:id?', element: <Notes /> },
      { path: 'notes/:id/history', element: <NoteHistory /> },
      { path: 'calendar/:view?', element: <Calendar /> },
      { path: 'jobs', element: <Jobs /> },
      { path: 'jobs/schedule', element: <Schedule /> },
      { path: 'files', element: <Files /> },
      { path: 'documents', element: <Documents /> },
      { path: 'documents/ask', element: <Ask /> },
      { path: 'documents/quality', element: <DocQuality /> },
      { path: 'runs', element: <Runs /> },
      { path: 'runs/:id', element: <Run /> },
      { path: 'runs/:id/compare/:other', element: <CompareRuns /> },
      { path: 'ask', element: <AskBox /> },
      { path: 'workflows', element: <Workflows /> },
      { path: 'workflows/:id', element: <Builder /> },
      { path: 'workflows/:id/history', element: <WorkflowHistory /> },
      { path: 'assistants', element: <Assistants /> },
      { path: 'assistants/meetings/:id?', element: <Meetings /> },
      { path: 'assistants/present', element: <Present /> },
      { path: 'approvals', element: <Approvals /> },
      { path: 'rules', element: <Rules /> },
      { path: 'audit', element: <Audit /> },
      { path: 'privacy', element: <Privacy /> },
      { path: 'memory', element: <Memory /> },
      { path: 'usage', element: <Usage /> },
      { path: 'usage/report', element: <Report /> },
      { path: 'quality', element: <Quality /> },
      { path: 'models', element: <Models /> },
      { path: 'settings', element: <Settings /> },
      { path: '*', element: <NotFound /> },
    ],
  },
];
let router: ReturnType<typeof createBrowserRouter> | undefined;

export function App() {
  const { signedIn, theme } = useAppSelector((s) => s.session);
  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
    localStorage.setItem('lumi.theme', theme);
  }, [theme]);
  return signedIn ? <RouterProvider router={(router ??= createBrowserRouter(routes))} /> : <Connect />;
}
