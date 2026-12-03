// Portfolio rules as pure functions with type-only imports, so the page uses
// them too. No prices from anywhere but SnapTrade, and no advice: these only
// add up, sort and label what SnapTrade sent.

export type AssetType = 'stock' | 'etf' | 'fund' | 'cash' | 'other';
export const ASSET_TYPES: AssetType[] = ['stock', 'etf', 'fund', 'cash', 'other'];
export const ASSET_LABELS: Record<AssetType, string> = { stock: 'Stocks', etf: 'ETFs', fund: 'Funds', cash: 'Cash', other: 'Other' };

/** SnapTrade's instrument kind → the hub's five types. */
export function assetTypeOf(kind: string | null | undefined): AssetType {
  switch (kind) {
    case 'stock':
    case 'adr':
    case 'preferred_stock':
      return 'stock';
    case 'etf':
      return 'etf';
    case 'mutualfund':
    case 'cef':
      return 'fund';
    case 'cash':
      return 'cash';
    default:
      return 'other';
  }
}

/** units × price × contract size (100 for options unless SnapTrade says otherwise). */
export function marketValueOf(kind: string | null | undefined, units: number | null, price: number | null, multiplier: number | null): number | null {
  if (units === null || price === null) return null;
  return units * price * (multiplier ?? (kind === 'option' ? 100 : 1));
}

/** Account types institutions use as names: not personal, so check:secrets doesn't flag them. */
export const GENERIC_ACCOUNT_NAMES = [
  'individual',
  'joint',
  'brokerage',
  'cash',
  'margin',
  'investment account',
  'roth ira',
  'traditional ira',
  'rollover ira',
  'ira',
  'sep ira',
  'simple ira',
  '401(k)',
  '401k',
  '403(b)',
  'hsa',
  'health savings account',
  'custodial',
  'trust',
  '529',
];

/** The default name for an account: its type, never its number. */
export function defaultAccountName(rawType: string | null | undefined): string {
  const t = (rawType ?? '').trim();
  // A type with 4+ digits in it might carry an account number: don't use it.
  if (!t || /\d{4,}/.test(t) || t.length > 60) return 'Investment account';
  return t;
}

// ---- When to sync: hourly on weekdays during US market hours, plus once after the close ----

const ET = 'America/New_York';
const etFormat = new Intl.DateTimeFormat('en-US', { timeZone: ET, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function easternParts(d: Date): { date: string; weekday: number; minutes: number } {
  const p = Object.fromEntries(etFormat.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: WEEKDAYS.indexOf(p.weekday), minutes: Number(p.hour) * 60 + Number(p.minute) };
}

export const MARKET_OPEN = 9 * 60 + 30;
export const MARKET_CLOSE = 16 * 60;
/** The after-close sync runs from 4:05 PM Eastern (until 5:00 PM, in case the hub was asleep). */
export const AFTER_CLOSE = 16 * 60 + 5;
const AFTER_CLOSE_END = 17 * 60;
const HOURLY_MS = 59 * 60_000;

/**
 * Whether a scheduled tick (every 5 minutes) should sync now. Weekdays only
 * (market holidays aren't known, so those days sync as usual): hourly from
 * 9:30 AM to 4:00 PM Eastern, then once from 4:05 PM. Start and Sync now
 * aren't gated by this.
 */
export function portfolioSyncDue(now: Date, lastAttempt: Date | null): boolean {
  const n = easternParts(now);
  if (n.weekday === 0 || n.weekday === 6) return false;
  const l = lastAttempt ? easternParts(lastAttempt) : null;
  const lastToday = l && l.date === n.date ? l.minutes : null;
  if (n.minutes >= MARKET_OPEN && n.minutes < MARKET_CLOSE) {
    return lastToday === null || lastToday < MARKET_OPEN || now.getTime() - lastAttempt!.getTime() >= HOURLY_MS;
  }
  if (n.minutes >= AFTER_CLOSE && n.minutes < AFTER_CLOSE_END) return lastToday === null || lastToday < AFTER_CLOSE;
  return false;
}

// ---- Snapshots and change ----

/** The Mac's calendar date (YYYY-MM-DD) for a time. */
export function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export type SnapshotLike = { date: string; accountId: string; totalValue: number; takenAt: string | Date };

/**
 * Total value per date across accounts. A day missing for an account carries
 * that account's last earlier value forward, so a gap doesn't look like a drop.
 */
export function historySeries(snaps: SnapshotLike[], accountIds?: string[]): { date: string; value: number }[] {
  const want = accountIds ? new Set(accountIds) : null;
  const rows = snaps.filter((s) => !want || want.has(s.accountId));
  const dates = [...new Set(rows.map((s) => s.date))].sort();
  const byAccount = new Map<string, Map<string, number>>();
  for (const s of rows) {
    if (!byAccount.has(s.accountId)) byAccount.set(s.accountId, new Map());
    byAccount.get(s.accountId)!.set(s.date, s.totalValue);
  }
  const last = new Map<string, number>();
  return dates.map((date) => {
    let value = 0;
    for (const [id, m] of byAccount) {
      const v = m.get(date);
      if (v !== undefined) last.set(id, v);
      value += last.get(id) ?? 0;
    }
    return { date, value };
  });
}

export type Change = {
  /** Always the snapshot fallback: SnapTrade gives no previous close or day change. */
  kind: 'since';
  /** When the baseline was taken (ISO); the page says "since <time>", never "today". */
  since: string;
  pct: number | null;
  amount: number;
};

/**
 * Change against the last snapshot from before today, per account, summed over
 * the accounts that have one. Null when none has (the first day).
 */
export function changeSince(current: { id: string; totalValue: number | null }[], snaps: SnapshotLike[], today: string): Change | null {
  let now = 0;
  let base = 0;
  let since: number | null = null;
  for (const a of current) {
    if (a.totalValue === null) continue;
    const prev = snaps.filter((s) => s.accountId === a.id && s.date < today).sort((x, y) => (x.date < y.date ? 1 : -1))[0];
    if (!prev) continue;
    now += a.totalValue;
    base += prev.totalValue;
    const t = new Date(prev.takenAt).getTime();
    since = since === null ? t : Math.min(since, t);
  }
  if (since === null) return null;
  return { kind: 'since', since: new Date(since).toISOString(), amount: now - base, pct: base > 0 ? ((now - base) / base) * 100 : null };
}
