// The Today page: welcome banner with a one-line summary, the quick-add bar,
// then the Agenda and Email cards, the Portfolio card (full width), then Tasks, "Pick up where you left off" and
// what's running. Laid out as a grid so later cards (portfolio, news) slot in
// as more children of the main or lower row, with no placeholders until then.
import { useQuery } from '@tanstack/react-query';
import { fetchCalendar, fetchEmail, fetchProjects, fetchTasks, type ProjectDto } from '../api.ts';
import { unreadPriority } from '../email/model.ts';
import { EmailCard } from './EmailCard.tsx';
import { runningLabel, sessionTag } from '../colors.ts';
import { PickUp, Welcome } from '../home/HomePage.tsx';
import { homeStats } from '../home/model.ts';
import type { Run } from '../project/parts.tsx';
import { useActivity } from '../project/status.tsx';
import { Link } from '../router.tsx';
import { Card, PingDot, ProjectChip } from '../ui.tsx';
import { AgendaCard, useNow } from './Agenda.tsx';
import { TasksCard } from './Tasks.tsx';
import { QuickAdd } from './QuickAdd.tsx';
import { agenda, openTasks, todaySummary } from './model.ts';
import { PortfolioCard } from '../portfolio/PortfolioCard.tsx';
import { bannerPart } from '../portfolio/model.ts';
import { usePortfolio } from '../portfolio/parts.tsx';

export function TodayPage({ run }: { run: Run }) {
  const projects = useQuery({ queryKey: ['projects'], queryFn: fetchProjects });
  const calendar = useQuery({ queryKey: ['calendar'], queryFn: () => fetchCalendar() });
  const tasks = useQuery({ queryKey: ['tasks'], queryFn: () => fetchTasks() });
  const email = useQuery({ queryKey: ['email'], queryFn: () => fetchEmail() });
  const emailWorking = email.data && ['ready', 'error'].includes(email.data.status.state);
  const activity = useActivity();
  // Percent only, never dollars, whatever privacy mode says.
  const portfolio = usePortfolio();
  const now = useNow();
  const active = (projects.data ?? []).filter((p) => !p.archived);
  const stats = homeStats(active, activity);
  const g = calendar.data?.google;
  const calendarShown = !!g && (g.state !== 'not-set-up' || g.sample);
  const summary = todaySummary({
    eventsToday: calendarShown ? agenda(calendar.data!.events, now).today.length : null,
    openTasks: openTasks(tasks.data ?? []).length,
    priorityEmails: emailWorking ? unreadPriority(email.data!.messages) : null,
    running: stats.running,
    idle: stats.idle,
    portfolio: portfolio.status && portfolio.status.state !== 'not-set-up' ? bannerPart(portfolio.view?.change) : null,
  });
  const calendarReady = !!g && (g.sample || g.state === 'connected' || g.state === 'error');

  return (
    <div className="space-y-5" data-testid="today-page">
      <Welcome projects={active} stats={stats} run={run} summary={summary} pickUp={false} />
      <QuickAdd projects={active} />
      {/* Main row: Agenda (two columns wide) and Email. Later cards join these grids. */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <AgendaCard data={calendar.data} projects={active} error={calendar.error} />
        <EmailCard data={email.data} projects={active} error={email.error} />
        <div className="lg:col-span-3">
          <PortfolioCard />
        </div>
      </div>
      <div className="grid grid-cols-1 items-start gap-5 md:grid-cols-2 lg:grid-cols-3">
        <TasksCard tasks={tasks.data ?? []} projects={active} calendarReady={calendarReady} />
        <Card className="p-5" data-testid="today-pickup">
          <PickUp projects={active} run={run} />
        </Card>
        <RunningCard projects={active} />
      </div>
    </div>
  );
}

/** Running sessions, newest first, linking to their projects. */
function RunningCard({ projects }: { projects: ProjectDto[] }) {
  const running = projects
    .flatMap((p) => p.sessions.filter((s) => s.state === 'running').map((s) => ({ s, p })))
    .sort((a, b) => Date.parse(b.s.lastActiveAt) - Date.parse(a.s.lastActiveAt));
  const idle = running.filter(({ s }) => sessionTag(s) !== 'Running').length;
  return (
    <Card className="p-5" data-testid="today-running">
      <p className="text-tiny font-semibold tracking-[0.08em] text-muted uppercase">Running now</p>
      {running.length === 0 ? (
        <p className="mt-2 text-[13px] text-muted">No sessions running.</p>
      ) : (
        <>
          <p className="mt-1 text-[13px] text-ink" data-testid="running-line">
            {runningLabel({ running: running.length, idle })} session{running.length === 1 ? '' : 's'}
          </p>
          <ul className="mt-2 space-y-1.5">
            {running.slice(0, 4).map(({ s, p }) => {
              const tag = sessionTag(s);
              return (
                <li key={s.id} className="flex items-center gap-2 text-[13px]">
                  <PingDot idle={tag !== 'Running'} />
                  <ProjectChip slug={p.slug} name={p.name} size={20} />
                  <Link to={`/p/${p.slug}`} className="min-w-0 flex-1 truncate text-ink hover:underline">
                    {s.title ?? 'Untitled session'}
                    <span className="text-muted"> · {p.name}</span>
                  </Link>
                  <span className="shrink-0 text-[12px] text-muted">{tag}</span>
                </li>
              );
            })}
          </ul>
          {running.length > 4 && <p className="mt-1 text-[12px] text-muted">and {running.length - 4} more</p>}
        </>
      )}
    </Card>
  );
}
