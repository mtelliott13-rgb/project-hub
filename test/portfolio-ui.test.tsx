// Portfolio on the page: display rules (money, percentages, "since <time>",
// ranges, ticks, sorting), the view builder (merging, allocation, movers,
// the hidden index), and privacy mode: the real card and page components,
// rendered with an answer the server built with dollars hidden, never contain
// a dollar amount or quantity. Every account, ticker and amount is made up.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PortfolioAccount, PortfolioPosition, PortfolioPrice, PortfolioSnapshot } from '../src/server/db/schema.ts';
import type { PortfolioStatus } from '../src/server/portfolio.ts';
import { localDate } from '../src/server/portfolio-rules.ts';
import { buildView, movers, slices } from '../src/server/portfolio-view.ts';
import { HIDDEN, LOW_BASE_NOTE, bannerPart, changeLabel, money, niceTicks, pct, rangePoints, rangeStart, shortMoney, sortHoldings } from '../web/src/portfolio/model.ts';
import { PortfolioCardView } from '../web/src/portfolio/PortfolioCard.tsx';
import { PortfolioPageView } from '../web/src/portfolio/PortfolioPage.tsx';
import { todaySummary } from '../web/src/today/model.ts';

const NOW = new Date(2026, 11, 2, 15, 0);
const A1 = '00000000-0000-4000-8000-00000000a001';
const A2 = '00000000-0000-4000-8000-00000000a002';
const day = (n: number) => localDate(new Date(NOW.getTime() - n * 86_400_000));
const at = (n: number) => new Date(NOW.getTime() - n * 86_400_000 - 3 * 3_600_000);

const account = (id: string, name: string, total: number, cash: number): PortfolioAccount => ({ id, connectionId: 'c', name, customName: null, cash, totalValue: total, currency: 'USD', asOf: new Date(NOW.getTime() - 600_000), syncedAt: NOW });
let pid = 0;
const position = (accountId: string, symbol: string, assetType: PortfolioPosition['assetType'], quantity: number, price: number, avgCost: number | null, cashEquivalent = false): PortfolioPosition => ({
  id: ++pid,
  accountId,
  symbol,
  description: `${symbol} made-up holding`,
  assetType,
  quantity,
  price,
  marketValue: quantity * price,
  avgCost,
  currency: 'USD',
  cashEquivalent,
});
const snapshot = (accountId: string, n: number, totalValue: number): PortfolioSnapshot => ({ date: day(n), accountId, totalValue, currency: 'USD', takenAt: at(n), source: 'hub' });
const price = (symbol: string, n: number, p: number): PortfolioPrice => ({ date: day(n), symbol, price: p, takenAt: at(n) });

// Distinctive made-up amounts, so a leak is easy to spot in the markup.
const ACCOUNTS = [account(A1, 'Individual', 48213.77, 911.13), account(A2, 'Roth IRA', 7319.42, 0)];
const POSITIONS = [
  position(A1, 'ZWID', 'stock', 37.25, 123.45, 101.11),
  position(A1, 'QXTF', 'etf', 61.5, 287.65, null),
  position(A1, 'MMKTX', 'fund', 811.13, 1, 1, true),
  position(A2, 'ZWID', 'stock', 12, 123.45, 99.5),
  position(A2, 'VXQI', 'fund', 210.75, 21.73, 20.02),
];
const SNAPS = [snapshot(A1, 3, 46000.11), snapshot(A1, 2, 47000.22), snapshot(A1, 1, 47777.33), snapshot(A1, 0, 48213.77), snapshot(A2, 1, 7200.04), snapshot(A2, 0, 7319.42)];
const PRICES = [price('ZWID', 1, 120.02), price('QXTF', 1, 290.01), price('VXQI', 1, 21.7), price('ZWID', 0, 123.45)];
const view = (reveal: boolean, account: string | null = null) => buildView({ accounts: ACCOUNTS, positions: POSITIONS, snapshots: SNAPS, prices: PRICES, now: NOW, reveal, account });

const STATUS: PortfolioStatus = {
  state: 'ready',
  lastSyncAt: NOW.toISOString(),
  error: null,
  accountCount: 2,
  connections: [{ name: 'Example Broker', type: 'read', disabled: false, disabledAt: null, delayed: false }],
  asOf: NOW.toISOString(),
  history: 'off',
  canConnect: true,
  hideDollars: true,
  sample: false,
};

