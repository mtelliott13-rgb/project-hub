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

export type SnapshotLike = { date: string; accountId: string; totalValue: number; takenAt: string | Date; source?: 'hub' | 'snaptrade' };

/** Below this starting value (in dollars) a percentage would mislead (or divide by zero or a negative), so none is shown. */
export const MIN_BASE = 50;

export type SeriesPoint = { date: string; value: number; estimated: boolean };

/**
 * Total value per date across accounts. A day missing for an account carries
 * that account's last earlier value forward, so a gap doesn't look like a drop.
 * A day is `estimated` while any account's value comes from SnapTrade's
 * backfilled estimate rather than the hub's own snapshot.
 */
export function historySeries(snaps: SnapshotLike[], accountIds?: string[]): SeriesPoint[] {
  const want = accountIds ? new Set(accountIds) : null;
  const rows = snaps.filter((s) => !want || want.has(s.accountId));
  const dates = [...new Set(rows.map((s) => s.date))].sort();
  const byAccount = new Map<string, Map<string, SnapshotLike>>();
  for (const s of rows) {
    if (!byAccount.has(s.accountId)) byAccount.set(s.accountId, new Map());
    byAccount.get(s.accountId)!.set(s.date, s);
  }
  const last = new Map<string, SnapshotLike>();
  return dates.map((date) => {
    let value = 0;
    let estimated = false;
    for (const [id, m] of byAccount) {
      const v = m.get(date);
      if (v) last.set(id, v);
      const l = last.get(id);
      if (!l) continue;
      value += l.totalValue;
      if (l.source === 'snaptrade') estimated = true;
    }
    return { date, value, estimated };
  });
}

/** Drops leading days worth $0 or less (SnapTrade's estimate before the first deposit can be negative). */
export function fromFirstPositive<T extends { value: number }>(series: T[]): T[] {
  const i = series.findIndex((p) => p.value > 0);
  return i < 0 ? [] : series.slice(i);
}

// ---- Deposits and withdrawals ----

export type FlowLike = { accountId: string; date: string; kind: 'deposit' | 'withdrawal' | 'transfer' | 'dividend'; amount: number; estimated?: boolean };
/** Money moving in or out (deposits, withdrawals, transfers). Dividends are income: part of the gain, not a flow. */
export const isExternal = (f: FlowLike) => f.kind !== 'dividend';

/** Net money in (+) or out (−) per date, for the accounts shown. */
export function netFlowsByDate(flows: FlowLike[], accountIds?: string[]): Map<string, number> {
  const want = accountIds ? new Set(accountIds) : null;
  const out = new Map<string, number>();
  for (const f of flows) if (isExternal(f) && (!want || want.has(f.accountId))) out.set(f.date, (out.get(f.date) ?? 0) + f.amount);
  return out;
}

/**
 * The time-weighted return as a growth index (1 = the first day): each day's
 * change after taking out that day's deposits and withdrawals (counted at the
 * end of the day), chained. Days that start under MIN_BASE are skipped (they
 * count as no change), so a tiny or negative balance can't blow it up.
 */
export function twrIndex(series: { date: string; value: number }[], flows: Map<string, number>): number[] {
  const out: number[] = [];
  series.forEach((p, i) => {
    if (i === 0) return out.push(1);
    const prev = series[i - 1].value;
    const r = out[i - 1];
    out.push(prev >= MIN_BASE ? r * ((p.value - (flows.get(p.date) ?? 0)) / prev) : r);
  });
  return out;
}

export type PeriodStats = {
  /** The first day of the period the numbers start from (YYYY-MM-DD). */
  from: string;
  valueChange: number;
  /** Deposits minus withdrawals (transfers in minus out) after `from`. */
  netDeposits: number;
  dividends: number;
  /** Value change minus net deposits. */
  gain: number;
  /** Time-weighted return in %, or null when the starting value is under MIN_BASE. */
  twr: number | null;
  /** A flow in the period has an estimated value (a share transfer SnapTrade didn't price on its date). */
  estimated: boolean;
};

/** Stats from the first point on or after `start` (or the first point) to the last. */
export function periodStats(series: { date: string; value: number }[], index: number[], flows: FlowLike[], accountIds: string[] | undefined, start: string | null): PeriodStats | null {
  if (series.length === 0) return null;
  let i = start ? series.findIndex((p) => p.date >= start) : 0;
  if (i < 0) i = series.length - 1;
  const a = series[i];
  const b = series[series.length - 1];
  const want = accountIds ? new Set(accountIds) : null;
  const inPeriod = flows.filter((f) => (!want || want.has(f.accountId)) && f.date > a.date && f.date <= b.date);
  const netDeposits = inPeriod.filter(isExternal).reduce((n, f) => n + f.amount, 0);
  const dividends = inPeriod.filter((f) => f.kind === 'dividend').reduce((n, f) => n + f.amount, 0);
  const valueChange = b.value - a.value;
  return {
    from: a.date,
    valueChange,
    netDeposits,
    dividends,
    gain: valueChange - netDeposits,
    twr: a.value >= MIN_BASE ? (index[index.length - 1] / index[i] - 1) * 100 : null,
    estimated: inPeriod.some((f) => isExternal(f) && f.estimated === true),
  };
}

export type Change = {
  /** Always the snapshot fallback: SnapTrade gives no previous close or day change. */
  kind: 'since';
  /** When the baseline was taken (ISO); the page says "since <time>", never "today". */
  since: string;
  /** Excluding deposits and withdrawals; null when the baseline was under MIN_BASE. */
  pct: number | null;
  /** Value change minus net deposits since the baseline. */
  amount: number;
  /** Deposits minus withdrawals since the baseline (0 when none). */
  netDeposits: number;
};

/**
 * Change against the last snapshot from before today, per account, summed over
 * the accounts that have one, with deposits and withdrawals dated after each
 * baseline taken out. Null when none has a baseline (the first day).
 */
export function changeSince(current: { id: string; totalValue: number | null }[], snaps: SnapshotLike[], today: string, flows: FlowLike[] = []): Change | null {
  let now = 0;
  let base = 0;
  let netDeposits = 0;
  let since: number | null = null;
  for (const a of current) {
    if (a.totalValue === null) continue;
    const prev = snaps.filter((s) => s.accountId === a.id && s.date < today).sort((x, y) => (x.date < y.date ? 1 : -1))[0];
    if (!prev) continue;
    now += a.totalValue;
    base += prev.totalValue;
    netDeposits += flows.filter((f) => f.accountId === a.id && isExternal(f) && f.date > prev.date && f.date <= today).reduce((n, f) => n + f.amount, 0);
    const t = new Date(prev.takenAt).getTime();
    since = since === null ? t : Math.min(since, t);
  }
  if (since === null) return null;
  const gain = now - base - netDeposits;
  return { kind: 'since', since: new Date(since).toISOString(), amount: gain, netDeposits, pct: base >= MIN_BASE ? (gain / base) * 100 : null };
}

// ---- Ranges (shared with the page) ----

export type Range = '1M' | '3M' | 'YTD' | 'All';
export const RANGES: Range[] = ['1M', '3M', 'YTD', 'All'];

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The first date (YYYY-MM-DD) a range covers, or null for All. */
export function rangeStart(range: Range, now: Date = new Date()): string | null {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (range === '1M') d.setMonth(d.getMonth() - 1);
  else if (range === '3M') d.setMonth(d.getMonth() - 3);
  else if (range === 'YTD') d.setMonth(0, 1);
  else return null;
  return isoDay(d);
}
