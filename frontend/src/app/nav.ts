import type { IconName } from '@/ui/Icon';

export type NavItem = {
  to: string;
  label: string;
  icon: IconName;
  badge?: 'active_jobs' | 'pending_approvals';
  also?: string[];
};
export const navGroups: NavItem[][] = [
  [{ to: '/chat', label: 'Chat', icon: 'message-square' }],
  [
    { to: '/tasks', label: 'Tasks', icon: 'list-checks' },
    { to: '/notes', label: 'Notes', icon: 'sticky-note' },
    { to: '/calendar', label: 'Calendar', icon: 'calendar' },
    { to: '/files', label: 'Files', icon: 'folder-open' },
  ],
  [{ to: '/documents', label: 'Documents', icon: 'book-open' }],
  [
    { to: '/jobs', label: 'Jobs', icon: 'timer', badge: 'active_jobs' },
    { to: '/runs', label: 'Runs', icon: 'git-branch' },
    { to: '/workflows', label: 'Workflows', icon: 'workflow' },
    { to: '/assistants', label: 'Assistants', icon: 'bot', also: ['/ask'] },
  ],
  [
    { to: '/approvals', label: 'Approvals', icon: 'shield-check', badge: 'pending_approvals' },
    { to: '/rules', label: 'Rules', icon: 'sliders-horizontal' },
    { to: '/audit', label: 'Audit', icon: 'scroll-text', also: ['/privacy'] },
    { to: '/memory', label: 'Memory', icon: 'brain' },
  ],
  [
    { to: '/usage', label: 'Usage & cost', icon: 'coins', also: ['/quality'] },
    { to: '/models', label: 'Models', icon: 'cpu' },
    { to: '/settings', label: 'Settings', icon: 'settings' },
  ],
];
export const allNav = () => navGroups.flat();
export const current = (path: string) =>
  allNav().find((i) => [i.to, ...(i.also ?? [])].some((p) => path === p || path.startsWith(`${p}/`)));
