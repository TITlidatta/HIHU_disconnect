import { Link } from 'react-router';
import { Icon } from '@/ui/Icon';
import { Badge, type Tone } from '@/ui/kit';
import type { ActionCard as Card } from './api';
import s from './chat.module.scss';

const states: Record<Card['status'], [Tone, string]> = {
  running: ['info', 'Running'],
  waiting: ['ask', 'Needs your OK'],
  done: ['ok', 'Done'],
  failed: ['bad', 'Failed'],
  denied: ['idle', 'Denied'],
  blocked: ['bad', 'Blocked'],
  would: ['ai', 'Would do'],
};

/** What an assistant changed, with a link to it. */
export function ActionCard({ card }: { card: Card }) {
  const [tone, word] = states[card.status];
  return (
    <div className={s.card}>
      <Icon name={card.icon} />
      <div>
        <strong>{card.title}</strong>
        {(card.text || card.link) && (
          <small>
            {card.text}
            {card.link && card.status === 'done' && (
              <>
                {card.text && ' · '}
                <Link to={card.link}>{card.action}</Link>
              </>
            )}
            {card.status === 'waiting' && (
              <>
                {' '}
                <Link to="/approvals">Open the request</Link>
              </>
            )}
          </small>
        )}
      </div>
      <Badge tone={tone}>{word}</Badge>
    </div>
  );
}