const render = (node: ReactNode) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);
/** Every way these amounts could be written in the page. */
const LEAKS = ['48,213', '48213', '7,319', '7319', '55,533', '55533', '123.45', '287.65', '21.73', '37.25', '61.5', '210.75', '811.13', '911.13', '4,598', '17,690', '$1', '$2', '$3', '$4', '$5', '$6', '$7', '$8', '$9'];

describe('privacy mode in the page', () => {
  it('the card and the page, given the hidden answer, contain no dollar amount or quantity', () => {
    const v = view(false);
    const html = [render(<PortfolioCardView status={STATUS} view={v} shown={false} toggle={() => {}} />), render(<PortfolioPageView status={STATUS} view={v} shown={false} toggle={() => {}} account={null} setAccount={() => {}} />)].join('\n');
    expect(html).toContain(HIDDEN);
    expect(html).toContain('Show dollar amounts');
    for (const leak of LEAKS) expect(html, leak).not.toContain(leak);
    // Percentages stay.
    expect(html).toContain('Up 1.01% since');
    expect(html).toContain('% of portfolio');
  });

  it('the hidden answer itself carries none of the amounts', () => {
    const text = JSON.stringify(view(false));
    for (const leak of ['48213', '7319', '55533', '123.45', '287.65', '37.25', '911.13', '46000', '47777']) expect(text, leak).not.toContain(leak);
  });

  it('shows the amounts once revealed', () => {
    const html = render(<PortfolioPageView status={STATUS} view={view(true)} shown toggle={() => {}} account={null} setAccount={() => {}} />);
    expect(html).toContain('$55,533.19');
    expect(html).toContain('$123.45');
    expect(html).toContain('Hide dollar amounts');
    expect(html).not.toContain(HIDDEN);
  });

  it('the banner says "Portfolio +x%", percent only', () => {
    const v = view(false);
    const line = todaySummary({ eventsToday: 1, openTasks: 0, running: 0, portfolio: bannerPart(v.change) });
    expect(line).toContain('· Portfolio +1.0% ·');
    expect(line).not.toMatch(/\$/);
    expect(bannerPart(null)).toBeNull();
  });

  it('offers one clear button for each problem', () => {
    const card = (s: Partial<PortfolioStatus>, v = view(false)) => render(<PortfolioCardView status={{ ...STATUS, ...s }} view={v} shown={false} toggle={() => {}} />);
    expect(card({ state: 'not-set-up' }, null as never)).toContain('Set up Portfolio');
    expect(card({ state: 'needs-fixing', connections: [{ ...STATUS.connections[0], disabled: true }] })).toContain('Reconnect Example Broker in SnapTrade');
    expect(card({ state: 'key-rejected' })).toContain('Fix the key in Settings');
    expect(card({ state: 'error', error: 'SnapTrade is busy' })).toContain('Try again');
    expect(card({})).toContain('Example Broker data as of');
  });
});

