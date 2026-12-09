// Talking to the hub. Writes carry the token the hub injected into this page;
// see hubPageRefusal in src/server/app.ts.
import type { Chat, Link, LinkRule, Project, Session } from '../../src/server/db/schema.ts';
import type { FolderEntry } from '../../src/server/folders.ts';
import type { ProjectInput } from '../../src/server/projects-file.ts';
import type { ActivityEvent, ProjectActivity } from '../../src/server/activity.ts';
import type { Application, FieldCount, FillPart, FillSheet, Queue, ShorterDraft } from '../../src/server/applications.ts';
import type { AppStatus, OutcomeChoice } from '../../src/server/queue-rules.ts';
import type { Feed, Posting } from '../../src/server/job-feed.ts';
import type { RepoStatus } from '../../src/server/repos.ts';
import type { Toolkit, ToolkitStatus } from '../../src/server/toolkit.ts';
import { assignProjectColors } from './colors.ts';

// Dates arrive as ISO strings over JSON.
type Jsonified<T> = { [K in keyof T]: T[K] extends Date ? string : T[K] extends Date | null ? string | null : T[K] };
/** `resumeProblem` says why a session can't be reopened; null means Resume works. */
export type SessionDto = Jsonified<Session> & { resumeProblem: string | null };
/** `repoStatus` lines up with `repos`; an entry is null until its first check. `toolkit` is null without a toolkit.yaml. */
export type ProjectDto = Jsonified<Project> & {
  sessions: SessionDto[];
  /** Its claude.ai chats, newest first. */
  chats: Jsonified<Chat>[];
  repoStatus: (RepoStatus | null)[];
  toolkit: { file: string; done: number; total: number; error: string | null } | null;
  /** Null without a review queue (jobs/queue.yaml or jobs/queue/review_queue.yaml). */
  applications: { summary: string | null; total: number; error: string | null } | null;
  /** Null without a job feed (jobs/feed/feed.json). */
  jobFeed: { postings: number; generated: string | null; error: string | null } | null;
};
export type { RepoStatus };
export type { FolderEntry, ProjectInput };
export type Browse = { path: string; parent: string | null; isRepo: boolean; entries: FolderEntry[] };

const token = () => document.querySelector<HTMLMetaElement>('meta[name="hub-token"]')?.content ?? '';

