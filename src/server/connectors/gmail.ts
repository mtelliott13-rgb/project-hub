// Read-only Gmail over the Google connector, metadata only.
//
// Every request goes through gmailUrl(), which can only build these:
// - GET users/me/profile (the history id to start from, and the address for links)
// - GET users/me/labels (to find your "CU" label's id)
// - GET users/me/messages?q=… (ids only)
// - GET users/me/messages/<id>?format=metadata with only the headers below
// - GET users/me/history?startHistoryId=… (what changed since the last sync)
// checkGmailRequest() checks the URL again just before it's sent, so a future
// change can't ask for format=full or raw, a body, or an attachment. Only GET:
// the hub never sends, archives, labels, deletes or marks mail as read.
//
// At most GMAIL_CONCURRENCY requests at a time; a 429 or rate-limit 403 waits
// and tries again (1, 2, 4, 8 s), then gives up until the next sync.
import { z } from 'zod';
import type { GoogleConnector } from './google.ts';
import type { ConnectorRegistry } from './registry.ts';
import { AuthRejected, ConnectorError } from './types.ts';

export const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
/** Inbox messages: who, what, when, and To/Cc only to set the CU flag (then dropped). */
export const INBOX_HEADERS = ['From', 'Subject', 'Date', 'To', 'Cc'] as const;
/** Sent messages: To/Cc only, hashed straight away. */
export const SENT_HEADERS = ['To', 'Cc'] as const;
export const ALLOWED_HEADERS: readonly string[] = INBOX_HEADERS;
export const GMAIL_CONCURRENCY = 3;
const MESSAGE_FIELDS = 'id,threadId,labelIds,snippet,internalDate,payload/headers';
const BACKOFF_MS = [1000, 2000, 4000, 8000];

type Req =
  | { kind: 'profile' }
  | { kind: 'labels' }
  | { kind: 'list'; q: string; pageToken?: string; maxResults: number }
  | { kind: 'message'; id: string; headers: readonly string[] }
  | { kind: 'history'; startHistoryId: string; pageToken?: string };

const ID = /^[0-9a-zA-Z_-]{1,64}$/;

/** The only way a Gmail URL is built. */
export function gmailUrl(r: Req): string {
  switch (r.kind) {
    case 'profile':
      return `${GMAIL_API}/profile?fields=historyId,emailAddress`;
    case 'labels':
      return `${GMAIL_API}/labels?fields=labels(id,name)`;
    case 'list': {
      const q = new URLSearchParams({ q: r.q, maxResults: String(r.maxResults), fields: 'messages(id),nextPageToken', includeSpamTrash: 'false' });
      if (r.pageToken) q.set('pageToken', r.pageToken);
      return `${GMAIL_API}/messages?${q}`;
    }
    case 'message': {
      if (!ID.test(r.id)) throw new ConnectorError('bad-answer', 'Gmail sent an unexpected message id.');
      const q = new URLSearchParams({ format: 'metadata', fields: MESSAGE_FIELDS });
      for (const h of r.headers) q.append('metadataHeaders', h);
      return `${GMAIL_API}/messages/${r.id}?${q}`;
    }
    case 'history': {
      const q = new URLSearchParams({
        startHistoryId: r.startHistoryId,
        maxResults: '500',
        fields: 'history(messagesAdded/message(id,labelIds),messagesDeleted/message(id),labelsAdded/message(id,labelIds),labelsRemoved/message(id,labelIds)),nextPageToken,historyId',
      });
      for (const t of ['messageAdded', 'messageDeleted', 'labelAdded', 'labelRemoved']) q.append('historyTypes', t);
      if (r.pageToken) q.set('pageToken', r.pageToken);
      return `${GMAIL_API}/history?${q}`;
    }
  }
}

/**
 * Why a request must not be sent, or null if it's metadata-only. Checked on
 * every request; the tests run every sync path through it too.
 */
