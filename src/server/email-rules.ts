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
