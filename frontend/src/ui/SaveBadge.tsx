import { MAX_TRIES } from '@/api/api';
import { useAppSelector } from '@/store';
import { Badge, LinkButton } from './kit';

/** Always says whether the last change reached the backend. */
export function SaveBadge({
  saveKey,
  state,
  savedText,
  onRetry,
}: {
  saveKey: string;
  state: 'saved' | 'editing' | 'saving' | 'failed';
  savedText: string;
  onRetry: () => void;
}) {
  const tries = useAppSelector((s) => s.session.tries[saveKey]);
  return (
    <span role="status">
      {tries ? (
        <Badge tone="warn">
          Retrying {tries} of {MAX_TRIES}
        </Badge>
      ) : state === 'failed' ? (
        <Badge tone="bad">
          Not saved, kept here <LinkButton onClick={onRetry}>Try again</LinkButton>
        </Badge>
      ) : state === 'saved' ? (
        <Badge tone="ok">{savedText}</Badge>
      ) : (
        <Badge tone="idle">{state === 'saving' ? 'Saving…' : 'Editing…'}</Badge>
      )}
    </span>
  );
}