/** A failed hub call: the hub's reason, its status, and the rest of its answer. */
export class HubError extends Error {
  status: number;
  body: Record<string, unknown>;
  constructor(message: string, status: number, body: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/** Fetches JSON from the hub, with the token. Throws a HubError with the hub's reason on failure. */
export async function hub<T>(url: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(url, {
    method: init.method ?? 'GET',
    headers: {
      'X-Hub-Token': token(),
      ...(init.body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new HubError(json.error ?? `${init.method ?? 'GET'} ${url} failed (${res.status})`, res.status, json);
  return json as T;
}

export const fetchProjects = () =>
  hub<ProjectDto[]>('/api/projects').then((list) => {
    // Colours are settled before any component renders the new list.
    assignProjectColors(list);
    return list;
  });
export const fetchFileError = () => hub<{ error: string | null }>('/api/projects-file');

type Ok<T> = { ok: true; result: T };
export const addProject = (input: ProjectInput) => hub<Ok<string>>('/api/projects', { method: 'POST', body: input });
export const updateProject = (slug: string, input: ProjectInput) =>
  hub<Ok<null>>(`/api/projects/${slug}`, { method: 'PUT', body: input });
export const archiveProject = (slug: string, archived: boolean) =>
  hub<Ok<null>>(`/api/projects/${slug}/${archived ? 'archive' : 'unarchive'}`, { method: 'POST', body: {} });
export const deleteProject = (slug: string) =>
  hub<Ok<{ unfiledSessions: number }>>(`/api/projects/${slug}`, { method: 'DELETE' });

export const folderSuggestions = () => hub<FolderEntry[]>('/api/folders/suggestions');
export const browseFolder = (path?: string) =>
  hub<Browse>(`/api/folders/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`);

// Phase 4: notes, Monetize drafts, ideas.
export type Saved = { savedAt: string };
export type DraftMeta = { id: string; generatedAt: string; costUsd: number | null; editedAt: string | null };
export type Draft = DraftMeta & { text: string };
export type MonetizeJob = { state: 'running'; startedAt: string } | { state: 'failed'; error: string; at: string } | null;
export type Idea = { line: number; text: string; scope: string; done: boolean; added: string | null; doneOn: string | null };

export const fetchNotes = (slug: string) => hub<{ text: string; savedAt: string | null }>(`/api/projects/${slug}/notes`);
export const saveNotes = (slug: string, text: string) => hub<Saved>(`/api/projects/${slug}/notes`, { method: 'PUT', body: { text } });

export const fetchMonetize = (slug: string) =>
  hub<{ drafts: DraftMeta[]; job: MonetizeJob; command: string }>(`/api/projects/${slug}/monetize`);
export const fetchDraft = (slug: string, id: string) => hub<Draft>(`/api/projects/${slug}/monetize/${id}`);
export const saveDraft = (slug: string, id: string, text: string) =>
  hub<Saved>(`/api/projects/${slug}/monetize/${id}`, { method: 'PUT', body: { text } });
export const generateDraft = (slug: string) => hub<{ ok: true }>(`/api/projects/${slug}/monetize/generate`, { method: 'POST', body: {} });

type Ideas = { items: Idea[] };
export const fetchIdeas = () => hub<Ideas & { file: string }>('/api/ideas');
export const addIdea = (text: string, scope: string) => hub<Ideas>('/api/ideas', { method: 'POST', body: { text, scope } });
export const changeIdea = (idea: Idea, change: { text?: string; scope?: string; done?: boolean }) =>
  hub<Ideas>(`/api/ideas/${idea.line}`, { method: 'PUT', body: { expect: idea.text, ...change } });
export const deleteIdea = (idea: Idea) => hub<Ideas>(`/api/ideas/${idea.line}`, { method: 'DELETE', body: { expect: idea.text } });

// Collectors (projects.yaml `collector:`), e.g. a data collector app.
export type SourceHealth = { id: string; label: string; status: string; lastSuccess: string | null; lastError: string | null };
export type CollectorStatus = (
  | { state: 'running'; pid: number; command: string; startedAt: string | null }
  | { state: 'stopped' | 'starting' }
  | { state: 'port-busy'; pid: number; command: string }
) & { port: number; sources: SourceHealth[] | null; error: string | null };
export const fetchCollector = (slug: string) => hub<CollectorStatus>(`/api/projects/${slug}/collector`);

// Phase 5: check a project's repos now.
export const refreshRepos = (slug: string) =>
  hub<{ ok: true; repoStatus: (RepoStatus | null)[] }>(`/api/projects/${slug}/repos/refresh`, { method: 'POST', body: {} });

// Toolkit: toolkit.yaml in a project folder. `error` is set when the file can't be read.
export type { Toolkit, ToolkitStatus };
export type ToolkitResponse = (Toolkit & { others: string[]; error?: undefined }) | { file: string; error: string };
export const toolkitOk = (r: ToolkitResponse | undefined): r is Toolkit & { others: string[] } => !!r && 'items' in r;
export const fetchToolkit = (slug: string) => hub<ToolkitResponse>(`/api/projects/${slug}/toolkit`);
export const setToolkitStatus = (slug: string, item: { index: number; name: string }, status: ToolkitStatus, version: string) =>
  hub<Toolkit>(`/api/projects/${slug}/toolkit/items/${item.index}`, { method: 'PUT', body: { name: item.name, status, version } });

// Phase 6: recent files, links, link rules and the Inbox.
export type { Link, LinkRule };
export type RecentFile = { path: string; root: string; rel: string; mtime: string };
export type FilesResponse = { files: RecentFile[]; watching: { dir: string; ready: boolean; error: string | null }[]; missing: string[] };
export type RuleChoice = { host: string; pathPrefix: string; label: string };
/** A link with the rules "always file these here" can offer for it. */
export type LinkDto = Jsonified<Link> & { choices: RuleChoice[]; suggested: number };
export type InboxSession = SessionDto & { folder: string; folderProblem: string | null };
export type Inbox = { links: LinkDto[]; sessions: InboxSession[]; chats: Jsonified<Chat>[] };

export const fetchFiles = (slug: string) => hub<FilesResponse>(`/api/projects/${slug}/files`);
export const fetchProjectLinks = (slug: string) => hub<Jsonified<Link>[]>(`/api/projects/${slug}/links`);
export const fetchInbox = () => hub<Inbox>('/api/inbox');
export const addLink = (input: { url: string; title?: string; slug?: string }) =>
  hub<{ link: LinkDto; existed: boolean }>('/api/links', { method: 'POST', body: input });
/** Files a link into a project, or back into the Inbox with null. */
export const fileLink = (id: number, slug: string | null) => hub<{ link: LinkDto }>(`/api/links/${id}`, { method: 'PUT', body: { slug } });
export const deleteLink = (id: number) => hub<{ ok: true }>(`/api/links/${id}`, { method: 'DELETE' });
export const fetchRules = () => hub<Jsonified<LinkRule>[]>('/api/link-rules');
export const addRule = (slug: string, choice: RuleChoice) =>
  hub<{ rule: Jsonified<LinkRule>; filed: number }>('/api/link-rules', { method: 'POST', body: { slug, host: choice.host, pathPrefix: choice.pathPrefix } });
export const deleteRule = (id: number) => hub<{ ok: true }>(`/api/link-rules/${id}`, { method: 'DELETE' });
export const fileSession = (id: string, slug: string, always: boolean) =>
  hub<{ ok: true }>(`/api/inbox/sessions/${id}/file`, { method: 'POST', body: { slug, always } });

// Phase 7: claude.ai chats, Claude Project mappings, the data-export import.
export type ChatDto = Jsonified<Chat>;
export type ClaudeProjectRow = { id: string; name: string | null; projectSlug: string | null; yamlSlug: string | null; chats: number };
export type ClaudeProjects = { claudeProjects: ClaudeProjectRow[]; extension: { id: string; lastHeard: { at: string; chatId: string } | null } };
export type ImportResult = { chats: number; added: number; claudeProjects: number; skipped: number; filed: number; inbox: number };

/** Files a chat by hand, or (null) back to automatic filing. */
export const fileChat = (id: string, slug: string | null) => hub<{ chat: ChatDto }>(`/api/chats/${id}`, { method: 'PUT', body: { slug } });
export const fetchClaudeProjects = () => hub<ClaudeProjects>('/api/claude-projects');
export const mapClaudeProject = (id: string, slug: string | null) =>
  hub<{ ok: true; moved: number }>(`/api/claude-projects/${id}`, { method: 'PUT', body: { slug } });

/** Uploads the export (.zip as downloaded, or conversations.json). */
export async function importExport(file: File): Promise<ImportResult> {
  const res = await fetch('/api/import/claude-export', {
    method: 'POST',
    headers: { 'X-Hub-Token': token(), 'Content-Type': /\.zip$/i.test(file.name) ? 'application/zip' : 'application/json' },
    body: file,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new HubError(json.error ?? `Import failed (${res.status})`, res.status, json);
  return json as ImportResult;
}

// Phase 8: newest activity per project (home page), and one project's timeline.
export type { ActivityEvent, ProjectActivity };
export const fetchActivity = () => hub<Record<string, ProjectActivity>>('/api/activity');
export const fetchTimeline = (slug: string, limit: number) =>
  hub<{ events: ActivityEvent[]; total: number }>(`/api/projects/${slug}/activity?limit=${limit}`);

// Applications: Career HQ's review queue and fill sheets (read only; status
// changes run Career HQ's own command through /api/launch).
export type { Application, FieldCount, FillPart, FillSheet, ShorterDraft };
/** The queue plus any other queue files found but not shown (the newer one wins). */
export type ShownQueue = Queue & { others: string[] };
export type QueueResponse = ShownQueue | { file: string; error: string };
export const queueOk = (r: QueueResponse | undefined): r is ShownQueue => !!r && 'items' in r;
export const fetchQueue = (slug: string) => hub<QueueResponse>(`/api/projects/${slug}/applications`);
export const fetchFillSheet = (slug: string, id: string) => hub<FillSheet>(`/api/projects/${slug}/applications/${encodeURIComponent(id)}/fill-sheet`);
/**
 * Runs Career HQ's status command for one application. On failure the
 * HubError's body has `output` (the command's last lines) and `command` (to copy),
 * or `current` (the queue) when the page was stale.
 */
export const setApplicationStatus = (slug: string, id: string, status: AppStatus, version: string) =>
  hub<{ command: string; queue: ShownQueue }>('/api/launch', { method: 'POST', body: { kind: 'queue-status', slug, id, status, version } });

/**
 * Runs Career HQ's `review_queue.py outcome` for a submitted application
 * (`pending` clears it). `version` is the queue the page loaded. On failure the
 * HubError's body has `command` (to copy) and `output`, or `current` on a 409.
 */
export const setApplicationOutcome = (slug: string, id: string, outcome: OutcomeChoice, version: string) =>
  hub<{ command: string; message: string; queue: ShownQueue }>('/api/launch', { method: 'POST', body: { kind: 'queue-outcome', slug, id, outcome, version } });

/**
 * Runs Career HQ's approve-draft for one pending shorter draft. `sha256` is of
 * the draft exactly as the page showed it. On failure the HubError's body has
 * `command` (to copy) and `output`.
 */
export const approveShorterDraft = (slug: string, id: string, question: number, sha256: string) =>
  hub<{ command: string; message: string; queue: ShownQueue }>('/api/launch', { method: 'POST', body: { kind: 'approve-draft', slug, id, question, sha256 } });

/**
 * Career HQ's launch commands (open-letter, open-resume, resume-pdf,
 * launch-apply, launch-build): each returns with Career HQ's one line
 * (resume-pdf waits for Word's export, up to 2 minutes); launch-apply and
 * launch-build leave a Terminal window running Claude Code. On failure the
 * HubError's body has `command` (to copy) and `output`.
 */
export type CareerLaunchKind = 'open-letter' | 'open-resume' | 'resume-pdf' | 'launch-apply' | 'launch-build';
export const runCareerLaunch = (kind: CareerLaunchKind, slug: string, id: string) =>
  hub<{ command: string; message: string }>('/api/launch', { method: 'POST', body: { kind, slug, id } });

/** Career HQ's upload-time check of an application's resume and cover letter PDFs (fill_plan.py files), via the hub's cache. */
export type { DocCheck, PdfCheck } from '../../src/server/pdf-check.ts';
import type { PdfCheck } from '../../src/server/pdf-check.ts';
export const fetchPdfCheck = (slug: string, id: string) => hub<PdfCheck>(`/api/projects/${slug}/applications/${encodeURIComponent(id)}/pdf-check`);

/**
 * "Add a job": Career HQ's launch-manual with a link, pasted posting text, or
 * both. The text goes only to the hub, which hands it to Career HQ on stdin.
 */
export const launchManualJob = (slug: string, job: { url?: string; text?: string }) =>
  hub<{ command: string; message: string }>('/api/launch', { method: 'POST', body: { kind: 'launch-manual', slug, ...job } });

// Career HQ's job feed (read only).
export type { Feed, Posting };
export type ShownFeed = Feed & { others: string[] };
export type FeedResponse = ShownFeed | { file: string; error: string };
export const feedOk = (r: FeedResponse | undefined): r is ShownFeed => !!r && 'postings' in r;
export const fetchJobFeed = (slug: string) => hub<FeedResponse>(`/api/projects/${slug}/job-feed`);

// Connectors (Settings → Connections). The page only ever gets status: secret
// fields come back as `saved: true/false`, never their values.
export type { ConnectorStatus, FieldStatus } from '../../src/server/connectors/types.ts';
import type { ConnectorStatus } from '../../src/server/connectors/types.ts';
export const fetchConnectors = () => hub<ConnectorStatus[]>('/api/connectors');
export const saveConnectorFields = (id: string, values: Record<string, string>) =>
  hub<ConnectorStatus>(`/api/connectors/${id}/fields`, { method: 'PUT', body: values });
export const removeConnectorField = (id: string, key: string) =>
  hub<ConnectorStatus>(`/api/connectors/${id}/fields/${key}`, { method: 'DELETE' });
export const connectConnector = (id: string, returnTo?: '/settings#connections' | '/today' | '/') =>
  hub<{ status: ConnectorStatus; redirect?: string }>(`/api/connectors/${id}/connect`, { method: 'POST', body: returnTo ? { returnTo } : {} });
/** Sends a credentials file's JSON; the server keeps only the connector's fields from it. */
export const importConnectorFile = (id: string, json: unknown) => hub<ConnectorStatus>(`/api/connectors/${id}/import`, { method: 'POST', body: json });
export type CalendarDefaults = { eventMinutes: number; reminderMinutes: number; allDayReminderMinutes: number };
export const fetchCalendarDefaults = () => hub<CalendarDefaults>('/api/settings/calendar');
export const saveCalendarDefaults = (d: Partial<CalendarDefaults>) => hub<CalendarDefaults>('/api/settings/calendar', { method: 'PUT', body: d });
export const disconnectConnector = (id: string) =>
  hub<{ status: ConnectorStatus }>(`/api/connectors/${id}/disconnect`, { method: 'POST', body: {} });
export const syncConnector = (id: string) => hub<{ status: ConnectorStatus }>(`/api/connectors/${id}/sync`, { method: 'POST', body: {} });

// Today page: cached calendar events, tasks and the landing page setting.
import type { EventDto } from '../../src/server/calendar-routes.ts';
import type { TaskDto } from '../../src/server/tasks.ts';
import type { ConnectorState } from '../../src/server/connectors/types.ts';
export type { EventDto, TaskDto };
export type CalendarAnswer = {
  timeZone: string;
  google: { state: ConnectorState; account: string | null; lastSyncAt: string | null; error: string | null; canConnect: boolean; sample: boolean };
  events: EventDto[];
};
export const fetchCalendar = (project?: string) => hub<CalendarAnswer>(`/api/calendar${project ? `?project=${project}` : ''}`);
export const fetchTasks = (project?: string) => hub<TaskDto[]>(`/api/tasks${project ? `?project=${project}` : ''}`);
export const createTask = (title: string, project?: string | null) => hub<{ task: TaskDto }>('/api/tasks', { method: 'POST', body: { title, project: project ?? null } });
export const updateTask = (id: number, patch: { done?: boolean; project?: string | null; title?: string }) => hub<{ task: TaskDto }>(`/api/tasks/${id}`, { method: 'PUT', body: patch });
export const deleteTask = (id: number) => hub<{ ok: true }>(`/api/tasks/${id}`, { method: 'DELETE' });
export const scheduleTask = (id: number, when: { start: string; allDay?: boolean; end?: string | null }) =>
  hub<{ event: EventDto; removedTask: TaskDto }>(`/api/tasks/${id}/schedule`, { method: 'POST', body: when });
export const deleteEvent = (id: string) => hub<{ ok: true }>(`/api/calendar/events/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const syncGoogle = () => hub<{ status: ConnectorStatus }>('/api/connectors/google/sync', { method: 'POST', body: {} });
export type Landing = 'today' | 'projects';
export const saveLanding = (landing: Landing) => hub<{ landing: Landing }>('/api/settings/general', { method: 'PUT', body: { landing } });

// Quick-add: parse (creates nothing), then createReminder once you confirm.
import type { Backend, Draft as ReminderDraft, ParseResult } from '../../src/server/quick-add.ts';
export type { Backend, ReminderDraft, ParseResult };
export const parseQuickAdd = (text: string) => hub<ParseResult>('/api/quick-add', { method: 'POST', body: { text } });
export type CreatedDto = { kind: 'event'; event: EventDto } | { kind: 'task'; task: TaskDto };
export const createReminder = (draft: Omit<ReminderDraft, 'kind'>) => hub<CreatedDto>('/api/reminders', { method: 'POST', body: draft });
export const fetchQuickAddBackend = () => hub<{ backend: Backend }>('/api/settings/quick-add');
export const saveQuickAddBackend = (backend: Backend) => hub<{ backend: Backend }>('/api/settings/quick-add', { method: 'PUT', body: { backend } });

// Note date suggestions you dismissed, as SHA-256 hashes of the line (the text never leaves the page for this).
export const fetchNoteDismissals = (slug: string) => hub<string[]>(`/api/projects/${slug}/note-dismissals`);
export const dismissNoteLine = (slug: string, hash: string) => hub<{ ok: true }>(`/api/projects/${slug}/note-dismissals`, { method: 'POST', body: { hash } });

// Email (read-only Gmail, metadata only).
export type EmailState = 'off' | 'not-set-up' | 'needs-reconnect' | 'needs-gmail' | 'ready' | 'error';
export type EmailStatus = {
  state: EmailState;
  enabled: boolean;
  claudeSort: boolean;
  schoolDomain: string | null;
  schoolLabel: string | null;
  lastSyncAt: string | null;
  error: string | null;
  canConnect: boolean;
  sample: boolean;
  /** Claude sorting, as counts only (null while Google isn't set up). */
  claude: EmailClaudeStats | null;
};
export type EmailClaudeStats = {
  sorted: number;
  waiting: number | null;
  lastRun: { at: string; ok: boolean; sorted: number; error: string | null; retryAt: string | null } | null;
};
export type EmailBucket = 'priority' | 'other' | 'low';
export type EmailDto = {
  id: string;
  from: { name: string | null; address: string };
  subject: string;
  snippet: string;
  receivedAt: string;
  unread: boolean;
  category: string | null;
  school: boolean;
  link: string;
  bucket: EmailBucket;
  reason: string | null;
  source: 'correction' | 'rule' | 'claude' | null;
  project: string | null;
};
export type EmailAnswer = { status: EmailStatus; messages: EmailDto[] };
export const fetchEmail = (project?: string) => hub<EmailAnswer>(`/api/email${project ? `?project=${project}` : ''}`);
export const saveEmailSettings = (patch: { enabled?: boolean; claudeSort?: boolean; schoolDomain?: string; schoolLabel?: string }) => hub<{ status: EmailStatus }>('/api/email/settings', { method: 'PUT', body: patch });
export const syncEmail = () => hub<{ status: EmailStatus }>('/api/email/sync', { method: 'POST', body: {} });
export const correctEmail = (body: { messageId: string; verdict: 'priority' | 'not' | 'clear'; scope?: 'sender' | 'domain' }) =>
  hub<{ changed: number }>('/api/email/corrections', { method: 'POST', body });

// Portfolio (read-only, through SnapTrade). Dollar amounts come only when the page asks with reveal.
export type PortfolioState = 'not-set-up' | 'ready' | 'needs-fixing' | 'key-rejected' | 'error';
export type PortfolioStatus = {
  state: PortfolioState;
  lastSyncAt: string | null;
  error: string | null;
  accountCount: number;
  connections: { name: string; type: string | null; disabled: boolean; disabledAt: string | null; delayed: boolean }[];
  asOf: string | null;
  history: 'on' | 'off' | null;
  canConnect: boolean;
  hideDollars: boolean;
  sample: boolean;
};
export type PortfolioAccountName = { id: string; name: string; defaultName: string; renamed: boolean; asOf: string | null };
export const fetchPortfolioStatus = () => hub<PortfolioStatus>('/api/portfolio/status');
export const fetchPortfolioAccounts = () => hub<PortfolioAccountName[]>('/api/portfolio/accounts');
export const syncPortfolio = () => hub<PortfolioStatus>('/api/portfolio/sync', { method: 'POST', body: {} });
export const portfolioPortal = (fix: boolean) => hub<{ url: string }>('/api/portfolio/portal', { method: 'POST', body: { fix } });
export const renamePortfolioAccount = (id: string, name: string | null) => hub<{ ok: true }>(`/api/portfolio/accounts/${id}`, { method: 'PUT', body: { name } });
export const savePortfolioSettings = (patch: { hideDollars: boolean }) => hub<PortfolioStatus>('/api/portfolio/settings', { method: 'PUT', body: patch });

// Portfolio data for the card and page. Dollar amounts come only with reveal
// (the eye button); otherwise the server leaves them out.
export type { HoldingView, PortfolioView, Slice } from '../../src/server/portfolio-view.ts';
import type { PortfolioView as PView } from '../../src/server/portfolio-view.ts';
export type PortfolioAnswer = { status: PortfolioStatus; view: PView | null };
export const fetchPortfolio = (reveal: boolean, account: string | null) => {
  const q = new URLSearchParams();
  if (reveal) q.set('reveal', '1');
  if (account) q.set('account', account);
  const qs = q.toString();
  return hub<PortfolioAnswer>(`/api/portfolio${qs ? `?${qs}` : ''}`);
};
