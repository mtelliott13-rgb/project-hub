// Email: pure rules with no I/O, so tests (and the page, via type-only
// imports) can use them. Header parsing, the school flag, Gmail categories.
//
// The school domain and the school label's name are Settings fields stored
// only in the local database, empty by default: the repo is public, so it
// never names a real school.
export const SNIPPET_MAX = 200;
export const CACHE_DAYS = 14;
export const SENT_DAYS = 365;

const ADDRESS = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

/** Every address in a To/Cc header value, lowercased and deduplicated. */
export function addressesIn(header: string | undefined | null): string[] {
  if (!header) return [];
  return [...new Set([...header.matchAll(ADDRESS)].map((m) => m[0].toLowerCase()))];
}

/** "Name" <addr>, Name <addr> or a bare addr. Null if there's no address. */
export function parseFrom(header: string | undefined | null): { name: string | null; address: string; domain: string } | null {
  if (!header) return null;
  const angle = /<([^<>]+)>\s*$/.exec(header);
  const address = (angle ? angle[1] : (header.match(ADDRESS)?.[0] ?? '')).trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) return null;
  let name: string | null = angle ? header.slice(0, angle.index).trim() : null;
  if (name) name = name.replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1').trim() || null;
  if (name && name.toLowerCase() === address) name = null;
  return { name: name ? name.slice(0, 200) : null, address, domain: address.split('@')[1] };
}

export const domainOf = (address: string) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();
export const inDomain = (domain: string, parent: string) => domain === parent || domain.endsWith(`.${parent}`);

/** Whether any To/Cc address is at the school domain (or a subdomain). Only this flag is kept. */
export const isSchoolAddress = (to: string | undefined | null, cc: string | undefined | null, schoolDomain: string | null) =>
  !!schoolDomain && [...addressesIn(to), ...addressesIn(cc)].some((a) => inDomain(domainOf(a), schoolDomain));

/** A school domain as typed on Settings, lowercased, or a reason it's refused. */
export function checkSchoolDomain(v: string): { ok: true; value: string } | { ok: false; reason: string } {
  const d = v.trim().toLowerCase().replace(/^@/, '');
  if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d)) return { ok: false, reason: 'That doesn\'t look like a domain (for example school.edu).' };
  return { ok: true, value: d };
}
/** A Gmail label name as typed on Settings, or a reason it's refused. */
export function checkSchoolLabel(v: string): { ok: true; value: string } | { ok: false; reason: string } {
  const l = v.trim();
  if (l.length < 1 || l.length > 40 || /[\u0000-\u001f\u007f]/.test(l)) return { ok: false, reason: 'A label name is 1 to 40 characters.' };
  return { ok: true, value: l };
}

export type Category = 'primary' | 'promotions' | 'social' | 'forums' | 'updates';
const CATEGORY_LABELS: Record<string, Category> = {
  CATEGORY_PERSONAL: 'primary',
  CATEGORY_PROMOTIONS: 'promotions',
  CATEGORY_SOCIAL: 'social',
  CATEGORY_FORUMS: 'forums',
  CATEGORY_UPDATES: 'updates',
};
/** Gmail's tab for the message, from its labels. */
export function categoryOf(labelIds: string[]): Category | null {
  for (const l of labelIds) if (CATEGORY_LABELS[l]) return CATEGORY_LABELS[l];
  return null;
}

/** Cuts the snippet to SNIPPET_MAX characters (code points, so emoji aren't split). */
export function cutSnippet(s: string): string {
  const chars = [...s.replace(/\s+/g, ' ').trim()];
  return chars.length <= SNIPPET_MAX ? chars.join('') : chars.slice(0, SNIPPET_MAX - 1).join('') + '…';
}

/** Opens the message in Gmail, in the right account when the address is known. */
export function gmailLink(id: string, account: string | null): string {
  const base = account ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}` : 'https://mail.google.com/mail/u/0/';
  return `${base}#all/${id}`;
}

