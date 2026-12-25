import type { MergedLine } from '@/lib/merge';
import { cx } from '@/lib/cx';
import s from './conflict.module.scss';
import { Dialog } from './Dialog';
import { Badge, Button } from './kit';

type Props = {
  what: string;
  mine: { version: number; text: string };
  theirs: { version: number; text: string; at: string };
  combined: { lines: MergedLine[]; checks: number };
  busy: boolean;
  onMine: () => void;
  onTheirs: () => void;
  onCombine: () => void;
  onClose: () => void;
};
const origin = { mine: 'yours', theirs: 'elsewhere', check: 'check', both: '' };

/** Both versions side by side, the combined result below, and three clear choices. */
export function ConflictDialog({
  what,
  mine,
  theirs,
  combined,
  busy,
  onMine,
  onTheirs,
  onCombine,
  onClose,
}: Props) {
  const theirLines = new Set(theirs.text.split('\n'));
  const mineLines = new Set(mine.text.split('\n'));
  const side = (text: string, other: Set<string>) =>
    text.split('\n').map((l, i) => (
      <div key={i} className={cx(!other.has(l) && s.differs)}>
        {l || '\u00a0'}
      </div>
    ));
  return (
    <Dialog
      wide
      icon="refresh-cw"
      title={`This ${what} changed somewhere else`}
      sub={`You edited version ${mine.version}. While you were editing, version ${theirs.version} was saved. Choose what to keep.`}
      onClose={onClose}
      footer={
        <>
          <Button disabled={busy} onClick={onMine}>
            Keep mine
          </Button>
          <Button disabled={busy} onClick={onTheirs}>
            Take theirs
          </Button>
          <Button
            variant="primary"
            icon="merge"
            data-autofocus
            loading={busy && 'Saving'}
            onClick={onCombine}
          >
            Combine
          </Button>
        </>
      }
    >
      <div className={s.sides}>
        <section aria-label="Your version">
          <h3>Yours (version {mine.version}, not saved)</h3>
          <div className={s.text}>{side(mine.text, theirLines)}</div>
        </section>
        <section aria-label="The other version">
          <h3>
            Elsewhere (version {theirs.version}, saved {theirs.at})
          </h3>
          <div className={s.text}>{side(theirs.text, mineLines)}</div>
        </section>
      </div>
      <section aria-label="Combined result" className={s.combined}>
        <h3>
          Combined result{' '}
          {combined.checks ? (
            <Badge tone="warn">
              {combined.checks} {combined.checks === 1 ? 'place' : 'places'} to check
            </Badge>
          ) : (
            <Badge tone="ok">No overlap</Badge>
          )}
        </h3>
        <div className={s.text}>
          {combined.lines.map((l, i) => (
            <div key={i} className={cx(l.from !== 'both' && s[l.from])}>
              {l.text || '\u00a0'}
              {l.text && origin[l.from] && <small> {origin[l.from]}</small>}
            </div>
          ))}
        </div>
      </section>
    </Dialog>
  );
}
