// Email on the Today page (phase 3): the pure display rules the card and the
// project section use, the banner count, and the sample email. Made-up data only.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { EmailDto } from '../web/src/api.ts';
import { companyOf, emailGroups, projectEmailSummary, senderOf, unreadFirst, unreadPriority, claudeSortLine } from '../web/src/email/model.ts';
import { todaySummary } from '../web/src/today/model.ts';

const NOW = Date.parse('2026-12-02T12:00:00Z');
let n = 0;
const msg = (o: Partial<EmailDto> & { minsAgo?: number }): EmailDto => ({
  id: `m${++n}`,
  from: { name: 'Ada Example', address: 'ada@example.com' },
  subject: 'Hello',
  snippet: '',
  receivedAt: new Date(NOW - (o.minsAgo ?? 0) * 60_000).toISOString(),
  unread: false,
  category: null,
  school: false,
  link: 'https://mail.google.com/mail/u/0/#all/x',
  bucket: 'other',
  reason: null,
  source: null,
  project: null,
  ...o,
});

describe('email groups', () => {
  it('priority is unread first, then newest; Other and Low newest first', () => {
    const a = msg({ bucket: 'priority', minsAgo: 5 });
    const b = msg({ bucket: 'priority', minsAgo: 60, unread: true });
    const c = msg({ bucket: 'priority', minsAgo: 1 });
    const d = msg({ bucket: 'other', minsAgo: 30 });
    const e = msg({ bucket: 'other', minsAgo: 2 });
    const f = msg({ bucket: 'low', minsAgo: 9 });
    const g = emailGroups([a, b, c, d, e, f]);
    expect(g.priority.map((m) => m.id)).toEqual([b.id, c.id, a.id]);
    expect(g.other.map((m) => m.id)).toEqual([e.id, d.id]);
    expect(g.low.map((m) => m.id)).toEqual([f.id]);
    expect(unreadFirst([a, b]).map((m) => m.id)).toEqual([b.id, a.id]);
  });

  it('counts unread priority mail for the banner, which mentions it only when there is some', () => {
    const list = [msg({ bucket: 'priority', unread: true }), msg({ bucket: 'priority', unread: true }), msg({ bucket: 'priority' }), msg({ bucket: 'other', unread: true })];
    expect(unreadPriority(list)).toBe(2);
    expect(todaySummary({ eventsToday: 3, openTasks: 2, running: 1, priorityEmails: 2 })).toBe('3 events today · 2 priority emails · 2 tasks · 1 session running');
    expect(todaySummary({ eventsToday: 3, openTasks: 2, running: 1, priorityEmails: 1 })).toContain('1 priority email ·');
    expect(todaySummary({ eventsToday: 3, openTasks: 2, running: 1, priorityEmails: 0 })).not.toContain('email');
    expect(todaySummary({ eventsToday: 3, openTasks: 2, running: 1, priorityEmails: null })).not.toContain('email');
  });

  it('the sender is the name, else the address', () => {
    expect(senderOf(msg({}))).toBe('Ada Example');
    expect(senderOf(msg({ from: { name: null, address: 'bob@example.org' } }))).toBe('bob@example.org');
  });
});

describe('project Email summary', () => {
  it('names the company when the unread mail is from one', () => {
    expect(projectEmailSummary([])).toBe('No email yet');
    const acme = msg({ reason: 'Career HQ: Acme', unread: true, project: 'career-hq' });
    expect(companyOf(acme)).toBe('Acme');
    expect(projectEmailSummary([acme, msg({ reason: 'Career HQ: Acme' })])).toBe('1 unread from Acme');
    expect(projectEmailSummary([acme, msg({ reason: 'Career HQ: Example Energy', unread: true })])).toBe('2 unread from 2 companies');
    expect(projectEmailSummary([msg({ reason: 'Career HQ: Acme' }), msg({})])).toBe('2 messages, none unread');
    expect(projectEmailSummary([msg({ reason: 'You marked this sender as priority', unread: true })])).toBe('1 unread');
  });
});

describe('sample email', () => {
  it('uses only example domains and no real-looking providers', () => {
    const seed = fs.readFileSync(new URL('../scripts/sample-seed.ts', import.meta.url), 'utf8');
    const addresses = [...seed.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)].map((m) => m[0]);
    expect(addresses.length).toBeGreaterThan(10);
    for (const a of addresses) expect(a).toMatch(/@([a-z0-9-]+\.)*example$|@example\.(com|org|net)$/);
  });
});

describe('claudeSortLine', () => {
  const clock = (iso: string) => iso.slice(11, 16);
  it('says what Claude has sorted, what waits and when it last ran', () => {
    expect(claudeSortLine({ sorted: 120, waiting: 0, lastRun: { at: '2026-01-05T11:40:00Z', ok: true, sorted: 25, error: null, retryAt: null } }, clock)).toBe('Claude sorted 120 · 0 waiting · last run 11:40');
    expect(claudeSortLine({ sorted: 0, waiting: 7, lastRun: null }, clock)).toBe('Claude sorted 0 · 7 waiting · not run yet');
    expect(claudeSortLine({ sorted: 3, waiting: null, lastRun: null }, clock)).toBe('Claude sorted 3 · not run yet');
    expect(claudeSortLine({ sorted: 92, waiting: 0, lastRun: null }, clock)).toBe('Claude sorted 92 · 0 waiting');
  });
  it('names a failed run and when it tries again', () => {
    expect(claudeSortLine({ sorted: 5, waiting: 2, lastRun: { at: '2026-01-05T11:40:00Z', ok: false, sorted: 0, error: 'timed out', retryAt: '2026-01-05T11:50:00Z' } }, clock)).toBe(
      'Claude sorted 5 · 2 waiting · last run failed at 11:40 (timed out), trying again at 11:50',
    );
  });
});
