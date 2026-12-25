import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { api } from '@/api/api';
import { forgetToken } from '@/api/connection';
import { useStatusQuery } from '@/api/system';
import { cx } from '@/lib/cx';
import { ago } from '@/lib/datetime';
import { usd } from '@/lib/money';
import { useDryRunMutation } from '@/features/safety/api';
import { useAppDispatch, useAppSelector } from '@/store';
import { signedOut } from '@/store/session';
import { useLayer } from '@/ui/Dialog';
import { Icon } from '@/ui/Icon';
import { Avatar, Button, Kbd } from '@/ui/kit';
import { SkeletonRows } from '@/ui/states';
import { Banner, bannersFor, type BannerItem } from './Banner';
import { current, navGroups } from './nav';
import s from './shell.module.scss';
import { listen } from './shortcuts';
import { Notifier } from './Notifier';
import { Toasts } from './Toasts';

const loadPalette = () => import('./Palette');
const Palette = lazy(loadPalette);
const Shortcuts = lazy(() => loadPalette().then((m) => ({ default: m.Shortcuts })));
const ApprovalPopup = lazy(() => import('@/features/safety/ApprovalDialog'));

/** Polls often while work is running or the link is down, calmly otherwise. */
export function useStatus() {
  const link = useAppSelector((x) => x.session.link);
  const [every, setEvery] = useState(15_000);
  const query = useStatusQuery(undefined, { pollingInterval: every });
  const busy = Boolean(query.data && (query.data.active_jobs || query.data.pending_approvals));
  useEffect(
    () => setEvery(link === 'offline' || link === 'reconnecting' ? 5000 : busy ? 2000 : 15_000),
    [link, busy],
  );
  return query;
}

function StatusPill({ banners, onRetry }: { banners: BannerItem[]; onRetry: () => void }) {
  const { address, link, since } = useAppSelector((x) => x.session);
  const { data } = useStatusQuery();
  const [open, setOpen] = useState(false);
  const dispatch = useAppDispatch();
  useLayer(() => setOpen(false), open);
  const [tone, text] =
    link === 'offline'
      ? ['bad', 'Not reachable']
      : link === 'reconnecting'
        ? ['warn', 'Reconnecting…']
        : link === 'token'
          ? ['warn', 'Token rejected']
          : data && !data.llm_key
            ? ['warn', 'LLM key missing']
            : ['ok', `Connected · ${address}`];
  const forget = () => {
    forgetToken();
    dispatch(signedOut());
    dispatch(api.util.resetApiState());
  };
  return (
    <div className={s.menuWrap}>
      <span role="status" className="sr-only">
        {text}
      </span>
      <button
        type="button"
        className={cx(s.pill, s[`pill_${tone}`])}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen(!open)}
      >
        {text}
      </button>
      {open && (
        <div className={s.menu}>
          <div>
            <strong>{address}</strong>
            <br />
            {link === 'connected' ? `Connected ${ago(since)}` : 'Showing the last known data'}
            {data && ` · backend ${data.version}`}
          </div>
          {banners.map((b) => (
            <div key={b.id}>
              <strong>{b.bold}</strong> {b.text}
            </div>
          ))}
          <Button size="sm" icon="refresh-cw" onClick={onRetry}>
            Retry
          </Button>
          <Button size="sm" variant="ghost" onClick={forget}>
            Forget this token
          </Button>
        </div>
      )}
    </div>
  );
}

