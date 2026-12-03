// Portfolio display rules for the page (pure; tested in test/portfolio-ui.test.ts).

const time = (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** "9:41 AM" today, "yesterday 4:05 PM", "Mon 4:05 PM" this week, else "Nov 3, 4:05 PM". */
export function whenLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  if (days === 0) return time(d);
  if (days === 1) return `yesterday ${time(d)}`;
  if (days > 1 && days < 7) return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${time(d)}`;
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time(d)}`;
}

/** "Fidelity data as of 9:41 AM": SnapTrade's own time for the data, said honestly. */
export function asOfLabel(asOf: string | null, broker: string | null, now: Date = new Date()): string {
  const who = broker ? `${broker} data` : 'Data';
  return asOf ? `${who} as of ${whenLabel(asOf, now)}` : `${who}: time not reported`;
}

// ---- Money and percentages ----

/** What a hidden dollar amount shows as. The real number isn't in the page at all. */
export const HIDDEN = '$•••••';

/** "$48,210.55", or HIDDEN when the server left it out (privacy mode). */
export function money(v: number | null | undefined, opts: { currency?: string; cents?: boolean; signed?: boolean } = {}): string {
  if (v === null || v === undefined) return HIDDEN;
  const { currency = 'USD', cents = true, signed = false } = opts;
  const text = new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 }).format(Math.abs(v));
  if (!signed) return v < 0 ? `-${text}` : text;
  return v > 0 ? `+${text}` : v < 0 ? `−${text}` : text;
}

/** "+0.64%", "−1.20%", "0.00%". */
export function pct(v: number | null | undefined, places = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const text = Math.abs(v).toFixed(places);
  return Number(text) === 0 ? `${(0).toFixed(places)}%` : `${v > 0 ? '+' : '−'}${text}%`;
}

export type Direction = 'up' | 'down' | 'flat';
export const direction = (v: number | null | undefined): Direction => (!v || Math.abs(v) < 0.005 ? 'flat' : v > 0 ? 'up' : 'down');
/** The word that goes with the arrow, so direction never rests on colour alone. */
export const DIRECTION_WORD: Record<Direction, string> = { up: 'Up', down: 'Down', flat: 'Unchanged' };

/** Why no % is shown: the starting value was under $50 (or $0 or less). */
export const LOW_BASE_NOTE = 'the starting value was under $50, so a percentage would mislead';

/**
 * "Up 0.64% since yesterday 4:05 PM": the change against the last snapshot
 * from before today, deposits and withdrawals taken out. Never "today":
 * SnapTrade gives no previous close. "—" when that snapshot was under $50.
 */
export function changeLabel(change: { pct: number | null; since: string; adjusted?: boolean } | null, now: Date = new Date()): string {
  if (!change) return 'No earlier value yet';
  const when = whenLabel(change.since, now);
  const note = change.adjusted ? ', deposits excluded' : '';
  if (change.pct === null) return `— since ${when} (${LOW_BASE_NOTE})`;
  const d = direction(change.pct);
  const amount = d === 'flat' ? '' : ` ${pct(change.pct).replace(/^[+−]/, '')}`;
  return `${DIRECTION_WORD[d]}${amount} since ${when}${note}`;
}

/** The banner's summary part: "Portfolio +0.6%", percent only, never dollars. */
export function bannerPart(change: { pct: number | null } | null | undefined): string | null {
  if (!change || change.pct === null) return null;
  return `Portfolio ${pct(change.pct, 1)}`;
}

// ---- The value chart ----

export { RANGES, rangeStart, type Range } from '../../../src/server/portfolio-rules.ts';
import { rangeStart, type Range } from '../../../src/server/portfolio-rules.ts';
type Point = { date: string; v: number };

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The points in a range, and whether the history starts after the range does (for All: under a year of it). */
export function rangePoints<P extends Point>(series: P[], range: Range, now: Date = new Date()): { points: P[]; short: boolean; startsOn: string | null } {
  const start = rangeStart(range, now);
  const points = start ? series.filter((p) => p.date >= start) : series;
  const first = series[0]?.date ?? null;
  const yearAgo = isoDay(new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()));
  return { points, short: !!first && first > (start ?? yearAgo), startsOn: first };
}

/** "Nov 3" (or "Nov 3, 2025" outside this year) for a YYYY-MM-DD date. */
export function dayLabel(date: string, now: Date = new Date()): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('en-US', y === now.getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

/** About `count` round tick values covering min..max. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) return [min];
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).find((s) => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let t = Math.ceil(min / step) * step; t <= max + step * 1e-9; t += step) out.push(Math.round(t / step) * step);
  return out;
}

/** "$48k" / "$1.2M" for axis labels. */
export function shortMoney(v: number): string {
  const a = Math.abs(v);
  const s = a >= 1e6 ? `${(a / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(a >= 1e5 ? 0 : 1)}k` : a.toFixed(0);
  return `${v < 0 ? '-' : ''}$${s.replace(/\.0(?=[kM])/, '')}`;
}

/** An SVG path through values scaled into a width × height box (y grows down). */
export function linePath(values: number[], width: number, height: number, pad = 2): string {
  if (values.length === 0) return '';
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const x = (i: number) => (values.length === 1 ? width / 2 : pad + (i / (values.length - 1)) * (width - pad * 2));
  const y = (v: number) => (max === min ? height / 2 : pad + (1 - (v - min) / span) * (height - pad * 2));
  return values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
}

// ---- Holdings table ----

export type SortKey = 'symbol' | 'description' | 'type' | 'quantity' | 'price' | 'value' | 'weight' | 'gain' | 'gainPct';

/** Sorts holdings; blanks (unknown, or hidden in privacy mode) always go last. */
export function sortHoldings<T extends Record<SortKey, unknown>>(rows: T[], key: SortKey, dir: 'asc' | 'desc'): T[] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[key];
    const y = b[key];
    if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1;
    if (y === null || y === undefined) return -1;
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * sign;
    return String(x).localeCompare(String(y)) * sign;
  });
}