describe('the view', () => {
  it('merges a symbol across accounts, keeps cost only when every lot has one, and adds uncovered cash', () => {
    const v = view(true);
    const zwid = v.holdings.find((h) => h.symbol === 'ZWID')!;
    expect(zwid.quantity).toBeCloseTo(49.25, 6);
    expect(zwid.value).toBeCloseTo(6079.91, 2);
    expect(zwid.gain).toBeCloseTo(49.25 * 123.45 - (37.25 * 101.11 + 12 * 99.5), 2);
    expect(v.holdings.find((h) => h.symbol === 'QXTF')!.gainPct).toBeNull();
    expect(v.holdings.find((h) => h.symbol === 'MMKTX')!.type).toBe('cash');
    expect(v.holdings.find((h) => h.key === 'cash:')!.value).toBeCloseTo(100, 2);
    expect(v.holdings.reduce((s, h) => s + (h.weight ?? 0), 0)).toBeCloseTo(100, 0);
    expect(v.accounts.map((a) => a.name)).toEqual(['Individual', 'Roth IRA']);
  });

  it('filters to one account', () => {
    const v = view(true, A2);
    expect(v.total).toBe(7319.42);
    expect(v.holdings.map((h) => h.symbol).sort()).toEqual(['VXQI', 'ZWID']);
    expect(view(true, 'unknown').account).toBeNull();
  });

  it('turns the history into an index while hidden, so its shape survives without dollars', () => {
    const shown = view(true).series;
    const hidden = view(false).series;
    expect(hidden.at(-1)!.v).toBe(100);
    shown.forEach((p, i) => expect(hidden[i].v).toBeCloseTo((p.v / shown.at(-1)!.v) * 100, 3));
  });

  it('allocation: top 8 holdings plus Other, and by type', () => {
    const items = Array.from({ length: 10 }, (_, i) => ({ key: `k${i}`, label: `H${i}`, value: 10 - i }));
    const s = slices(items, 8);
    expect(s).toHaveLength(9);
    expect(s.at(-1)).toMatchObject({ key: 'other', label: 'Other' });
    expect(s.reduce((n, x) => n + x.pct, 0)).toBeCloseTo(100, 1);
    expect(view(false).byType.map((x) => x.key)).toEqual(['etf', 'stock', 'fund', 'cash']);
  });

  it('movers: the largest price moves since the last price from before today', () => {
    const m = view(false).movers;
    expect(m.map((x) => x.symbol)).toEqual(['ZWID', 'QXTF', 'VXQI']);
    expect(m[0].pct).toBeCloseTo(2.86, 2);
    expect(m[1].pct).toBeCloseTo(-0.81, 2);
    expect(m[0].since).toBe(at(1).toISOString());
    expect(movers([{ key: 'stock:NEW', symbol: 'NEW', description: null, type: 'stock', price: 5 }], PRICES, day(0))).toEqual([]);
  });
});

describe('display rules', () => {
  it('money and percentages', () => {
    expect(money(null)).toBe(HIDDEN);
    expect(money(1234.5)).toBe('$1,234.50');
    expect(money(-12.3, { signed: true })).toBe('−$12.30');
    expect(money(12.3, { signed: true })).toBe('+$12.30');
    expect(pct(0.644)).toBe('+0.64%');
    expect(pct(-1.2)).toBe('−1.20%');
    expect(pct(0.001)).toBe('0.00%');
    expect(pct(null)).toBe('—');
    expect(shortMoney(48213)).toBe('$48.2k');
    expect(shortMoney(150000)).toBe('$150k');
    expect(shortMoney(1_250_000)).toBe('$1.3M');
  });

  it('the change is "since <time>", never "today"', () => {
    const since = new Date(2026, 11, 1, 16, 5).toISOString();
    expect(changeLabel({ pct: 0.64, since }, NOW)).toBe('Up 0.64% since yesterday 4:05 PM');
    expect(changeLabel({ pct: -1.5, since }, NOW)).toBe('Down 1.50% since yesterday 4:05 PM');
    expect(changeLabel({ pct: 0, since }, NOW)).toBe('Unchanged since yesterday 4:05 PM');
    expect(changeLabel(null, NOW)).not.toMatch(/today/i);
    for (const p of [0.64, -1.5, 0]) expect(changeLabel({ pct: p, since }, NOW)).not.toMatch(/today/i);
  });

  it('ranges and "History starts"', () => {
    const series = Array.from({ length: 45 }, (_, i) => ({ date: day(44 - i), v: i }));
    expect(rangeStart('YTD', NOW)).toBe('2026-01-01');
    expect(rangeStart('All', NOW)).toBeNull();
    const m1 = rangePoints(series, '1M', NOW);
    expect(m1.short).toBe(false);
    expect(m1.points[0].date).toBe(rangeStart('1M', NOW));
    const m3 = rangePoints(series, '3M', NOW);
    expect(m3.short).toBe(true);
    expect(m3.points).toHaveLength(45);
    expect(m3.startsOn).toBe(day(44));
    expect(rangePoints(series, 'All', NOW).short).toBe(true);
  });

  it('ticks and sorting', () => {
    expect(niceTicks(46000, 48300)).toEqual([46000, 47000, 48000]);
    expect(niceTicks(0, 9.2)).toEqual([0, 2.5, 5, 7.5]);
    expect(niceTicks(5, 5)).toEqual([5]);
    const rows = [
      { symbol: 'B', description: null, type: 'stock', quantity: 1, price: 1, value: 2, weight: 20, gain: null, gainPct: null },
      { symbol: 'A', description: null, type: 'etf', quantity: 1, price: 1, value: 8, weight: 80, gain: 1, gainPct: 5 },
    ];
    expect(sortHoldings(rows, 'value', 'desc').map((r) => r.symbol)).toEqual(['A', 'B']);
    expect(sortHoldings(rows, 'symbol', 'asc').map((r) => r.symbol)).toEqual(['A', 'B']);
    // Blanks go last either way.
    expect(sortHoldings(rows, 'gainPct', 'asc').map((r) => r.symbol)).toEqual(['A', 'B']);
  });
});

