// What the page gets for the Portfolio card and page: built here, on the
// server, so privacy mode is real. While dollar amounts are hidden, every
// dollar figure (and quantity, since quantity × a public price is a dollar
// amount) is left out of the answer, not just covered up on the page: a
// screenshot, screen share or the page's own memory can't leak it.
// Percentages stay. The value chart becomes an index (latest = 100), so its
// shape and percent changes survive without any dollar figure.
//
// Gains exclude deposits: the change, the period stats and the time-weighted
// return take out money moved in or out (SnapTrade's account transactions).
// No % is given when the starting value is under $50 (MIN_BASE).
//
// Pure (type-only imports), so tests build views without a database. It only
// adds up, sorts and labels what SnapTrade sent: no other prices, no advice.
import type { PortfolioAccount, PortfolioFlow, PortfolioPosition, PortfolioPrice, PortfolioSnapshot } from './db/schema.ts';
import { ASSET_LABELS, ASSET_TYPES, MIN_BASE, RANGES, changeSince, fromFirstPositive, historySeries, localDate, netFlowsByDate, periodStats, rangeStart, twrIndex, type AssetType, type Range } from './portfolio-rules.ts';

export type HoldingView = {
  key: string;
  symbol: string;
  description: string | null;
  type: AssetType;
  /** Null while hidden (with a public price it gives the dollar value away) or not reported. */
  quantity: number | null;
  price: number | null;
  value: number | null;
  /** % of the holdings shown (always sent). */
  weight: number | null;
  avgCost: number | null;
  gain: number | null;
  /** Gain/loss in %, when the average cost is known (always sent). */
  gainPct: number | null;
};

export type Slice = { key: string; label: string; pct: number };

export type PortfolioView = {
  hidden: boolean;
  currency: string;
  /** For the account filter (shown when there's more than one). */
  accounts: { id: string; name: string }[];
  /** The account shown, or null for all. */
  account: string | null;
  total: number | null;
  /** The oldest SnapTrade "data as of" among the accounts shown (ISO). */
  asOf: string | null;
  /**
   * Change against the last snapshot from before today, excluding deposits; the
   * page says "since <time>". pct is null when that snapshot was under $50.
   */
  change: { since: string; pct: number | null; amount: number | null; netDeposits: number | null; adjusted: boolean } | null;
  /**
   * From the first day worth more than $0. v: dollars when shown, an index
   * (latest = 100) while hidden. est: SnapTrade's backfilled estimate. ok: the
   * day's value is at least $50, so a % from it means something. r: the
   * time-weighted return index (first day = 100), deposits taken out.
   */
  series: { date: string; v: number; est: boolean; ok: boolean; r: number }[];
  seriesKind: 'dollars' | 'index';
  /** Net deposits (+) or withdrawals (−) per day on the chart; amount null while hidden. est: includes an estimated share transfer. */
  flows: { date: string; dir: 'in' | 'out'; amount: number | null; est: boolean }[];
  /** Whether SnapTrade's transactions have been read yet (until then nothing is taken out). */
  flowsRead: boolean;
  /** Per range: value change, net deposits, dividends and gain (dollars, null while hidden) and the time-weighted return. */
  stats: Partial<Record<Range, { from: string; valueChange: number | null; netDeposits: number | null; dividends: number | null; gain: number | null; twr: number | null; estimated: boolean }>>;
  /** Top 3 holdings by price move since the last price from before today, largest first. */
  movers: { symbol: string; description: string | null; pct: number; since: string }[];
  holdings: HoldingView[];
  totals: { value: number | null; gain: number | null; gainPct: number | null };
  byHolding: Slice[];
  byType: Slice[];
};

export type ViewInput = {
  accounts: PortfolioAccount[];
  positions: PortfolioPosition[];
  snapshots: PortfolioSnapshot[];
  prices: PortfolioPrice[];
  flows?: PortfolioFlow[];
  flowsRead?: boolean;
  now: Date;
  reveal: boolean;
  account?: string | null;
};

const TOP_HOLDINGS = 8;
const CASH_KEY = 'cash:';
const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

