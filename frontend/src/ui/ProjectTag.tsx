import { Badge } from './kit';

const known = { Alpha: 'teal', Beacon: 'ai', Personal: 'warn' } as const;
export const projectTone = (name: string) => known[name as keyof typeof known] ?? 'info';
export const ProjectTag = ({ name }: { name: string }) =>
  name ? (
    <Badge square tone={projectTone(name)}>
      {name}
    </Badge>
  ) : null;