export function checkGmailRequest(url: string, method = 'GET'): string | null {
  if (method !== 'GET') return `only GET is allowed (got ${method})`;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'not a URL';
  }
  if (u.origin !== 'https://gmail.googleapis.com') return `not Gmail (${u.origin})`;
  const path = u.pathname.replace('/gmail/v1/users/me', '');
  if (!u.pathname.startsWith('/gmail/v1/users/me/')) return 'not under users/me';
  if (/attachments/i.test(u.pathname)) return 'attachments are never downloaded';
  const format = u.searchParams.get('format');
  if (path === '/profile' || path === '/labels' || path === '/history' || path === '/messages') {
    if (format !== null) return `format is not allowed on ${path}`;
    return null;
  }
  if (/^\/messages\/[0-9a-zA-Z_-]+$/.test(path)) {
    if (format !== 'metadata') return `format must be metadata (got ${format ?? 'none, which means full'})`;
    const headers = u.searchParams.getAll('metadataHeaders');
    if (headers.length === 0) return 'metadataHeaders must be listed (none means all headers)';
    const extra = headers.filter((h) => !ALLOWED_HEADERS.includes(h));
    if (extra.length) return `header not allowed: ${extra.join(', ')}`;
    const fields = u.searchParams.get('fields') ?? '';
    if (!fields || /payload(?!\/headers)|raw|body|parts/.test(fields)) return 'fields must limit the answer to headers and the snippet';
    return null;
  }
  return `not an allowed Gmail request (${path})`;
}

export const headerSchema = z.object({ name: z.string(), value: z.string() });
export const messageSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  labelIds: z.array(z.string()).optional(),
  snippet: z.string().optional(),
  internalDate: z.string().optional(),
  payload: z.object({ headers: z.array(headerSchema).optional() }).optional(),
});
export type GmailMessage = z.infer<typeof messageSchema>;
const listSchema = z.object({ messages: z.array(z.object({ id: z.string() })).optional(), nextPageToken: z.string().optional() });
const msgRef = z.object({ message: z.object({ id: z.string(), labelIds: z.array(z.string()).optional() }) });
const historySchema = z.object({
  historyId: z.string().optional(),
  nextPageToken: z.string().optional(),
  history: z
    .array(
      z.object({
        messagesAdded: z.array(msgRef).optional(),
        messagesDeleted: z.array(msgRef).optional(),
        labelsAdded: z.array(msgRef).optional(),
        labelsRemoved: z.array(msgRef).optional(),
      }),
    )
    .optional(),
});
export type HistoryChange = { id: string; deleted: boolean; labelIds: string[] | null; added: boolean };

/** The saved history id is too old (Gmail keeps about a week): do a full sync. */
export class HistoryExpired extends Error {}
/** The sign-in has no Gmail scope (e.g. the box was unticked): Reconnect to add Gmail. */
export class GmailNotGranted extends ConnectorError {
  constructor() {
    super('gmail-not-granted', 'The Google sign-in has no Gmail access. Reconnect to add Gmail.');
  }
}

export interface GmailBackend {
  profile(): Promise<{ historyId: string; emailAddress: string | null }>;
  labels(): Promise<{ id: string; name: string }[]>;
  /** Message ids matching a Gmail search, newest first, at most `max`. */
  list(q: string, max: number): Promise<string[]>;
  /** One message's metadata, or null if it's gone. */
  get(id: string, headers: readonly string[]): Promise<GmailMessage | null>;
  /** Changes since `startHistoryId`, and the history id to save. Throws HistoryExpired. */
  history(startHistoryId: string): Promise<{ historyId: string; changes: HistoryChange[] }>;
}