/** The holdings table rows (dollars included), merged by symbol across the accounts shown. */
export function holdingRows(accounts: PortfolioAccount[], positions: PortfolioPosition[]): Omit<HoldingView, 'weight' | 'gainPct'>[] {
  const ids = new Set(accounts.map((a) => a.id));
  const merged = new Map<string, { symbol: string; description: string | null; type: AssetType; quantity: number | null; price: number | null; value: number | null; cost: number | null; costQty: number }>();
  for (const p of positions) {
    if (!ids.has(p.accountId)) continue;
    const symbol = p.symbol ?? p.description ?? 'Unknown';
    // A money market fund the broker treats as cash (Fidelity's core position) counts as cash.
    const type: AssetType = p.cashEquivalent ? 'cash' : p.assetType;
    const key = `${type}:${symbol}`;
    const m = merged.get(key) ?? { symbol, description: p.description, type, quantity: 0, price: p.price, value: 0, cost: 0, costQty: 0 };
    m.quantity = m.quantity === null || p.quantity === null ? null : m.quantity + p.quantity;
    m.value = m.value === null || p.marketValue === null ? null : m.value + p.marketValue;
    m.price = m.price ?? p.price;
    // Cost only counts when every lot has one; otherwise the gain is unknown.
    if (m.cost !== null && p.avgCost !== null && p.quantity !== null && p.price !== null && p.marketValue !== null) {
      const multiplier = p.price * p.quantity !== 0 ? p.marketValue / (p.price * p.quantity) : 1;
      m.cost += p.avgCost * p.quantity * multiplier;
      m.costQty += p.quantity;
    } else m.cost = null;
    merged.set(key, m);
  }
  const rows = [...merged.entries()].map(([key, m]) => {
    const gain = m.cost !== null && m.value !== null ? m.value - m.cost : null;
    return { key, symbol: m.symbol, description: m.description, type: m.type, quantity: m.quantity, price: m.price, value: m.value, avgCost: m.cost !== null && m.costQty ? m.cost / m.costQty : null, gain };
  });
  // Cash the positions don't already cover (Fidelity's core money market is usually a position).
  const cashEquivalents = positions.filter((p) => ids.has(p.accountId) && p.cashEquivalent).reduce((s, p) => s + (p.marketValue ?? 0), 0);
  const cash = accounts.reduce((s, a) => s + (a.cash ?? 0), 0) - cashEquivalents;
  if (cash > 0.005) rows.push({ key: CASH_KEY, symbol: 'Cash', description: 'Cash balance', type: 'cash', quantity: null, price: null, value: cash, avgCost: null, gain: null });
  return rows;
}

/** Percent of each slice, largest first; the rest beyond `top` folds into "Other". */
export function slices(items: { key: string; label: string; value: number }[], top?: number): Slice[] {
  const total = items.reduce((s, i) => s + Math.max(0, i.value), 0);
  if (total <= 0) return [];
  const sorted = items.filter((i) => i.value > 0).sort((a, b) => b.value - a.value);
  const kept = top ? sorted.slice(0, top) : sorted;
  const rest = top ? sorted.slice(top).reduce((s, i) => s + i.value, 0) : 0;
  const out = kept.map((i) => ({ key: i.key, label: i.label, pct: round((i.value / total) * 100, 2) }));
  if (rest > 0) out.push({ key: 'other', label: 'Other', pct: round((rest / total) * 100, 2) });
  return out;
}

