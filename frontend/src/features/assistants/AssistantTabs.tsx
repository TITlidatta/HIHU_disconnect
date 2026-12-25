import { useNavigate } from 'react-router';
import { Segmented } from '@/ui/kit';

const to = { all: '/assistants', meetings: '/assistants/meetings', present: '/assistants/present' };
export function AssistantTabs({ at }: { at: keyof typeof to }) {
  const navigate = useNavigate();
  return (
    <Segmented
      label="Assistants area"
      value={at}
      onChange={(v) => void navigate(to[v])}
      items={[
        { value: 'all', label: 'All' },
        { value: 'meetings', label: 'Meeting notes' },
        { value: 'present', label: 'Presentation & email' },
      ]}
    />
  );
}
