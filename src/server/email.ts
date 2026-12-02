// Email: read-only Gmail, metadata only, cached for 14 days.
//
// - Sync (at start, every 10 minutes with the Google connector, and on Sync
//   now): the first time, every inbox message from the last 14 days; after
//   that, only what Gmail's history API says changed. An expired history id
//   means a full sync again.
// - Kept per message: sender name and address, subject, snippet (200 chars),
//   date, unread, Gmail category, the school flags and a Gmail link. To/Cc are
//   read only to set the school flag, then dropped. The school domain and label
//   name are Settings fields kept in the local database, empty by default.
// - "People I've written to": once a day, To/Cc of your Sent mail (last 12
//   months), stored only as keyed hashes (HMAC-SHA-256; the key is in the Keychain).
// - Messages older than 14 days, or no longer in the inbox, are deleted.
//   Turning Email off (or disconnecting Google) deletes every email table,
//   the sync bookkeeping and the hash key.
//
// Never: bodies, attachments, sending, archiving, labelling, deleting or
// marking anything read. Email never goes through /agent or MCP.
import crypto from 'node:crypto';
import { and, desc, eq, lt, notInArray } from 'drizzle-orm';
import type { Db } from './db/index.ts';
import { emailContacts, emailCorrections, emailMessages, type EmailMessage } from './db/schema.ts';
import { GRANTED_SCOPES, GMAIL_SCOPE, EMAIL_ENABLED, emailEnabled, gmailGranted } from './connectors/google.ts';
import { GmailNotGranted, HistoryExpired, INBOX_HEADERS, pool, GMAIL_CONCURRENCY, SENT_HEADERS, type GmailBackend, type GmailMessage } from './connectors/gmail.ts';
import type { ConnectorRegistry } from './connectors/registry.ts';
import { ConnectorError } from './connectors/types.ts';
import { scrub } from './secrets.ts';
import { getSetting, setSetting } from './settings.ts';
import { addressesIn, CACHE_DAYS, categoryOf, cutSnippet, gmailLink, isSchoolAddress, parseFrom, SENT_DAYS } from './email-rules.ts';

/** Inbox messages kept at most (newest first). */
export const MAX_MESSAGES = 1000;
/** Sent messages read per contacts refresh at most. */
export const MAX_SENT = 5000;
export const CONTACTS_EVERY_MS = 24 * 3600_000;
const DAY = 24 * 3600_000;
/** The Keychain item (under the Google connector) holding the hash key. */
export const HASH_KEY = 'email-hash-key';

const S = {
  historyId: 'email.history-id',
  account: 'email.account',
  schoolLabelId: 'email.school-label-id',
  schoolDomain: 'email.school-domain',
  schoolLabel: 'email.school-label',
  lastSyncAt: 'email.last-sync-at',
  lastError: 'email.last-error',
  contactsAt: 'email.contacts-at',
  claudeSort: 'email.claude-sort',
} as const;
/** Bookkeeping deleted with the email data. (The Claude switch is a preference and stays.) */
// The school domain and label name are preferences too, and stay.
const DATA_SETTINGS = [S.historyId, S.account, S.schoolLabelId, S.lastSyncAt, S.lastError, S.contactsAt];

export type EmailState = 'off' | 'not-set-up' | 'needs-reconnect' | 'needs-gmail' | 'ready' | 'error';
export type EmailStatus = {
  state: EmailState;
  enabled: boolean;
  claudeSort: boolean;
  lastSyncAt: string | null;
  error: string | null;
  /** Settings fields (local only): mail to this domain, or with this Gmail label, gets the school pill. */
  schoolDomain: string | null;
  schoolLabel: string | null;
  /** The Google connector's client is saved, so Connect/Reconnect can be clicked. */
  canConnect: boolean;
  sample: boolean;
};

export type EmailDeps = {
  db: Db;
  registry: ConnectorRegistry;
  backend: GmailBackend;
  now?: () => Date;
  onChange?: () => void;
  log?: (line: string) => void;
  /** Sample data: email comes from the seeded tables and never syncs. */
  sample?: boolean;
  /** Called after the cache changed, to re-apply the sorting rules (phase 2). */
  afterChange?: () => Promise<void> | void;
};

