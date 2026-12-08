// What the Email card and the project Email section derive from messages.
// Pure, so it's tested in test/email-ui.test.ts.
import type { EmailClaudeStats, EmailDto } from '../api.ts';

const newest = (a: EmailDto, b: EmailDto) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt);

/** Unread first, then newest. */
export const unreadFirst = (messages: EmailDto[]) => [...messages].sort((a, b) => Number(b.unread) - Number(a.unread) || newest(a, b));

/** Priority (unread first, then newest), Other and Low (newest first). */
export function emailGroups(messages: EmailDto[]) {
  return {
    priority: unreadFirst(messages.filter((m) => m.bucket === 'priority')),
    other: messages.filter((m) => m.bucket === 'other').sort(newest),
    low: messages.filter((m) => m.bucket === 'low').sort(newest),
  };
}

/** Unread priority mail, for the welcome banner. */
export const unreadPriority = (messages: EmailDto[]) => messages.filter((m) => m.bucket === 'priority' && m.unread).length;

/** "Career HQ: Acme" → "Acme" (the company a linked message is about). */
export const companyOf = (m: EmailDto) => (m.reason?.startsWith('Career HQ: ') ? m.reason.slice('Career HQ: '.length) : null);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A project's Email summary: "1 unread from Acme", "3 unread from 2 companies", "2 messages, none unread". */
export function projectEmailSummary(messages: EmailDto[]): string {
  if (messages.length === 0) return 'No email yet';
  const unread = messages.filter((m) => m.unread);
  if (unread.length === 0) return `${plural(messages.length, 'message')}, none unread`;
  const companies = [...new Set(unread.map(companyOf).filter((c): c is string => !!c))];
  if (companies.length === 1) return `${unread.length} unread from ${companies[0]}`;
  if (companies.length > 1) return `${unread.length} unread from ${companies.length} companies`;
  return `${unread.length} unread`;
}

/** The sender as shown: the name, else the address. */
export const senderOf = (m: EmailDto) => m.from.name || m.from.address;

/**
 * The Settings line for Claude sorting, counts only: "Claude sorted 120 · 0 waiting · last run 11:40",
 * or "… · last run failed at 11:40 (timed out), trying again at 11:50".
 */
export function claudeSortLine(c: EmailClaudeStats, clock: (iso: string) => string): string {
  const parts = [`Claude sorted ${c.sorted}`];
  if (c.waiting !== null) parts.push(`${c.waiting} waiting`);
  const r = c.lastRun;
  // No run recorded yet: say so only while something is waiting for one.
  if (!r) {
    if (c.waiting !== 0) parts.push('not run yet');
  }
  else if (r.ok) parts.push(`last run ${clock(r.at)}`);
  else parts.push(`last run failed at ${clock(r.at)}${r.error ? ` (${r.error})` : ''}${r.retryAt ? `, trying again at ${clock(r.retryAt)}` : ''}`);
  return parts.join(' · ');
}
