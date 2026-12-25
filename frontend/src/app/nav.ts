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
  ],
  [{ to: '/settings', label: 'Settings', icon: 'settings' }],
];
export const allNav = () => navGroups.flat();
export const current = (path: string) =>
  allNav().find((i) => [i.to, ...(i.also ?? [])].some((p) => path === p || path.startsWith(`${p}/`)));