export function emailService(deps: EmailDeps) {
  const { db, registry, backend, now = () => new Date(), onChange = () => {}, log = () => {}, sample = false } = deps;
  const google = () => registry.context('google');
  let syncing: Promise<void> | null = null;
  let contactsRunning: Promise<void> | null = null;
  let key: Buffer | null = null;

  const get = (k: string) => getSetting(db, k);
  const set = (k: string, v: unknown) => setSetting(db, k, v);

  /** The HMAC key, created on first use and kept in the Keychain. */
  async function hashKey(): Promise<Buffer> {
    if (key) return key;
    const secrets = google().secrets;
    let hex = await secrets.get(HASH_KEY);
    if (!hex || !/^[0-9a-f]{64}$/.test(hex)) {
      hex = crypto.randomBytes(32).toString('hex');
      await secrets.set(HASH_KEY, hex);
    }
    key = Buffer.from(hex, 'hex');
    return key;
  }
  /** A keyed hash of a lowercased address or domain. Only this is ever stored. */
  async function hash(value: string): Promise<string> {
    return crypto.createHmac('sha256', await hashKey()).update(value.trim().toLowerCase()).digest('hex');
  }

  const str = (k: string) => {
    const v = get(k);
    return typeof v === 'string' && v ? v : null;
  };
  const schoolDomain = () => str(S.schoolDomain);
  const schoolLabel = () => str(S.schoolLabel);

  function status(): EmailStatus {
    const ctx = google();
    const enabled = sample || emailEnabled(ctx);
    const conn = registry.state('google');
    const lastSyncAt = (get(S.lastSyncAt) as string | null) ?? null;
    const error = (get(S.lastError) as string | null) ?? null;
    const canConnect = !sample && typeof ctx.getSetting('client-id') === 'string';
    const base = { enabled, claudeSort: get(S.claudeSort) === true, lastSyncAt, error: null as string | null, schoolDomain: schoolDomain(), schoolLabel: schoolLabel(), canConnect, sample };
    if (sample) return { ...base, state: 'ready' };
    if (!enabled) return { ...base, state: 'off' };
    if (conn === 'not-set-up') return { ...base, state: 'not-set-up' };
    if (conn === 'needs-reconnect') return { ...base, state: 'needs-reconnect' };
    if (!gmailGranted(ctx)) return { ...base, state: 'needs-gmail' };
    return error ? { ...base, state: 'error', error } : { ...base, state: 'ready' };
  }
  const canSync = () => {
    const s = status().state;
    return !sample && (s === 'ready' || s === 'error');
  };

  /** Turns a Gmail message into a row, or null if it isn't one to keep. */
  function toRow(m: GmailMessage, at: Date): Omit<EmailMessage, 'bucket' | 'reason' | 'source' | 'projectSlug' | 'claudeBucket' | 'claudeReason' | 'claudeConfidence' | 'classifiedAt'> | null {
    const labels = m.labelIds ?? [];
    if (!labels.includes('INBOX')) return null;
    const h = (name: string) => m.payload?.headers?.find((x) => x.name.toLowerCase() === name.toLowerCase())?.value;
    const from = parseFrom(h('From'));
    if (!from) return null;
    const received = Number(m.internalDate ?? NaN);
    const receivedAt = Number.isFinite(received) ? new Date(received) : new Date(Date.parse(h('Date') ?? '') || at.getTime());
    if (receivedAt.getTime() < at.getTime() - CACHE_DAYS * DAY) return null;
    const schoolLabelId = get(S.schoolLabelId);
    return {
      id: m.id,
      threadId: m.threadId,
      fromName: from.name,
      fromAddress: from.address,
      fromDomain: from.domain,
      subject: (h('Subject') ?? '').slice(0, 500),
      snippet: cutSnippet(m.snippet ?? ''),
      receivedAt,
      unread: labels.includes('UNREAD'),
      category: categoryOf(labels),
      // To and Cc are used here and nowhere else; only the flag is kept.
      schoolAddress: isSchoolAddress(h('To'), h('Cc'), schoolDomain()),
      schoolLabel: typeof schoolLabelId === 'string' && labels.includes(schoolLabelId),
      link: gmailLink(m.id, (get(S.account) as string | null) ?? null),
      syncedAt: at,
    };
  }

  async function fetchAndStore(ids: string[]) {
    const at = now();
    const msgs = await pool(ids, GMAIL_CONCURRENCY, (id) => backend.get(id, INBOX_HEADERS));
    db.transaction((tx) => {
      msgs.forEach((m, i) => {
        const row = m ? toRow(m, at) : null;
        if (!row) {
          tx.delete(emailMessages).where(eq(emailMessages.id, ids[i])).run();
          return;
        }
        const { id: _id, ...meta } = row;
        // Metadata only: the sorting and Claude's cached answer stay.
        tx.insert(emailMessages).values(row).onConflictDoUpdate({ target: emailMessages.id, set: meta }).run();
      });
    });
  }

  async function refreshLabels() {
    const name = schoolLabel();
    const label = name ? (await backend.labels()).find((l) => l.name.trim().toLowerCase() === name.toLowerCase()) : undefined;
    set(S.schoolLabelId, label?.id ?? null);
  }

  async function fullSync() {
    const profile = await backend.profile();
    set(S.account, profile.emailAddress);
    await refreshLabels();
    const ids = await backend.list(`in:inbox newer_than:${CACHE_DAYS}d`, MAX_MESSAGES);
    await fetchAndStore(ids);
    if (ids.length) db.delete(emailMessages).where(notInArray(emailMessages.id, ids)).run();
    else db.delete(emailMessages).run();
    set(S.historyId, profile.historyId);
  }

  async function incrementalSync(start: string) {
    await refreshLabels();
    const { historyId, changes } = await backend.history(start);
    // The last change to each message decides what happens to it.
    const action = new Map<string, 'delete' | 'fetch' | { labels: string[] }>();
    const cached = (id: string) => !!db.select({ id: emailMessages.id }).from(emailMessages).where(eq(emailMessages.id, id)).get();
    for (const c of changes) {
      if (c.deleted || (c.labelIds && !c.labelIds.includes('INBOX'))) action.set(c.id, 'delete');
      else if (c.added || !c.labelIds || action.get(c.id) === 'fetch' || !cached(c.id)) action.set(c.id, 'fetch');
      // A label change on a message we have: read/unread, category or CU, no fetch needed.
      else action.set(c.id, { labels: c.labelIds });
    }
    const schoolLabelId = get(S.schoolLabelId);
    const toFetch: string[] = [];
    db.transaction((tx) => {
      for (const [id, a] of action) {
        if (a === 'delete') tx.delete(emailMessages).where(eq(emailMessages.id, id)).run();
        else if (a === 'fetch') toFetch.push(id);
        else
          tx.update(emailMessages)
            .set({ unread: a.labels.includes('UNREAD'), category: categoryOf(a.labels), schoolLabel: typeof schoolLabelId === 'string' && a.labels.includes(schoolLabelId) })
            .where(eq(emailMessages.id, id))
            .run();
      }
    });
    await fetchAndStore(toFetch);
    set(S.historyId, historyId);
  }

  function prune() {
    db.delete(emailMessages).where(lt(emailMessages.receivedAt, new Date(now().getTime() - CACHE_DAYS * DAY))).run();
    // Keep only the newest MAX_MESSAGES.
    const keep = db.select({ id: emailMessages.id }).from(emailMessages).orderBy(desc(emailMessages.receivedAt)).limit(MAX_MESSAGES).all().map((r) => r.id);
    if (keep.length === MAX_MESSAGES) db.delete(emailMessages).where(notInArray(emailMessages.id, keep)).run();
  }

  /** A failure as a short, safe sentence (never Gmail's raw answer). */
  function safe(e: unknown): string {
    if (e instanceof ConnectorError) return scrub(e.message);
    return "Couldn't reach Gmail. It will try again at the next sync.";
  }

  /** One sync, unless one is running (then waits for it). Never throws. */
  function sync(): Promise<void> {
    if (syncing) return syncing;
    syncing = (async () => {
      if (!canSync()) return;
      try {
        const start = get(S.historyId);
        if (typeof start === 'string' && start) {
          try {
            await incrementalSync(start);
          } catch (e) {
            if (!(e instanceof HistoryExpired)) throw e;
            await fullSync();
          }
        } else await fullSync();
        prune();
        set(S.lastSyncAt, now().toISOString());
        set(S.lastError, null);
        await deps.afterChange?.();
      } catch (e) {
        if (e instanceof GmailNotGranted) {
          const ctx = google();
          const g = ctx.getSetting(GRANTED_SCOPES);
          ctx.setSetting(GRANTED_SCOPES, Array.isArray(g) ? g.filter((s) => s !== GMAIL_SCOPE) : null);
        }
        const message = safe(e);
        set(S.lastError, message);
        log(`Email: sync failed: ${message}`);
      } finally {
        onChange();
      }
      void refreshContacts();
    })().finally(() => {
      syncing = null;
    });
    return syncing;
  }

  /** "People I've written to", once a day: To/Cc of Sent mail, hashed straight away. */
  function refreshContacts(force = false): Promise<void> {
    if (contactsRunning) return contactsRunning;
    const last = get(S.contactsAt);
    const lastMs = typeof last === 'string' ? Date.parse(last) : NaN;
    if (!force && Number.isFinite(lastMs) && now().getTime() - lastMs < CONTACTS_EVERY_MS) return Promise.resolve();
    if (!canSync()) return Promise.resolve();
    contactsRunning = (async () => {
      try {
        const startedAt = now();
        // After the first run, only mail sent since the last one (with a day's overlap).
        const q = Number.isFinite(lastMs) ? `in:sent after:${Math.floor((lastMs - DAY) / 1000)}` : `in:sent newer_than:${SENT_DAYS}d`;
        const ids = await backend.list(q, MAX_SENT);
        const msgs = await pool(ids, GMAIL_CONCURRENCY, (id) => backend.get(id, SENT_HEADERS));
        const latest = new Map<string, number>();
        for (const m of msgs) {
          if (!m) continue;
          const at = Number(m.internalDate ?? NaN);
          const sentAt = Number.isFinite(at) ? at : startedAt.getTime();
          const h = (n: string) => m.payload?.headers?.find((x) => x.name.toLowerCase() === n.toLowerCase())?.value;
          for (const a of [...addressesIn(h('To')), ...addressesIn(h('Cc'))]) {
            const k = await hash(a);
            latest.set(k, Math.max(latest.get(k) ?? 0, sentAt));
          }
        }
        db.transaction((tx) => {
          for (const [h, at] of latest) {
            const lastSentAt = new Date(at);
            const prev = tx.select().from(emailContacts).where(eq(emailContacts.hash, h)).get();
            if (!prev) tx.insert(emailContacts).values({ hash: h, lastSentAt }).run();
            else if (prev.lastSentAt < lastSentAt) tx.update(emailContacts).set({ lastSentAt }).where(eq(emailContacts.hash, h)).run();
          }
          tx.delete(emailContacts).where(lt(emailContacts.lastSentAt, new Date(startedAt.getTime() - SENT_DAYS * DAY))).run();
        });
        set(S.contactsAt, startedAt.toISOString());
        await deps.afterChange?.();
        onChange();
      } catch (e) {
        // Tried again at the next sync; the inbox is unaffected.
        log(`Email: Sent-mail refresh failed: ${safe(e)}`);
      }
    })().finally(() => {
      contactsRunning = null;
    });
    return contactsRunning;
  }

  /** Deletes every cached email table, the bookkeeping and the hash key. */
  async function wipe() {
    db.transaction((tx) => {
      tx.delete(emailMessages).run();
      tx.delete(emailContacts).run();
      tx.delete(emailCorrections).run();
    });
    for (const k of DATA_SETTINGS) set(k, null);
    key = null;
    await google()
      .secrets.delete(HASH_KEY)
      .catch((e: unknown) => log(`Email: couldn't delete the hash key: ${safe(e)}`));
    onChange();
  }

  async function setEnabled(on: boolean) {
    google().setSetting(EMAIL_ENABLED, on ? true : null);
    if (!on) await wipe();
    else void sync();
    onChange();
  }

  /**
   * Saves the school domain and label name (null clears one). The flags come
   * from To/Cc, which aren't kept, so a change re-reads the inbox with a full sync.
   */
  async function setSchool(patch: { domain?: string | null; label?: string | null }) {
    if (patch.domain !== undefined) set(S.schoolDomain, patch.domain);
    if (patch.label !== undefined) set(S.schoolLabel, patch.label);
    set(S.historyId, null);
    onChange();
    await sync();
  }

  function setClaudeSort(on: boolean) {
    set(S.claudeSort, on ? true : null);
    onChange();
  }

  /** Cached messages, newest first, optionally only those linked to a project. */
  function list(slug?: string): EmailMessage[] {
    return db
      .select()
      .from(emailMessages)
      .where(slug ? and(eq(emailMessages.projectSlug, slug)) : undefined)
      .orderBy(desc(emailMessages.receivedAt))
      .all();
  }

  return { status, sync, refreshContacts, wipe, setEnabled, setClaudeSort, setSchool, list, hash, claudeSortOn: () => get(S.claudeSort) === true };
}

export type EmailService = ReturnType<typeof emailService>;

/** What the page gets for a message: the sorting result, never the To/Cc (not kept anyway). */
export const emailDto = (m: EmailMessage) => ({
  id: m.id,
  from: { name: m.fromName, address: m.fromAddress },
  subject: m.subject,
  snippet: m.snippet,
  receivedAt: m.receivedAt.toISOString(),
  unread: m.unread,
  category: m.category,
  school: m.schoolAddress || m.schoolLabel,
  link: m.link,
  bucket: m.bucket,
  reason: m.reason,
  source: m.source,
  project: m.projectSlug,
});
export type EmailDto = ReturnType<typeof emailDto>;