export function buildView(input: ViewInput): PortfolioView {
  const { now, reveal } = input;
  const account = input.account && input.accounts.some((a) => a.id === input.account) ? input.account : null;
  const shown = account ? input.accounts.filter((a) => a.id === account) : input.accounts;
  const ids = shown.map((a) => a.id);
  const today = localDate(now);
  const hide = <T,>(v: T | null): T | null => (reveal ? v : null);

  const totals = shown.map((a) => a.totalValue);
  const total = totals.length && totals.every((t) => t !== null) ? totals.reduce((s: number, t) => s + (t ?? 0), 0) : null;
  const asOfs = shown.map((a) => a.asOf?.getTime()).filter((t): t is number => typeof t === 'number');
  const flows = input.flows ?? [];
  const change = changeSince(
    shown.map((a) => ({ id: a.id, totalValue: a.totalValue })),
    input.snapshots,
    today,
    flows,
  );

  const series = fromFirstPositive(historySeries(input.snapshots, ids));
  const daily = netFlowsByDate(flows, ids);
  const index = twrIndex(series, daily);
  const latest = series.at(-1)?.value;
  const seriesOut = series.map((p, i) => ({
    date: p.date,
    v: reveal ? round(p.value, 2) : latest ? round((p.value / latest) * 100, 4) : 100,
    est: p.estimated,
    ok: p.value >= MIN_BASE,
    r: round(index[i] * 100, 4),
  }));
  const first = series[0]?.date;
  const flowsOut = [...daily.entries()]
    .filter(([date, amount]) => first !== undefined && date >= first && Math.abs(amount) >= 0.005)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, amount]) => ({
      date,
      dir: amount > 0 ? ('in' as const) : ('out' as const),
      amount: hide(round(amount, 2)),
      est: flows.some((f) => f.date === date && f.estimated && ids.includes(f.accountId) && f.kind !== 'dividend'),
    }));
  const stats: PortfolioView['stats'] = {};
  for (const r of RANGES) {
    const st = periodStats(series, index, flows, ids, rangeStart(r, now));
    if (st) stats[r] = { from: st.from, valueChange: hide(round(st.valueChange, 2)), netDeposits: hide(round(st.netDeposits, 2)), dividends: hide(round(st.dividends, 2)), gain: hide(round(st.gain, 2)), twr: st.twr === null ? null : round(st.twr, 2), estimated: st.estimated };
  }

  const rows = holdingRows(shown, input.positions);
  const rowsTotal = rows.reduce((s, r) => s + (r.value ?? 0), 0);
  const known = rows.filter((r) => r.gain !== null && r.value !== null);
  const gain = known.reduce((s, r) => s + (r.gain ?? 0), 0);
  const cost = known.reduce((s, r) => s + ((r.value ?? 0) - (r.gain ?? 0)), 0);
  const holdings: HoldingView[] = rows
    .sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity))
    .map((r) => {
      const c = r.gain !== null && r.value !== null ? r.value - r.gain : null;
      return {
        key: r.key,
        symbol: r.symbol,
        description: r.description,
        type: r.type,
        quantity: hide(r.quantity),
        price: hide(r.price),
        value: hide(r.value === null ? null : round(r.value, 2)),
        weight: r.value !== null && rowsTotal > 0 ? round((r.value / rowsTotal) * 100, 2) : null,
        avgCost: hide(r.avgCost === null ? null : round(r.avgCost, 4)),
        gain: hide(r.gain === null ? null : round(r.gain, 2)),
        gainPct: r.gain !== null && c ? round((r.gain / c) * 100, 2) : null,
      };
    });

  return {
    hidden: !reveal,
    currency: shown[0]?.currency ?? 'USD',
    accounts: input.accounts.map((a) => ({ id: a.id, name: a.customName ?? a.name })),
    account,
    total: hide(total === null ? null : round(total, 2)),
    asOf: asOfs.length ? new Date(Math.min(...asOfs)).toISOString() : null,
    change: change && {
      since: change.since,
      pct: change.pct === null ? null : round(change.pct, 2),
      amount: hide(round(change.amount, 2)),
      netDeposits: hide(round(change.netDeposits, 2)),
      adjusted: Math.abs(change.netDeposits) >= 0.005,
    },
    series: seriesOut,
    seriesKind: reveal ? 'dollars' : 'index',
    flows: flowsOut,
    flowsRead: input.flowsRead ?? false,
    stats,
    movers: movers(rows, input.prices, today),
    holdings,
    totals: { value: hide(round(rowsTotal, 2)), gain: hide(known.length ? round(gain, 2) : null), gainPct: known.length && cost ? round((gain / cost) * 100, 2) : null },
    byHolding: slices(
      rows.map((r) => ({ key: r.key, label: r.symbol, value: r.value ?? 0 })),
      TOP_HOLDINGS,
    ),
    byType: slices(ASSET_TYPES.map((t) => ({ key: t, label: ASSET_LABELS[t], value: rows.filter((r) => r.type === t).reduce((s, r) => s + (r.value ?? 0), 0) }))),
  };
}

/** Price change of each holding since its last price from before today; the 3 largest moves (up or down). */
export function movers(rows: { symbol: string; description: string | null; type: AssetType; price: number | null; key: string }[], prices: PortfolioPrice[], today: string): PortfolioView['movers'] {
  const out: PortfolioView['movers'] = [];
  for (const r of rows) {
    if (r.type === 'cash' || r.key === CASH_KEY || r.price === null) continue;
    const prev = prices.filter((p) => p.symbol === r.symbol && p.date < today).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
    if (!prev || prev.price <= 0) continue;
    out.push({ symbol: r.symbol, description: r.description, pct: round(((r.price - prev.price) / prev.price) * 100, 2), since: new Date(prev.takenAt).toISOString() });
  }
  return out.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct)).slice(0, 3);
}