export function Shell() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const link = useAppSelector((x) => x.session.link);
  const status = useStatus();
  const main = useRef<HTMLElement>(null);
  const [dryRun] = useDryRunMutation();
  const [over, setOver] = useState<'palette' | 'help' | null>(null);
  useEffect(
    () =>
      listen({
        palette: () => setOver('palette'),
        help: () => setOver('help'),
        go: (to) => void navigate(to),
      }),
    [navigate],
  );
  // Loaded ahead of time, or the first letters typed after Ctrl K would be lost.
  useEffect(() => {
    const t = setTimeout(() => void loadPalette(), 1000);
    return () => clearTimeout(t);
  }, []);
  const title = current(pathname)?.label ?? 'Lumi';

  // The new page title is announced, and keyboard focus starts at the content.
  useEffect(() => {
    document.title = `${title} · Lumi`;
  }, [title]);
  const seen = useRef(pathname);
  useEffect(() => {
    const at = document.activeElement;
    // A field that took the focus itself, or a window opened while the page was loading, keeps it.
    const taken = main.current?.contains(at) || document.querySelector('[role="dialog"]');
    if (seen.current !== pathname && !taken) main.current?.focus({ preventScroll: true });
    seen.current = pathname;
  }, [pathname]);

  // After an outage every list on screen is loaded again.
  const wasDown = useRef(false);
  useEffect(() => {
    if (link === 'offline') wasDown.current = true;
    else if (link === 'connected' && wasDown.current) {
      wasDown.current = false;
      dispatch(
        api.util.invalidateTags([
          'Tasks',
          'Notes',
          'Events',
          'Files',
          'Folders',
          'Jobs',
          'Reminders',
          'Uploads',
          'Chats',
          'Runs',
          'Settings',
          'Documents',
          'Approvals',
          'Workflows',
          'Rules',
          'Audit',
          'Privacy',
        ]),
      );
    }
  }, [link, dispatch]);

  const data = status.data;
  const banners = bannersFor({
    link,
    llmKey: data?.llm_key ?? true,
    dryRun: data?.dry_run ?? false,
    retry: () => void status.refetch(),
    updateToken: () => {
      forgetToken();
      dispatch(signedOut());
    },
    howToFix: () => void navigate('/settings#llm-key'),
    dryRunOff: () => void dryRun(false),
  });

  return (
    <div className={s.shell}>
      <nav className={s.rail} aria-label="Main">
        <div className={s.brand}>
          <img src="/favicon.svg" alt="" /> <span>Lumi</span>
        </div>
        {navGroups.map((group, i) => (
          <ul key={i}>
            {group.map((item) => {
              const count = item.badge ? (data?.[item.badge] ?? 0) : 0;
              const active = current(pathname) === item;
              return (
                <li key={item.to}>
                  <Link to={item.to} aria-current={active ? 'page' : undefined} title={item.label}>
                    <Icon name={item.icon} />
                    <span>{item.label}</span>
                    {count > 0 && (
                      <span className={s.count} aria-label={`${count} need attention`}>
                        {count}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        ))}
        {data && (
          <div className={s.me}>
            <Avatar name={data.user_name} />
            <div>
              {data.user_name}
              <small>Local profile</small>
            </div>
          </div>
        )}
      </nav>
      <header className={s.top}>
        <strong>{title}</strong>
        <button
          type="button"
          className={s.search}
          aria-label="Ask or search Ctrl K"
          aria-keyshortcuts="Control+K"
          onClick={() => setOver('palette')}
        >
          <Icon name="search" size={15} />
          <span>Ask or search</span> <Kbd>Ctrl K</Kbd>
        </button>
        <StatusPill banners={banners} onRetry={() => void status.refetch()} />
        {data && (
          <NavLink to="/usage" className={s.cost}>
            {usd(data.cost_today_nano, 2)} today
          </NavLink>
        )}
      </header>
      <div className={s.banner}>{banners[0] && <Banner key={banners[0].id} item={banners[0]} />}</div>
      <main className={s.main} ref={main} tabIndex={-1}>
        <Suspense fallback={<SkeletonRows rows={6} />}>
          <Outlet />
        </Suspense>
      </main>
      <Toasts />
      <Notifier />
      {over && (
        <Suspense>
          {over === 'palette' ? (
            <Palette onClose={() => setOver(null)} onHelp={() => setOver('help')} />
          ) : (
            <Shortcuts onClose={() => setOver(null)} />
          )}
        </Suspense>
      )}
      {Boolean(data?.pending_approvals) && (
        <Suspense>
          <ApprovalPopup />
        </Suspense>
      )}
    </div>
  );
}
