// The Email card (Today page, beside the Agenda): priority mail first (unread,
// then newest), Other folded with a count, Low behind "Show low priority (N)".
// Each connection state gets one clear button, like the Agenda card:
// Email off or Google not connected → Settings; Gmail not granted → "Reconnect
// to add Gmail"; sign-in expired → Reconnect.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ChevronRight, FlaskConical, Mail, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { connectConnector, syncEmail, type EmailAnswer, type EmailDto, type ProjectDto } from '../api.ts';
import { EmailRow } from '../email/EmailRows.tsx';
import { emailGroups } from '../email/model.ts';
import { Link } from '../router.tsx';
import { ago, Card, IconButton, MAIN_CARD_HEIGHT, Pill, PrimaryButton, ScrollArea } from '../ui.tsx';

/** Priority rows shown before "Show all". */
const PRIORITY_PREVIEW = 6;

export function EmailCard({ data, projects, error }: { data: EmailAnswer | undefined; projects: ProjectDto[]; error: Error | null }) {
  const names = new Map(projects.map((p) => [p.slug, p.name]));
  const s = data?.status;
  const working = !!s && (s.state === 'ready' || s.state === 'error');
  const g = emailGroups(data?.messages ?? []);
  const [allPriority, setAllPriority] = useState(false);
  const shownPriority = allPriority ? g.priority : g.priority.slice(0, PRIORITY_PREVIEW);
  const label = s?.schoolLabel ?? null;

  return (
    <Card as="section" className={`flex min-w-0 flex-col p-5 ${MAIN_CARD_HEIGHT}`} data-testid="email-card" aria-labelledby="email-h">
      <div className="flex flex-wrap items-center gap-2">
        <Mail size={16} aria-hidden className="text-muted" />
        <h2 id="email-h" className="text-[15px] font-semibold text-ink">
          Email
        </h2>
        {s && <EmailSyncState s={s} />}
      </div>
      {error && <p className="mt-3 text-[13px] text-red-700 dark:text-red-300">{error.message}</p>}
      {s?.state === 'error' && s.error && (
        <p className="mt-3 flex items-start gap-1.5 text-[13px] text-warn" data-testid="email-error">
          <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
          <span>
            Last sync failed: {s.error}
            {s.lastSyncAt && <> Showing mail from {ago(s.lastSyncAt)}.</>}
          </span>
        </p>
      )}

      {s && !working && (
        <ScrollArea label="Email setup" testId="email-scroll">
          <SetupBox state={s.state} canConnect={s.canConnect} />
        </ScrollArea>
      )}

      {working && (
        <ScrollArea label="Email, priority first" testId="email-scroll">
          <h3 className="mt-2 mb-1 text-tiny font-semibold tracking-[0.08em] text-muted uppercase">
            Priority <span className="font-mono normal-case tracking-normal">({g.priority.length})</span>
          </h3>
          {g.priority.length === 0 ? (
            <p className="py-2 text-[13px] text-muted" data-testid="email-none">
              Nothing needs you right now.
            </p>
          ) : (
            <ul className="space-y-0.5" aria-label="Priority email" data-testid="email-priority">
              {shownPriority.map((m) => (
                <EmailRow key={m.id} m={m} names={names} schoolLabel={label} />
              ))}
            </ul>
          )}
          {g.priority.length > PRIORITY_PREVIEW && (
            <button type="button" className="mt-1 self-start text-[12px] font-medium text-accent hover:underline" onClick={() => setAllPriority(!allPriority)} aria-expanded={allPriority}>
              {allPriority ? 'Show fewer' : `Show all ${g.priority.length}`}
            </button>
          )}
          <Fold title="Other" count={g.other.length} testId="email-other" names={names} messages={g.other} label={label} />
          <Fold title="Show low priority" count={g.low.length} testId="email-low" names={names} messages={g.low} label={label} quiet />
        </ScrollArea>
      )}
    </Card>
  );
}