describe('estimates, deposits and small starting values on the page', () => {
  // SnapTrade's estimate: negative before the first deposit, then $20, then a deposit.
  const est = (n: number, v: number): PortfolioSnapshot => ({ ...snapshot(A1, n, v), source: 'snaptrade' });
  const snaps = [est(6, -75.31), est(5, -12.5), est(4, 20.02), est(3, 1020.02), snapshot(A1, 2, 1080.4), snapshot(A1, 1, 1100.9), snapshot(A1, 0, 1122.6)];
  const flows = [{ accountId: A1, id: 'f1', date: day(3), kind: 'deposit' as const, amount: 1000, currency: 'USD', estimated: false }];
  const acct = [account(A1, 'Individual', 1122.6, 0)];
  const lowView = (reveal: boolean) => buildView({ accounts: acct, positions: [], snapshots: snaps, prices: [], flows, flowsRead: true, now: NOW, reveal });

  it('starts the chart at the first positive day and gives no % from a start under $50', () => {
    const v = lowView(true);
    expect(v.series[0].date).toBe(day(4));
    expect(v.series.every((p) => p.v > 0)).toBe(true);
    expect(v.stats.All!.twr).toBeNull();
    expect(v.stats['1M']!.twr).toBeNull();
    const html = render(<PortfolioPageView status={STATUS} view={v} shown toggle={() => {}} account={null} setAccount={() => {}} />);
    expect(html).toContain(LOW_BASE_NOTE);
    expect(html).toContain('No return %');
    // Never the huge nonsense percentage a negative start would give.
    expect(html).not.toMatch(/[\d,]{4,}\.\d\d%/);
  });

  it('draws estimated days lighter, labelled "SnapTrade estimate", and marks deposits', () => {
    const html = render(<PortfolioPageView status={STATUS} view={lowView(false)} shown={false} toggle={() => {}} account={null} setAccount={() => {}} />);
    expect(html).toContain('SnapTrade estimate');
    expect(html).toContain('Deposit');
    expect(html).toContain('stroke-dasharray="4 3"');
    expect(html).not.toContain('1,000');
  });

  it('an estimated share transfer shows as ≈ with a note and a hollow dot', () => {
    const v = buildView({ accounts: acct, positions: [], snapshots: snaps, prices: [], flows: [{ ...flows[0], kind: 'transfer', estimated: true }], flowsRead: true, now: NOW, reveal: true });
    const html = render(<PortfolioPageView status={STATUS} view={v} shown toggle={() => {}} account={null} setAccount={() => {}} />);
    expect(html).toContain('≈');
    expect(html).toContain('price on its date, so its value is an estimate');
    expect(html).toContain('Estimated share transfer');
  });

  it('the Today card says the change excludes deposits', () => {
    const v = lowView(false);
    expect(v.change?.adjusted).toBe(false);
    const withDeposit = buildView({ accounts: acct, positions: [], snapshots: snaps, prices: [], flows: [{ ...flows[0], date: day(0) }], flowsRead: true, now: NOW, reveal: false });
    expect(withDeposit.change).toMatchObject({ adjusted: true, amount: null, netDeposits: null });
    const html = render(<PortfolioCardView status={STATUS} view={withDeposit} shown={false} toggle={() => {}} />);
    expect(html).toContain('deposits excluded');
    expect(changeLabel({ pct: null, since: new Date(2026, 11, 1, 16, 5).toISOString() }, NOW)).toBe(`— since yesterday 4:05 PM (${LOW_BASE_NOTE})`);
  });
});
