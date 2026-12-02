// A project's Email section (Career HQ): the messages the sorting rules linked
// to its applications, unread first, then newest. Same rows as the Today card.
import { useQuery } from '@tanstack/react-query';
import { fetchEmail, fetchProjects } from '../api.ts';
import { EmailRow } from '../email/EmailRows.tsx';
import { unreadFirst } from '../email/model.ts';
import { Link } from '../router.tsx';
import type { SectionProps } from './sections.tsx';

export function EmailSection({ project }: SectionProps) {
  const q = useQuery({ queryKey: ['email', project.slug], queryFn: () => fetchEmail(project.slug) });
  const projects = useQuery({ queryKey: ['projects'], queryFn: fetchProjects });
  const names = new Map((projects.data ?? []).map((p) => [p.slug, p.name]));
  if (q.error) return <p className="text-[13px] text-red-700 dark:text-red-300">{(q.error as Error).message}</p>;
  if (!q.data) return null;
  const { status, messages } = q.data;
  if (!status.enabled)
    return (
      <p className="text-[13px] text-muted">
        Email is off.{' '}
        <Link to="/settings#connections" className="text-accent hover:underline">
          Turn it on in Settings
        </Link>{' '}
        to see replies from the companies you applied to here.
      </p>
    );
  const sorted = unreadFirst(messages);
  if (sorted.length === 0) return <p className="text-[13px] text-muted">No email from the companies in your applications in the last 14 days.</p>;
  return (
    <ul className="space-y-0.5" data-testid="project-email">
      {sorted.map((m) => (
        <EmailRow key={m.id} m={m} names={names} schoolLabel={status.schoolLabel} showProject={false} />
      ))}
    </ul>
  );
}
