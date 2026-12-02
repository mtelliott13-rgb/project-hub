// Email (read-only Gmail): scopes and "Reconnect to add Gmail", metadata-only
// requests, sync and history, the school flag, keyed hashes of Sent addresses,
// rate limits, and Disconnect deleting everything. A fake Google and Gmail
// sit behind a mocked fetch; nothing touches the network. All content is made up.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.ts';
import type { CalendarService } from '../src/server/calendar.ts';
import { MIGRATIONS_DIR } from '../src/server/config.ts';
import { checkGmailRequest, gmailUrl, googleGmailBackend } from '../src/server/connectors/gmail.ts';
import { CALENDAR_SCOPE, GMAIL_SCOPE, googleConnector } from '../src/server/connectors/google.ts';
import { googleCalendarBackend } from '../src/server/connectors/google-calendar.ts';
import { openDb } from '../src/server/db/index.ts';
import { emailContacts, emailCorrections, emailMessages, settings } from '../src/server/db/schema.ts';
import type { EmailService } from '../src/server/email.ts';
import { addressesIn, cutSnippet, isSchoolAddress, parseFrom } from '../src/server/email-rules.ts';
import { execFileSync } from 'node:child_process';
import { localPersonal, notAtHead } from '../scripts/check-secrets.ts';
import { setSetting } from '../src/server/settings.ts';
import { HUB, PAGE_GET, testDeps } from './helpers.ts';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const CLIENT_SECRET = 'GOC' + 'SPX-testtesttesttest';
const REFRESH = '1/' + '/0gTESTREFRESHTOKENxx';
const ACCESS = 'ya' + '29.TESTACCESSTOKENxxxxxx';
const PAGE_WRITE = { ...PAGE_GET, Origin: HUB, 'Content-Type': 'application/json' };
const DAY = 24 * 3600_000;
const clientFile = { installed: { client_id: '1234-abc.apps.googleusercontent.com', client_secret: CLIENT_SECRET } };

type FakeMsg = { id: string; labels: string[]; from: string; subject: string; snippet: string; to?: string; cc?: string; ageDays?: number };

