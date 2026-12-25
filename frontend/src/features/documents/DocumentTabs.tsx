import { useNavigate } from 'react-router';
import { Segmented } from '@/ui/kit';

const to = { index: '/documents', ask: '/documents/ask', quality: '/documents/quality' };
export function DocumentTabs({ at }: { at: keyof typeof to }) {
  const navigate = useNavigate();
  return (
    <Segmented
      label="Documents area"
      value={at}
      onChange={(v) => void navigate(to[v])}
      items={[
        { value: 'index', label: 'Folders' },
        { value: 'ask', label: 'Ask' },
        { value: 'quality', label: 'Contradictions & quality' },
      ]}
    />
  );
}