// ---------------------------------------------------------------------------
// Sorting (phase 2). Each message gets a bucket, a short reason you can read,
// and where the decision came from. First match wins:
//   1. your corrections (this sender, then the whole domain)
//   2. Career HQ: the sender's domain matches a company you applied to
//   3. people you've written to (Sent mail)
//   4. Gmail's Promotions, Social and Forums tabs → Low, no Claude call
//   5. Claude's cached answer (if Claude sorting is on), else Other

export type Bucket = 'priority' | 'other' | 'low';
export const BUCKETS: Bucket[] = ['priority', 'other', 'low'];
export type Source = 'correction' | 'rule' | 'claude';
export const REASON_MAX = 59;
export const MIN_CLAUDE_CONFIDENCE = 0.7;

/** Free mail providers: never a company, and never a "whole domain" correction. */
export const FREE_MAIL = [
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com', 'icloud.com', 'me.com', 'mac.com',
  'aol.com', 'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'gmx.net', 'mail.com', 'zoho.com', 'yandex.com', 'fastmail.com', 'hey.com', 'qq.com', '163.com',
];
/** Applicant tracking systems and job boards: their domain says nothing about the company. */
export const JOB_PLATFORMS = [
  'greenhouse.io', 'greenhouse-mail.io', 'lever.co', 'myworkday.com', 'workday.com', 'myworkdayjobs.com', 'ashbyhq.com', 'smartrecruiters.com', 'icims.com',
  'jobvite.com', 'taleo.net', 'successfactors.com', 'bamboohr.com', 'workable.com', 'workablemail.com', 'rippling.com', 'breezy.hr', 'jazzhr.com',
  'recruitee.com', 'teamtailor.com', 'eightfold.ai', 'avature.net', 'paylocity.com', 'ultipro.com', 'linkedin.com', 'indeed.com', 'indeedemail.com',
  'joinhandshake.com', 'handshake.com', 'glassdoor.com', 'ziprecruiter.com', 'wellfound.com', 'builtin.com', 'simplyhired.com', 'hirebridge.com',
];
/** Words that say nothing about which company it is. */
export const GENERIC_WORDS = new Set(['inc', 'llc', 'co', 'corp', 'group', 'the', 'company', 'technologies', 'solutions', 'labs']);
// Second-level suffixes where the name sits one label further left (acme.co.uk).
const TWO_PART = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'co.in', 'com.br', 'com.mx', 'co.za', 'com.sg']);

export const isFreeMail = (domain: string) => FREE_MAIL.some((d) => inDomain(domain, d));
export const isJobPlatform = (domain: string) => JOB_PLATFORMS.some((d) => inDomain(domain, d));

/** The registrable name of a domain: careers.acme-robotics.com → acme-robotics. */
export function mainLabel(domain: string): string {
  const parts = domain.toLowerCase().split('.').filter(Boolean);
  if (parts.length < 2) return parts[0] ?? '';
  const tail = parts.slice(-2).join('.');
  return TWO_PART.has(tail) && parts.length >= 3 ? parts[parts.length - 3] : parts[parts.length - 2];
}

/** The registrable domain: careers.acme.co.uk → acme.co.uk, mail.acme.com → acme.com. */
export function registrableDomain(domain: string): string {
  const parts = domain.toLowerCase().split('.').filter(Boolean);
  const n = TWO_PART.has(parts.slice(-2).join('.')) && parts.length >= 3 ? 3 : 2;
  return parts.slice(-n).join('.');
}

/** A company name as matching tokens: lowercase words, generic words and words under 3 letters dropped. */
export function companyTokens(company: string): string[] {
  return company
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !GENERIC_WORDS.has(t));
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

export type AppRef = { company: string; url: string | null; project: string };

