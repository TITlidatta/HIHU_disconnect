import { useNavigate } from 'react-router';
import { Segmented } from '@/ui/kit';

const to = { usage: '/usage', report: '/usage/report', quality: '/quality' };
export function UsageTabs({ at }: { at: keyof typeof to }) {
  const navigate = useNavigate();
  return (
    <Segmented
      label="Usage area"
      value={at}
      onChange={(v) => void navigate(to[v])}
      items={[
        { value: 'usage', label: 'Usage' },
        { value: 'report', label: 'Report & forecast' },
        { value: 'quality', label: 'Quality' },
      ]}
    />
  );
}