/** A fake Google (token endpoint, calendar) and Gmail. Records every call. */
function fakeGoogle() {
  const g = {
    calls: [] as { url: string; method: string }[],
    grant: [CALENDAR_SCOPE, GMAIL_SCOPE],
    inbox: [] as FakeMsg[],
    sent: [] as FakeMsg[],
    labels: [{ id: 'Label_7', name: 'School' }],
    historyId: '100',
    history: null as null | { status?: number; body?: unknown },
    rateLimitTimes: 0,
    forbidGmail: false,
    fetch: (async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? 'GET';
      g.calls.push({ url, method });
      const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
      if (url === 'https://oauth2.googleapis.com/token') {
        const f = new URLSearchParams(typeof init.body === 'string' ? init.body : '');
        if (f.get('grant_type') === 'authorization_code') return json({ access_token: ACCESS, expires_in: 3600, refresh_token: REFRESH, scope: g.grant.join(' ') });
        return json({ access_token: ACCESS, expires_in: 3600 });
      }
      if (url === 'https://oauth2.googleapis.com/revoke') return json({});
      if (url.startsWith('https://www.googleapis.com/calendar/v3/')) return json({ summary: 'someone@example.com', items: [] });
      if (!url.startsWith('https://gmail.googleapis.com/')) return new Response('not found', { status: 404 });
      if (g.forbidGmail) return json({ error: { code: 403, errors: [{ reason: 'insufficientPermissions' }], status: 'PERMISSION_DENIED' } }, 403);
      if (g.rateLimitTimes > 0) {
        g.rateLimitTimes--;
        return json({ error: { code: 429, errors: [{ reason: 'rateLimitExceeded' }] } }, 429);
      }
      const u = new URL(url);
      const p = u.pathname.replace('/gmail/v1/users/me', '');
      if (p === '/profile') return json({ historyId: g.historyId, emailAddress: 'me@example.com' });
      if (p === '/labels') return json({ labels: g.labels });
      if (p === '/messages') {
        const q = u.searchParams.get('q') ?? '';
        const box = q.startsWith('in:sent') ? g.sent : g.inbox;
        return json({ messages: box.map((m) => ({ id: m.id, threadId: `t-${m.id}` })) });
      }
      if (p === '/history') return g.history ? json(g.history.body ?? {}, g.history.status ?? 200) : json({ historyId: g.historyId });
      const m = /^\/messages\/(.+)$/.exec(p);
      if (m) {
        const msg = [...g.inbox, ...g.sent].find((x) => x.id === m[1]);
        if (!msg) return json({ error: { code: 404 } }, 404);
        const want = u.searchParams.getAll('metadataHeaders');
        const all: Record<string, string | undefined> = { From: msg.from, Subject: msg.subject, Date: 'Mon, 1 Jan 2026 10:00:00 +0000', To: msg.to, Cc: msg.cc };
        return json({
          id: msg.id,
          threadId: `t-${msg.id}`,
          labelIds: msg.labels,
          snippet: msg.snippet,
          internalDate: String(Date.now() - (msg.ageDays ?? 0) * DAY),
          payload: { headers: want.filter((h) => all[h] !== undefined).map((h) => ({ name: h, value: all[h]! })) },
        });
      }
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch,
  };
  return g;
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-hub-email-'));
  dirs.push(dir);
  const db = openDb(path.join(dir, 'hub.db'), MIGRATIONS_DIR);
  const fake = fakeGoogle();
  const sleeps: number[] = [];
  let calendar!: CalendarService;
  let email!: EmailService;
  const google = googleConnector({
    onSync: async () => {
      const { account } = await calendar.sync();
      await email.sync();
      return { account };
    },
    onDisconnect: () => email.wipe(),
  });
  const t = testDeps(db, {
    connectors: [google],
    fetch: fake.fetch,
    calendarBackend: (reg) => googleCalendarBackend(reg, google),
    gmailBackend: (reg) =>
      googleGmailBackend(reg, google, {
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }),
  });
  calendar = t.calendar;
  email = t.email;
  fs.writeFileSync(t.projectsFile, 'projects:\n  - slug: demo\n    name: Demo\n');
  t.store.reload();
  const app = createApp(t.deps);
  const req = (p: string, init: RequestInit = {}) => app.request(`${HUB}${p}`, init);
  const json = async (p: string, init: RequestInit = {}) => (await req(p, { headers: PAGE_GET, ...init })).json();
  return { db, t, fake, req, json, email, sleeps };
}
type S = ReturnType<typeof setup>;

const enableEmail = (s: S) => s.req('/api/email/settings', { method: 'PUT', headers: PAGE_WRITE, body: JSON.stringify({ enabled: true }) });
/** Made-up school settings (the real ones live only in the local database). */
const setSchool = (s: S, body: Record<string, string>) => s.req('/api/email/settings', { method: 'PUT', headers: PAGE_WRITE, body: JSON.stringify(body) });

async function connect(s: S) {
  await s.req('/api/connectors/google/import', { method: 'POST', headers: PAGE_WRITE, body: JSON.stringify(clientFile) });
  const r = await s.json('/api/connectors/google/connect', { method: 'POST', headers: PAGE_WRITE, body: '{}' });
  const auth = new URL(r.redirect);
  await s.req(`/oauth/google/callback?state=${auth.searchParams.get('state')}&code=test-code`);
  // Email's Sent-mail refresh runs in the background after a sync; let it finish.
  await s.email.refreshContacts();
  return auth;
}

const sample = (): FakeMsg[] => [
  { id: 'm1', labels: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL'], from: '"Ada Example" <ada@example.com>', subject: 'Coffee next week?', snippet: 'Are you free on Tuesday', to: 'me@example.com' },
  { id: 'm2', labels: ['INBOX', 'CATEGORY_PROMOTIONS'], from: 'Shop <deals@shop.example.com>', subject: 'Sale', snippet: 'x'.repeat(300), to: 'me@example.com' },
  { id: 'm3', labels: ['INBOX', 'CATEGORY_UPDATES'], from: 'Registrar <noreply@example.org>', subject: 'Class update', snippet: 'Room change', to: 'Me <student@school.example>' },
  { id: 'm4', labels: ['INBOX', 'Label_7'], from: 'prof@example.net', subject: 'Forwarded', snippet: 'Labelled school', to: 'me@example.com' },
  { id: 'm5', labels: ['INBOX'], from: 'Old <old@example.com>', subject: 'Too old', snippet: '', ageDays: 20 },
];

describe('Gmail scopes', () => {
  it('asks only for calendar.events until the Email toggle is on, then adds gmail.readonly', async () => {
    const s = setup();
    await s.req('/api/connectors/google/import', { method: 'POST', headers: PAGE_WRITE, body: JSON.stringify(clientFile) });
    const off = new URL((await s.json('/api/connectors/google/connect', { method: 'POST', headers: PAGE_WRITE, body: '{}' })).redirect);
    expect(off.searchParams.get('scope')).toBe(CALENDAR_SCOPE);
    expect((await s.json('/api/email')).status.state).toBe('off');
    await enableEmail(s);
    const on = new URL((await s.json('/api/connectors/google/connect', { method: 'POST', headers: PAGE_WRITE, body: '{}' })).redirect);
    expect(on.searchParams.get('scope')?.split(' ')).toEqual([CALENDAR_SCOPE, GMAIL_SCOPE]);
    expect(on.searchParams.get('scope')).not.toMatch(/gmail\.(modify|send|compose|insert|labels)|mail\.google\.com/);
  });

  it('connects with calendar only when Gmail is left unticked, and says "Reconnect to add Gmail"', async () => {
    const s = setup();
    s.fake.grant = [CALENDAR_SCOPE];
    await enableEmail(s);
    await connect(s);
    const conn = (await s.json('/api/connectors')).find((c: { id: string }) => c.id === 'google');
    expect(conn.state).toBe('connected');
    expect((await s.json('/api/email')).status).toMatchObject({ state: 'needs-gmail', enabled: true });
    // Gmail was never asked.
    expect(s.fake.calls.some((c) => c.url.startsWith('https://gmail.googleapis.com/'))).toBe(false);
  });

  it('a 403 for missing permission turns into "Reconnect to add Gmail"', async () => {
    const s = setup();
    await enableEmail(s);
    s.fake.forbidGmail = true;
    await connect(s);
    expect((await s.json('/api/email')).status.state).toBe('needs-gmail');
    expect((await s.json('/api/connectors'))[0].state).toBe('connected');
  });

  it('reports not-set-up before Google is connected', async () => {
    const s = setup();
    await enableEmail(s);
    expect((await s.json('/api/email')).status.state).toBe('not-set-up');
  });
});

describe('metadata only', () => {
  it('every Gmail request in a full sync, a history sync and the Sent refresh is a metadata-only GET', async () => {
    const s = setup();
    s.fake.inbox = sample();
    s.fake.sent = [{ id: 's1', labels: ['SENT'], from: 'me@example.com', subject: 'Hi', snippet: '', to: 'ada@example.com', cc: 'Bob <bob@example.org>' }];
    await enableEmail(s);
    await connect(s);
    s.fake.history = { body: { historyId: '120', history: [{ messagesAdded: [{ message: { id: 'm1', labelIds: ['INBOX'] } }] }] } };
    await s.email.sync();
    const gmail = s.fake.calls.filter((c) => c.url.startsWith('https://gmail.googleapis.com/'));
    expect(gmail.length).toBeGreaterThan(5);
    for (const c of gmail) {
      const u = new URL(c.url);
      expect(c.method).toBe('GET');
      expect(u.pathname).not.toMatch(/attachments/i);
      expect(u.searchParams.get('format') ?? 'metadata').toBe('metadata');
      expect(['full', 'raw', 'minimal']).not.toContain(u.searchParams.get('format'));
      if (/\/messages\/[^/]+$/.test(u.pathname)) {
        const headers = u.searchParams.getAll('metadataHeaders');
        expect(headers.length).toBeGreaterThan(0);
        expect(headers.every((h) => ['From', 'Subject', 'Date', 'To', 'Cc'].includes(h))).toBe(true);
        expect(u.searchParams.get('fields')).not.toMatch(/raw|body|parts/);
      }
      expect(checkGmailRequest(c.url, c.method)).toBeNull();
    }
    // Sent mail asks for To and Cc only.
    const sentGet = gmail.find((c) => c.url.includes('/messages/s1'))!;
    expect(new URL(sentGet.url).searchParams.getAll('metadataHeaders')).toEqual(['To', 'Cc']);
  });

  it('refuses full, raw, attachments, unlisted headers and anything but GET', () => {
    const base = 'https://gmail.googleapis.com/gmail/v1/users/me';
    const ok = gmailUrl({ kind: 'message', id: 'abc', headers: ['From'] });
    expect(checkGmailRequest(ok)).toBeNull();
    expect(checkGmailRequest(`${base}/messages/abc?format=full`)).toMatch(/metadata/);
    expect(checkGmailRequest(`${base}/messages/abc?format=raw`)).toMatch(/metadata/);
    expect(checkGmailRequest(`${base}/messages/abc`)).toMatch(/metadata/);
    expect(checkGmailRequest(`${base}/messages/abc?format=metadata&fields=payload/headers`)).toMatch(/metadataHeaders/);
    expect(checkGmailRequest(`${base}/messages/abc?format=metadata&metadataHeaders=Received&fields=payload/headers`)).toMatch(/not allowed/);
    expect(checkGmailRequest(`${base}/messages/abc?format=metadata&metadataHeaders=From&fields=payload`)).toMatch(/fields/);
    expect(checkGmailRequest(`${base}/messages/abc/attachments/x`)).toMatch(/attachments/);
    expect(checkGmailRequest(`${base}/threads/abc?format=full`)).toMatch(/not an allowed/);
    expect(checkGmailRequest(`${base}/messages/abc/modify`, 'POST')).toMatch(/GET/);
    expect(checkGmailRequest(`${base}/messages/send`, 'POST')).toMatch(/GET/);
    expect(checkGmailRequest(`${base}/messages?format=raw`)).toMatch(/format/);
    expect(checkGmailRequest('https://www.googleapis.com/gmail/v1/users/me/messages/abc?format=metadata')).toMatch(/not Gmail/);
  });
});

describe('inbox sync', () => {
  it('keeps the last 14 days of inbox metadata, cut snippets, categories and the school flag, and never To/Cc', async () => {
    const s = setup();
    s.fake.inbox = sample();
    await setSchool(s, { schoolDomain: 'School.Example', schoolLabel: 'school' });
    await enableEmail(s);
    await connect(s);
    const { status, messages } = await s.json('/api/email', { headers: PAGE_GET });
    expect(status).toMatchObject({ state: 'ready', enabled: true, error: null });
    const byId = Object.fromEntries(messages.map((m: { id: string }) => [m.id, m]));
    expect(Object.keys(byId).sort()).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(byId.m1).toMatchObject({ from: { name: 'Ada Example', address: 'ada@example.com' }, subject: 'Coffee next week?', unread: true, category: 'primary', school: false });
    expect(byId.m1.link).toBe('https://mail.google.com/mail/?authuser=me%40example.com#all/m1');
    expect([...byId.m2.snippet].length).toBe(200);
    expect(byId.m2.category).toBe('promotions');
    expect(byId.m3.school).toBe(true); // To at the school domain
    expect(byId.m4.school).toBe(true); // the school label
    expect(status).toMatchObject({ schoolDomain: 'school.example', schoolLabel: 'school' });
    // To/Cc addresses are nowhere in the database.
    const dump = JSON.stringify(s.db.select().from(emailMessages).all()) + JSON.stringify(s.db.select().from(settings).all());
    expect(dump).not.toContain('student@school.example');
  });

  it('later syncs use the history API: new mail, read, archived and deleted', async () => {
    const s = setup();
    s.fake.inbox = sample();
    await enableEmail(s);
    await connect(s);
    const before = s.fake.calls.length;
    s.fake.inbox.push({ id: 'm6', labels: ['INBOX', 'UNREAD'], from: 'New <new@example.com>', subject: 'New one', snippet: 'hello' });
    s.fake.history = {
      body: {
        historyId: '150',
        history: [
          { messagesAdded: [{ message: { id: 'm6', labelIds: ['INBOX', 'UNREAD'] } }] },
          { labelsRemoved: [{ message: { id: 'm1', labelIds: ['INBOX', 'CATEGORY_PERSONAL'] } }] }, // read
          { labelsRemoved: [{ message: { id: 'm2', labelIds: ['CATEGORY_PROMOTIONS'] } }] }, // archived
          { messagesDeleted: [{ message: { id: 'm3' } }] },
        ],
      },
    };
    await s.email.sync();
    const newCalls = s.fake.calls.slice(before).map((c) => new URL(c.url).pathname.replace('/gmail/v1/users/me', ''));
    // No school label is saved, so labels aren't even listed.
    expect(newCalls).toEqual(['/history', '/messages/m6']);
    const rows = Object.fromEntries(s.db.select().from(emailMessages).all().map((r) => [r.id, r]));
    expect(Object.keys(rows).sort()).toEqual(['m1', 'm4', 'm6']);
    expect(rows.m1.unread).toBe(false);
    expect(rows.m6.unread).toBe(true);
    expect(s.db.select().from(settings).all().find((r) => r.key === 'email.history-id')?.value).toBe('150');
  });

  it('an expired history id means a full sync', async () => {
    const s = setup();
    s.fake.inbox = sample();
    await enableEmail(s);
    await connect(s);
    s.fake.inbox = s.fake.inbox.filter((m) => m.id !== 'm2');
    s.fake.history = { status: 404, body: { error: { code: 404 } } };
    s.fake.historyId = '999';
    await s.email.sync();
    expect(s.db.select().from(emailMessages).all().map((r) => r.id).sort()).toEqual(['m1', 'm3', 'm4']);
    expect(s.db.select().from(settings).all().find((r) => r.key === 'email.history-id')?.value).toBe('999');
  });

  it('backs off when Gmail rate-limits, then carries on', async () => {
    const s = setup();
    s.fake.inbox = sample();
    await enableEmail(s);
    s.fake.rateLimitTimes = 2;
    await connect(s);
    expect(s.sleeps.length).toBe(2);
    expect(s.sleeps[0]).toBeGreaterThanOrEqual(1000);
    expect(s.sleeps[1]).toBeGreaterThanOrEqual(2000);
    expect((await s.json('/api/email')).messages).toHaveLength(4);
  });

  it('gives up after repeated rate limits and keeps the calendar connected', async () => {
    const s = setup();
    s.fake.inbox = sample();
    await enableEmail(s);
    s.fake.rateLimitTimes = 50;
    await connect(s);
    const { status } = await s.json('/api/email');
    expect(status.state).toBe('error');
    expect(status.error).toMatch(/slow down/);
    expect((await s.json('/api/connectors'))[0]).toMatchObject({ state: 'connected', error: null });
  });
});

describe('people I have written to', () => {
  it('stores keyed hashes of Sent To/Cc addresses, never the addresses', async () => {
    const s = setup();
    s.fake.sent = [
      { id: 's1', labels: ['SENT'], from: 'me@example.com', subject: 'Hi', snippet: '', to: '"Ada, Example" <Ada@Example.com>', cc: 'bob@example.org' },
      { id: 's2', labels: ['SENT'], from: 'me@example.com', subject: 'Again', snippet: '', to: 'ada@example.com' },
    ];
    await enableEmail(s);
    await connect(s);
    const rows = s.db.select().from(emailContacts).all();
    expect(rows).toHaveLength(2);
    const key = await s.t.secrets.get('google.email-hash-key');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    const hmac = (a: string) => crypto.createHmac('sha256', Buffer.from(key!, 'hex')).update(a).digest('hex');
    expect(rows.map((r) => r.hash).sort()).toEqual([hmac('ada@example.com'), hmac('bob@example.org')].sort());
    // Not a plain SHA-256 that anyone could recompute from a guessed address.
    expect(rows.map((r) => r.hash)).not.toContain(crypto.createHash('sha256').update('ada@example.com').digest('hex'));
    const dump = JSON.stringify(s.db.select().from(emailContacts).all()) + JSON.stringify(s.db.select().from(settings).all());
    expect(dump).not.toMatch(/ada@|bob@/i);
    expect(await s.email.hash('ADA@example.com ')).toBe(hmac('ada@example.com'));
  });
});

describe('turning Email off', () => {
  async function filled() {
    const s = setup();
    s.fake.inbox = sample();
    s.fake.sent = [{ id: 's1', labels: ['SENT'], from: 'me@example.com', subject: 'Hi', snippet: '', to: 'ada@example.com' }];
    await enableEmail(s);
    await connect(s);
    s.db.insert(emailCorrections).values({ kind: 'sender', hash: 'a'.repeat(64), verdict: 'priority', createdAt: new Date() }).run();
    expect(s.db.select().from(emailMessages).all().length).toBeGreaterThan(0);
    expect(s.db.select().from(emailContacts).all().length).toBeGreaterThan(0);
    return s;
  }
  const empty = async (s: S) => {
    expect(s.db.select().from(emailMessages).all()).toEqual([]);
    expect(s.db.select().from(emailContacts).all()).toEqual([]);
    expect(s.db.select().from(emailCorrections).all()).toEqual([]);
    expect(s.db.select().from(settings).all().filter((r) => r.key.startsWith('email.') && r.key !== 'email.claude-sort')).toEqual([]);
    expect(await s.t.secrets.get('google.email-hash-key')).toBeNull();
  };

  it('the Email toggle deletes all cached email data, contact hashes and the hash key', async () => {
    const s = await filled();
    const r = await s.json('/api/email/settings', { method: 'PUT', headers: PAGE_WRITE, body: JSON.stringify({ enabled: false }) });
    expect(r.status.state).toBe('off');
    await empty(s);
    // The calendar is untouched.
    expect((await s.json('/api/connectors'))[0].state).toBe('connected');
  });

  it('disconnecting Google deletes it all too', async () => {
    const s = await filled();
    await s.req('/api/connectors/google/disconnect', { method: 'POST', headers: PAGE_WRITE, body: '{}' });
    await empty(s);
  });
});

describe('email routes', () => {
  it('need the page token, refuse other origins and are never cached', async () => {
    const s = setup();
    expect((await s.req('/api/email')).status).toBe(403);
    const r = await s.req('/api/email', { headers: PAGE_GET });
    expect(r.status).toBe(200);
    expect(r.headers.get('Cache-Control')).toBe('no-store');
    expect((await s.req('/api/email/settings', { method: 'PUT', headers: { ...PAGE_WRITE, Origin: 'https://evil.example.com' }, body: '{"enabled":true}' })).status).toBe(403);
    expect((await s.req('/api/email/settings', { method: 'PUT', headers: PAGE_WRITE, body: '{"enabled":"yes"}' })).status).toBe(400);
    expect((await s.req('/api/email/sync', { method: 'POST', headers: PAGE_WRITE, body: '{}' })).status).toBe(409);
  });
});

describe('email rules: parsing', () => {
  it('reads From headers', () => {
    expect(parseFrom('"Ada Example" <Ada@Example.com>')).toEqual({ name: 'Ada Example', address: 'ada@example.com', domain: 'example.com' });
    expect(parseFrom('bob@example.org')).toEqual({ name: null, address: 'bob@example.org', domain: 'example.org' });
    expect(parseFrom('Team via Board <noreply@jobs.example.net>')?.domain).toBe('jobs.example.net');
    expect(parseFrom('no address here')).toBeNull();
  });

  it('finds every To/Cc address, and the school flag only at the saved domain', () => {
    expect(addressesIn('"Doe, Jane" <jane@example.com>, bob@example.org')).toEqual(['jane@example.com', 'bob@example.org']);
    const d = 'school.example';
    expect(isSchoolAddress('me@example.com', 'Class <list@cs.school.example>', d)).toBe(true);
    expect(isSchoolAddress('x@school.example', null, d)).toBe(true);
    expect(isSchoolAddress('x@notschool.example', 'y@school.example.example.com', d)).toBe(false);
    expect(isSchoolAddress('x@school.example', null, null)).toBe(false);
  });

  it('flags nothing as school mail until a domain or label is saved, and re-reads the inbox when one is', async () => {
    const s = setup();
    s.fake.inbox = sample();
    await enableEmail(s);
    await connect(s);
    let { status, messages } = await s.json('/api/email');
    expect(status).toMatchObject({ schoolDomain: null, schoolLabel: null });
    expect(messages.filter((m: { school: boolean }) => m.school)).toEqual([]);
    expect((await setSchool(s, { schoolDomain: 'not a domain' })).status).toBe(400);
    expect((await setSchool(s, { schoolLabel: 'x'.repeat(41) })).status).toBe(400);
    await setSchool(s, { schoolDomain: 'school.example' });
    ({ messages } = await s.json('/api/email'));
    expect(messages.filter((m: { school: boolean }) => m.school).map((m: { id: string }) => m.id)).toEqual(['m3']);
    await setSchool(s, { schoolDomain: '', schoolLabel: 'School' });
    ({ status, messages } = await s.json('/api/email'));
    expect(status.schoolDomain).toBeNull();
    expect(messages.filter((m: { school: boolean }) => m.school).map((m: { id: string }) => m.id)).toEqual(['m4']);
  });

  it('cuts snippets to 200 characters without splitting an emoji', () => {
    expect([...cutSnippet('🙂'.repeat(250))].length).toBe(200);
    expect(cutSnippet('  a\n\nb  ')).toBe('a b');
  });
});

const hasSqlite = (() => {
  try {
    execFileSync('sqlite3', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('check:secrets and sender names', () => {
  it.skipIf(!hasSqlite)('flags the school domain saved on Settings everywhere', () => {
    const s = setup();
    setSetting(s.db, 'email.school-domain', 'school.example');
    const dir = path.dirname(s.db.$client.name);
    expect(localPersonal(dir).everywhere).toContain('school.example');
  });

  it('skips sender names already in the repo at HEAD', () => {
    // Made at run time, so it can't be in the repo even after this file is committed.
    const fresh = `Zz ${crypto.randomBytes(6).toString('hex')} Qq`;
    expect(notAtHead(['Hono', fresh])).toEqual([fresh]);
    expect(notAtHead([])).toEqual([]);
  });
});
