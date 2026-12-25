import { useStatusQuery } from '@/api/system';
import { greeting } from '@/lib/datetime';
import { StatePanel } from '@/ui/states';

export default function Chat() {
  const { data } = useStatusQuery();
  return (
    <StatePanel
      art="inbox"
      title={data ? `${greeting(data.timezone)}, ${data.user_name.split(' ')[0]}` : 'Hello'}
      text="Ask about your week, your notes or your documents."
    />
  );
}
