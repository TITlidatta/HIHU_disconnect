import type { Link as LinkState } from '@/store/session';
import { cx } from '@/lib/cx';
import { Icon, type IconName } from '@/ui/Icon';
import { LinkButton } from '@/ui/kit';
import s from './shell.module.scss';

export type BannerItem = {
  id: string;
  tone: 'bad' | 'warn' | 'ai';
  icon: IconName;
  bold: string;
  text: string;
  action: string;
  run: () => void;
};
type Input = {
  link: LinkState;
  llmKey: boolean;
  dryRun: boolean;
  retry: () => void;
  updateToken: () => void;
  howToFix: () => void;
  dryRunOff: () => void;
};
/** Most serious first. Only the first is shown; the rest are listed in the status menu. */
export function bannersFor(i: Input): BannerItem[] {
  const out: BannerItem[] = [];
  if (i.link === 'offline' || i.link === 'reconnecting')
    out.push({
      id: 'offline',
      tone: 'bad',
      icon: 'wifi-off',
      bold: 'Backend not reachable.',
      text: 'Retrying every 5 s. What you see is the last known data; changes cannot be saved.',
      action: 'Retry now',
      run: i.retry,
    });
  if (i.link === 'token')
    out.push({
      id: 'token',
      tone: 'warn',
      icon: 'key-round',
      bold: 'Token rejected.',
      text: 'It may have changed.',
      action: 'Update token',
      run: i.updateToken,
    });
  if (!i.llmKey)
    out.push({
      id: 'key',
      tone: 'warn',
      icon: 'key-round',
      bold: 'The LLM key is missing.',
      text: 'Add your key to the .env file and restart the backend. Chats will not work until then.',
      action: 'How to fix',
      run: i.howToFix,
    });
  if (i.dryRun)
    out.push({
      id: 'dry',
      tone: 'ai',
      icon: 'eye',
      bold: 'Dry run is on.',
      text: 'Nothing will be changed.',
      action: 'Turn off',
      run: i.dryRunOff,
    });
  return out;
}

export function Banner({ item }: { item: BannerItem }) {
  return (
    <div
      className={cx(s.bannerRow, s[`banner_${item.tone}`])}
      role={item.tone === 'bad' ? 'alert' : 'status'}
    >
      <Icon name={item.icon} size={16} />
      <span>
        <strong>{item.bold}</strong> {item.text}
      </span>
      <LinkButton onClick={item.run}>{item.action}</LinkButton>
    </div>
  );
}
