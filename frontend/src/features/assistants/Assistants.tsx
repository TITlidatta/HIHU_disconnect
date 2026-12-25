import { useNavigate } from 'react-router';
import { asProblem } from '@/api/http';
import { useAssistantsQuery, useAddChatMutation } from '@/features/chat/api';
import { useToast } from '@/store';
import { Icon, type IconName } from '@/ui/Icon';
import { Button, Card, PageHead } from '@/ui/kit';
import { Loaded } from '@/ui/states';
import { AssistantTabs } from './AssistantTabs';
import s from './assistants.module.scss';

const screens: { to: string; icon: IconName; name: string; text: string }[] = [
  {
    to: '/assistants/meetings',
    icon: 'users',
    name: 'Meeting notes',
    text: 'Turns a transcript into a summary, decisions, tasks and trends.',
  },
  {
    to: '/assistants/present',
    icon: 'presentation',
    name: 'Presentation assistant',
    text: 'Builds slides from your documents, shown in a locked frame.',
  },
  {
    to: '/assistants/present',
    icon: 'pencil',
    name: 'Email assistant',
    text: 'Writes drafts for your mails. It cannot send anything.',
  },
  {
    to: '/documents/ask',
    icon: 'book-open',
    name: 'Documents',
    text: 'Answers from your files and shows the exact passage.',
  },
];

export default function Assistants() {
  const query = useAssistantsQuery();
  const [create, creating] = useAddChatMutation();
  const navigate = useNavigate();
  const toast = useToast();
  const talk = async (id: string) => {
    const r = await create(id);
    if (r.error) return toast('bad', asProblem(r.error).message);
    void navigate(`/chat/${r.data.id}`);
  };
  return (
    <div className={s.col}>
      <PageHead title="Assistants" sub="Each one has its own job and its own permissions">
        <AssistantTabs at="all" />
      </PageHead>
      <Loaded query={query} what="the assistants">
        {({ items }) => (
          <div className={s.cards}>
            {items.map((a) => (
              <Card
                key={a.id}
                title={
                  <>
                    <Icon name={a.icon} /> {a.name}
                  </>
                }
              >
                <p>{a.description}</p>
                <Button
                  size="sm"
                  icon="message-square"
                  disabled={creating.isLoading}
                  aria-label={`Chat with ${a.name}`}
                  onClick={() => void talk(a.id)}
                >
                  Chat
                </Button>
              </Card>
            ))}
            {screens.map((x) => (
              <Card
                key={x.name}
                title={
                  <>
                    <Icon name={x.icon} /> {x.name}
                  </>
                }
              >
                <p>{x.text}</p>
                <Button
                  size="sm"
                  icon="arrow-right"
                  aria-label={`Open ${x.name}`}
                  onClick={() => void navigate(x.to)}
                >
                  Open
                </Button>
              </Card>
            ))}
          </div>
        )}
      </Loaded>
    </div>
  );
}