/**
 * Whether mail from `from` is about the application to `app`:
 * - never for free mail;
 * - the sender's domain name: every company token is one of its words
 *   (acme-robotics.com for "Acme Robotics Inc."), or the joined name equals it
 *   (acmerobotics.com);
 * - a job platform's domain: the same test against the sender's display name
 *   ("Acme Robotics Recruiting" via greenhouse-mail.io);
 * - the posting link's own domain (when it isn't a job platform), same name.
 */
export function matchesApplication(from: { name: string | null; domain: string }, app: AppRef): boolean {
  if (isFreeMail(from.domain)) return false;
  const tokens = companyTokens(app.company);
  if (tokens.length === 0) return false;
  const joined = tokens.join('');
  const fits = (label: string) => {
    const parts = label.split('-').filter(Boolean);
    return parts.join('') === joined || tokens.every((t) => parts.includes(t));
  };
  if (isJobPlatform(from.domain)) {
    if (!from.name) return false;
    const w = words(from.name);
    return tokens.every((t) => w.includes(t)) || w.join('').includes(joined);
  }
  if (fits(mainLabel(from.domain))) return true;
  if (app.url) {
    let host = '';
    try {
      host = new URL(app.url).hostname.toLowerCase();
    } catch {}
    if (host && !isJobPlatform(host) && !isFreeMail(host) && registrableDomain(host) === registrableDomain(from.domain)) return true;
  }
  return false;
}

/** Cuts a reason to under 60 characters, as plain text on one line. */
export function cutReason(s: string): string {
  const t = [...s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()];
  return t.length <= REASON_MAX ? t.join('') : t.slice(0, REASON_MAX - 1).join('') + '…';
}

export type SortInput = {
  category: string | null;
  senderCorrection: 'priority' | 'not' | null;
  domainCorrection: 'priority' | 'not' | null;
  /** The first application whose company matches, if any. */
  application: AppRef | null;
  /** The sender's address hash is in your Sent set. */
  writtenTo: boolean;
  /** Claude's cached answer, if it was asked. */
  claude: { bucket: Bucket; reason: string | null; confidence: number } | null;
};
export type SortResult = { bucket: Bucket; reason: string | null; source: Source | null; project: string | null };

const LOW_CATEGORIES: Record<string, string> = { promotions: 'Gmail: Promotions', social: 'Gmail: Social', forums: 'Gmail: Forums' };

/** The five rules, in order; the first that matches decides. */
export function sortEmail(m: SortInput): SortResult {
  const corr = m.senderCorrection ? { v: m.senderCorrection, what: 'sender' } : m.domainCorrection ? { v: m.domainCorrection, what: 'domain' } : null;
  if (corr) {
    return corr.v === 'priority'
      ? { bucket: 'priority', reason: `You marked this ${corr.what} as priority`, source: 'correction', project: null }
      : { bucket: 'other', reason: `You marked this ${corr.what} as not priority`, source: 'correction', project: null };
  }
  if (m.application) return { bucket: 'priority', reason: cutReason(`Career HQ: ${m.application.company}`), source: 'rule', project: m.application.project };
  if (m.writtenTo) return { bucket: 'priority', reason: "You've emailed them", source: 'rule', project: null };
  if (m.category && LOW_CATEGORIES[m.category]) return { bucket: 'low', reason: LOW_CATEGORIES[m.category], source: 'rule', project: null };
  if (m.claude) {
    if (m.claude.confidence >= MIN_CLAUDE_CONFIDENCE && m.claude.reason) return { bucket: m.claude.bucket, reason: cutReason(`Claude: ${m.claude.reason}`), source: 'claude', project: null };
    return { bucket: 'other', reason: "Claude wasn't sure", source: 'claude', project: null };
  }
  return { bucket: 'other', reason: null, source: null, project: null };
}

/** Whether rules 1–4 decide a message, so it never goes to Claude. */
export const decidedByRules = (m: Omit<SortInput, 'claude'>) => sortEmail({ ...m, claude: null }).source !== null;