/** Runs `fn` over `items`, at most `limit` at a time. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

async function reasons(res: Response): Promise<string[]> {
  const body = (await res.clone().json().catch(() => ({}))) as { error?: { errors?: { reason?: string }[]; status?: string; details?: { reason?: string }[] } };
  return [...(body.error?.errors ?? []).map((e) => e.reason ?? ''), ...(body.error?.details ?? []).map((d) => d.reason ?? ''), body.error?.status ?? ''];
}

export function googleGmailBackend(registry: ConnectorRegistry, g: GoogleConnector, opts: { sleep?: (ms: number) => Promise<void> } = {}): GmailBackend {
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const ctx = () => registry.context(g.id);

  async function get(r: Req): Promise<Response> {
    const url = gmailUrl(r);
    const problem = checkGmailRequest(url);
    if (problem) throw new ConnectorError('refused', `The hub refused its own Gmail request: ${problem}`);
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await g.api(ctx(), url);
      } catch (e) {
        if (e instanceof AuthRejected) await registry.markNeedsReconnect(g.id, e);
        throw e;
      }
      if (res.ok || res.status === 404) return res;
      const why = await reasons(res);
      const limited = res.status === 429 || (res.status === 403 && why.some((x) => x === 'rateLimitExceeded' || x === 'userRateLimitExceeded' || x === 'RATE_LIMIT_EXCEEDED'));
      if (limited && attempt < BACKOFF_MS.length) {
        await sleep(BACKOFF_MS[attempt] + Math.floor(Math.random() * 250));
        continue;
      }
      if (limited) throw new ConnectorError('rate-limited', 'Gmail asked the hub to slow down. It will try again at the next sync.');
      if (why.some((x) => x === 'accessNotConfigured' || x === 'SERVICE_DISABLED')) {
        throw new ConnectorError('api-disabled', 'The Gmail API is turned off for your Google Cloud project. Enable it there (APIs & Services → Library → Gmail API), then click Sync now.');
      }
      if (res.status === 403 && why.some((x) => x === 'insufficientPermissions' || x === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' || x === 'PERMISSION_DENIED')) throw new GmailNotGranted();
      throw new ConnectorError('http', `Gmail answered ${res.status}.`);
    }
  }
  // A list with no matches comes back as 204 No Content (empty body) when a
  // fields mask is used: that's "nothing", not a broken answer.
  const json = async (res: Response) => {
    if (res.status === 204) return {};
    try {
      return await res.json();
    } catch {
      throw new ConnectorError('bad-answer', 'Gmail sent back something unexpected.');
    }
  };

  return {
    async profile() {
      const res = await get({ kind: 'profile' });
      const b = z.object({ historyId: z.string(), emailAddress: z.string().optional() }).safeParse(await json(res));
      if (!b.success) throw new ConnectorError('bad-answer', 'Gmail sent back something unexpected.');
      return { historyId: b.data.historyId, emailAddress: b.data.emailAddress ?? null };
    },
    async labels() {
      const res = await get({ kind: 'labels' });
      const b = z.object({ labels: z.array(z.object({ id: z.string(), name: z.string() })).optional() }).safeParse(await json(res));
      return b.success ? (b.data.labels ?? []) : [];
    },
    async list(q, max) {
      const ids: string[] = [];
      let pageToken: string | undefined;
      while (ids.length < max) {
        const res = await get({ kind: 'list', q, pageToken, maxResults: Math.min(500, max - ids.length) });
        const b = listSchema.safeParse(await json(res));
        if (!b.success) throw new ConnectorError('bad-answer', 'Gmail sent back something unexpected.');
        ids.push(...(b.data.messages ?? []).map((m) => m.id));
        pageToken = b.data.nextPageToken;
        if (!pageToken) break;
      }
      return ids.slice(0, max);
    },
    async get(id, headers) {
      const res = await get({ kind: 'message', id, headers });
      if (res.status === 404) return null;
      const b = messageSchema.safeParse(await json(res));
      return b.success ? b.data : null;
    },
    async history(startHistoryId) {
      const changes: HistoryChange[] = [];
      let pageToken: string | undefined;
      let historyId = startHistoryId;
      for (let page = 0; page < 50; page++) {
        const res = await get({ kind: 'history', startHistoryId, pageToken });
        if (res.status === 404) throw new HistoryExpired();
        const b = historySchema.safeParse(await json(res));
        if (!b.success) throw new ConnectorError('bad-answer', 'Gmail sent back something unexpected.');
        for (const h of b.data.history ?? []) {
          for (const m of h.messagesAdded ?? []) changes.push({ id: m.message.id, deleted: false, added: true, labelIds: m.message.labelIds ?? null });
          for (const m of h.messagesDeleted ?? []) changes.push({ id: m.message.id, deleted: true, added: false, labelIds: null });
          for (const m of [...(h.labelsAdded ?? []), ...(h.labelsRemoved ?? [])]) changes.push({ id: m.message.id, deleted: false, added: false, labelIds: m.message.labelIds ?? null });
        }
        historyId = b.data.historyId ?? historyId;
        pageToken = b.data.nextPageToken;
        if (!pageToken) break;
      }
      return { historyId, changes };
    },
  };
}

/** `pnpm sample`: never asked (sample email is seeded and never syncs), and refuses if it is. */
export function sampleGmailBackend(): GmailBackend {
  const no = async (): Promise<never> => {
    throw new ConnectorError('sample', 'Sample data: no outside requests');
  };
  return { profile: no, labels: no, list: no, get: no, history: no };
}