/** A folded group: "Other (12)" or "Show low priority (4)". */
function Fold({ title, count, messages, names, label, testId, quiet }: { title: string; count: number; messages: EmailDto[]; names: Map<string, string>; label: string | null; testId: string; quiet?: boolean }) {
  const [open, setOpen] = useState(false);
  if (count === 0) return null;
  const id = `${testId}-list`;
  return (
    <div className="mt-3 border-t border-line pt-2" data-testid={testId}>
      <button type="button" className="flex w-full items-center gap-1.5 rounded-btn px-1 py-1 text-left hover:bg-soft" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <ChevronRight size={14} aria-hidden className={`shrink-0 text-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
        <span className={`text-[13px] ${quiet ? 'text-muted' : 'font-medium text-ink'}`}>
          {open && quiet ? 'Low priority' : title} <span className="font-mono text-[12px] text-muted">({count})</span>
        </span>
      </button>
      {open && (
        <ul id={id} className="mt-1 space-y-0.5">
          {messages.map((m) => (
            <EmailRow key={m.id} m={m} names={names} schoolLabel={label} />
          ))}
        </ul>
      )}
    </div>
  );
}

function EmailSyncState({ s }: { s: EmailAnswer['status'] }) {
  const queryClient = useQueryClient();
  const sync = useMutation({ mutationFn: syncEmail, onSettled: () => void queryClient.invalidateQueries({ queryKey: ['email'] }) });
  if (s.sample)
    return (
      <Pill tone="accent" className="ml-auto" data-testid="email-sample">
        <FlaskConical size={11} aria-hidden /> Sample data
      </Pill>
    );
  if (s.state === 'needs-reconnect' || s.state === 'needs-gmail')
    return (
      <Pill tone="warn" className="ml-auto" data-testid="email-state" data-state={s.state}>
        <AlertTriangle size={11} aria-hidden /> {s.state === 'needs-gmail' ? 'Gmail not granted' : 'Needs reconnect'}
      </Pill>
    );
  if (s.state !== 'ready' && s.state !== 'error') return null;
  return (
    <span className="ml-auto flex items-center gap-2">
      {s.lastSyncAt && <span className="text-[12px] text-muted">Synced {ago(s.lastSyncAt)}</span>}
      <IconButton label={sync.isPending ? 'Syncing email' : 'Sync email now'} onClick={() => sync.mutate()} disabled={sync.isPending}>
        <RefreshCw size={14} aria-hidden className={sync.isPending ? 'hub-busy' : ''} />
      </IconButton>
    </span>
  );
}

/** One clear next step for each state that isn't working yet. */
function SetupBox({ state, canConnect }: { state: EmailAnswer['status']['state']; canConnect: boolean }) {
  const [problem, setProblem] = useState<string | null>(null);
  const reconnect = useMutation({
    mutationFn: () => connectConnector('google', '/today'),
    onSuccess: (r) => r.redirect && location.assign(r.redirect),
    onError: (e: Error) => setProblem(e.message),
  });
  const text: Record<string, string> = {
    off: 'See priority mail here: job replies and people you know first, the rest folded away. Read-only, headers only.',
    'not-set-up': 'Connect Google in Settings; it asks for calendar and read-only Gmail access together.',
    'needs-gmail': "Google hasn't given the hub Gmail access yet. Reconnect once and leave the Gmail box ticked; your calendar keeps working either way.",
    'needs-reconnect': 'Google no longer accepts the saved sign-in. Reconnect to bring email back.',
  };
  const settingsLink = (label: string, testId: string) => (
    <Link
      to="/settings#connections"
      className="inline-flex h-8 items-center gap-1.5 rounded-btn bg-accent px-3 text-[13px] font-semibold text-white shadow-glow transition hover:brightness-110 motion-reduce:transition-none"
      data-testid={testId}
    >
      <Mail size={14} aria-hidden /> {label}
    </Link>
  );
  const button = (label: string) =>
    canConnect ? (
      <PrimaryButton onClick={() => reconnect.mutate()} disabled={reconnect.isPending} testId="email-reconnect-button">
        <RefreshCw size={13} aria-hidden /> {reconnect.isPending ? 'Opening Google…' : label}
      </PrimaryButton>
    ) : (
      settingsLink('Check Settings → Connections', 'email-settings-link')
    );
  return (
    <div
      className={`mt-3 flex flex-col items-start gap-3 rounded-card p-4 ${state === 'needs-gmail' || state === 'needs-reconnect' ? 'bg-warn-bg' : 'border border-dashed border-control'}`}
      data-testid="email-setup"
      data-state={state}
      role={state === 'needs-gmail' || state === 'needs-reconnect' ? 'status' : undefined}
    >
      <p className="text-[13px] text-muted">{text[state]}</p>
      {state === 'off' && settingsLink('Turn on Email', 'email-turn-on')}
      {state === 'not-set-up' && settingsLink('Connect Google', 'email-connect')}
      {state === 'needs-gmail' && button('Reconnect to add Gmail')}
      {state === 'needs-reconnect' && button('Reconnect')}
      {problem && (
        <p role="alert" className="text-[13px] text-red-700 dark:text-red-300">
          {problem}
        </p>
      )}
    </div>
  );
}
