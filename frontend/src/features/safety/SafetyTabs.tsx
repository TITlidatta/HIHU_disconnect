import { useNavigate } from 'react-router';
import { Segmented } from '@/ui/kit';

const to = { audit: '/audit', privacy: '/privacy' };
export function SafetyTabs({ at }: { at: keyof typeof to }) {
  const navigate = useNavigate();
  return (
    <Segmented
      label="Audit area"
      value={at}
      onChange={(v) => void navigate(to[v])}
      items={[
        { value: 'audit', label: 'Audit log' },
        { value: 'privacy', label: 'Privacy & control' },
      ]}
    />
  );
}
