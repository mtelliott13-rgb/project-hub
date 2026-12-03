// One email row (Today's Email card and a project's Email section): sender,
// subject, a one-line snippet, time-ago, the reason chip, the school pill and
// the linked project. The row opens the message in Gmail in a new tab; the
// ⋯ menu beside it (not inside the link) marks the sender or domain.
// Every piece of email text is rendered as plain text, never HTML.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { correctEmail, type EmailDto } from '../api.ts';
import { ago, Pill, ProjectChip } from '../ui.tsx';
import { senderOf } from './model.ts';

export function EmailRow({ m, names, schoolLabel, showProject = true }: { m: EmailDto; names: Map<string, string>; schoolLabel: string | null; showProject?: boolean }) {
  const project = m.project ? names.get(m.project) : undefined;
  const sender = senderOf(m);
  return (
    <li className="group/email flex items-start gap-1" data-testid="email-row" data-bucket={m.bucket} data-unread={m.unread ? '1' : '0'}>
      <a
        href={m.link}
        target="_blank"
        rel="noreferrer noopener"
        className="flex min-w-0 flex-1 items-start gap-2 rounded-btn px-1 py-1.5 hover:bg-soft"
        aria-label={`${m.unread ? 'Unread: ' : ''}${sender}, ${m.subject || '(no subject)'}, ${ago(m.receivedAt)} (opens Gmail)`}
      >
        <span aria-hidden className={`mt-[7px] size-1.5 shrink-0 rounded-full ${m.unread ? 'bg-accent' : 'bg-transparent'}`} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={`min-w-0 truncate text-[13px] ${m.unread ? 'font-semibold text-ink' : 'text-ink'}`}>{sender}</span>
            <span className="ml-auto shrink-0 font-mono text-[11px] text-muted">{ago(m.receivedAt)}</span>
          </span>
          <span className={`block truncate text-[13px] ${m.unread ? 'text-ink' : 'text-muted'}`}>{m.subject || '(no subject)'}</span>
          {m.snippet && <span className="block truncate text-[12px] text-muted">{m.snippet}</span>}
          {(m.reason || m.school || (showProject && project)) && (
            <span className="mt-1 flex flex-wrap items-center gap-1.5">
              {m.reason && (
                <Pill tone={m.bucket === 'priority' ? 'accent' : 'neutral'} data-testid="email-reason" title={reasonTitle(m)}>
                  {m.reason}
                </Pill>
              )}
              {m.school && (
                <Pill tone="idle" data-testid="email-school-pill">
                  {schoolLabel || 'School'}
                </Pill>
              )}
              {showProject && m.project && project && (
                <span className="flex items-center gap-1" data-testid="email-project">
                  <ProjectChip slug={m.project} name={project} size={16} />
                  <span className="text-[11px] text-muted">{project}</span>
                </span>
              )}
            </span>
          )}
        </span>
      </a>
      <CorrectionMenu m={m} sender={sender} />
    </li>
  );
}

const reasonTitle = (m: EmailDto) =>
  m.source === 'correction' ? 'Your own mark' : m.source === 'claude' ? 'Sorted by Claude' : m.source === 'rule' ? 'Sorted by a rule' : undefined;

/** ⋯ → Mark as priority / Not priority → Just this sender / Whole domain. Re-sorts at once. */
function CorrectionMenu({ m, sender }: { m: EmailDto; sender: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [verdict, setVerdict] = useState<'priority' | 'not' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const domain = m.from.address.split('@')[1] ?? '';
  const save = useMutation({
    mutationFn: correctEmail,
    onMutate: () => setProblem(null),
    onSuccess: () => {
      close();
      void queryClient.invalidateQueries({ queryKey: ['email'] });
    },
    onError: (e: Error) => setProblem(e.message),
  });
  const close = (refocus = false) => {
    setOpen(false);
    setVerdict(null);
    if (refocus) box.current?.querySelector<HTMLButtonElement>('[aria-haspopup]')?.focus();
  };
  useEffect(() => {
    if (!open) return;
    // In a scrolling card the menu can open past the bottom edge: bring all of it into view.
    box.current?.querySelector('[role=menu]')?.scrollIntoView?.({ block: 'nearest' });
    box.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus({ preventScroll: true });
    const away = (e: globalThis.MouseEvent) => !box.current?.contains(e.target as Node) && close();
    addEventListener('mousedown', away);
    return () => removeEventListener('mousedown', away);
  }, [open, verdict]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close(true);
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = [...(box.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]') ?? [])];
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    }
  };
  const item = 'block w-full rounded-[7px] px-2.5 py-1.5 text-left text-[13px] text-ink hover:bg-soft focus-visible:bg-soft disabled:opacity-50';
  return (
    <div ref={box} className="relative shrink-0" onKeyDown={onKey}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Sort mail from ${sender}`}
        title="Mark as priority or not"
        onClick={() => (open ? close() : setOpen(true))}
        className="mt-1 inline-flex size-7 items-center justify-center rounded-[8px] text-muted transition hover:bg-soft hover:text-ink motion-reduce:transition-none"
        data-testid="email-menu"
      >
        <MoreHorizontal size={16} aria-hidden />
      </button>
      {open && (
        <div role="menu" aria-label={verdict ? 'Apply to' : `Sort mail from ${sender}`} className="hub-fade-up absolute top-8 right-0 z-20 w-52 rounded-btn border border-line bg-card p-1 shadow-lift">
          {!verdict ? (
            <>
              <button type="button" role="menuitem" className={item} onClick={() => setVerdict('priority')}>
                Mark as priority
              </button>
              <button type="button" role="menuitem" className={item} onClick={() => setVerdict('not')}>
                Not priority
              </button>
              {m.source === 'correction' && (
                <button type="button" role="menuitem" className={item} disabled={save.isPending} onClick={() => save.mutate({ messageId: m.id, verdict: 'clear' })}>
                  Clear my mark
                </button>
              )}
            </>
          ) : (
            <>
              <p className="px-2.5 pt-1 pb-0.5 text-[11px] font-semibold tracking-[0.06em] text-muted uppercase">{verdict === 'priority' ? 'Priority for' : 'Not priority for'}</p>
              <button type="button" role="menuitem" className={item} disabled={save.isPending} onClick={() => save.mutate({ messageId: m.id, verdict, scope: 'sender' })}>
                Just this sender
              </button>
              <button type="button" role="menuitem" className={item} disabled={save.isPending} onClick={() => save.mutate({ messageId: m.id, verdict, scope: 'domain' })}>
                Whole domain <span className="text-muted">({domain})</span>
              </button>
            </>
          )}
          {problem && (
            <p role="alert" className="px-2.5 py-1 text-[12px] text-red-700 dark:text-red-300">
              {problem}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
