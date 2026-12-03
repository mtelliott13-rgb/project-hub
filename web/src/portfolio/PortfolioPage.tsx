// The Portfolio page (/portfolio, from the Today card and ⌘K): total and
// change with the eye button and Sync now, the value over time (1M / 3M / YTD
// / All), allocation by holding or by type, and the holdings table. An account
// filter appears when there's more than one account. Dollar amounts follow
// privacy mode: while hidden, the server leaves them out of the answer.
// Read-only and no advice: nothing here suggests buying or selling.
import { useState } from 'react';
import type { HoldingView, PortfolioStatus, PortfolioView } from '../api.ts';
import { Donut, LineChart, Swatch, type LinePoint } from '../charts.tsx';
import { PROJECT_PALETTE } from '../colors.ts';
import { ago, Card } from '../ui.tsx';
import { HIDDEN, RANGES, asOfLabel, dayLabel, money, pct, rangePoints, rangeStart, shortMoney, sortHoldings, type Range, type SortKey } from './model.ts';
import { ChangeLine, EyeButton, Money, Pct, SyncButton, usePortfolio, useSyncPortfolio } from './parts.tsx';
import { brokerName } from './PortfolioSettings.tsx';
import { PortfolioCardView } from './PortfolioCard.tsx';

export function PortfolioPage() {
  const [account, setAccount] = useState<string | null>(null);
  const p = usePortfolio(account);
  return <PortfolioPageView status={p.status} view={p.view} shown={p.shown} toggle={p.toggle} account={account} setAccount={setAccount} error={p.error} />;
}

type ViewProps = { status: PortfolioStatus | undefined; view: PortfolioView | null; shown: boolean; toggle: () => void; account: string | null; setAccount: (id: string | null) => void; error?: Error | null };

export function PortfolioPageView({ status: s, view, shown, toggle, account, setAccount, error }: ViewProps) {
  const [message, setMessage] = useState<string | null>(null);
  const sync = useSyncPortfolio(setMessage);
  const live = !!s && !s.sample && ['ready', 'needs-fixing', 'error'].includes(s.state);
  const hasData = !!view && view.accounts.length > 0;

  if (!s || !hasData || !view) {
    // Nothing to show yet: the card says why and offers the one button.
    return (
      <div className="space-y-5" data-testid="portfolio-page">
        <h1 className="text-[22px] font-bold text-ink">Portfolio</h1>
        <PortfolioCardView status={s} view={view} shown={shown} toggle={toggle} error={error} />
      </div>
    );
  }

  return (
    <div className="space-y-5" data-testid="portfolio-page">
      <Card as="section" className="p-5" aria-labelledby="portfolio-page-h">
        <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
          <div className="min-w-0 flex-[1_1_280px]">
            <h1 id="portfolio-page-h" className="text-tiny font-semibold tracking-[0.08em] text-muted uppercase">
              Portfolio{view.account && ` · ${view.accounts.find((a) => a.id === view.account)?.name ?? ''}`}
            </h1>
            <p className="mt-1 text-[32px] leading-tight font-bold text-ink" data-testid="portfolio-page-total">
              <Money v={view.total} />
            </p>
            <ChangeLine change={view.change} shown={shown} className="mt-1" />
            <p className="mt-1 text-[12px] text-muted">
              {asOfLabel(view.asOf, brokerName(s))}
              {s.lastSyncAt && ` · checked ${ago(s.lastSyncAt)}`}
              {s.sample && ' · sample data'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <EyeButton shown={shown} toggle={toggle} />
            {live && <SyncButton onClick={() => sync.mutate()} pending={sync.isPending} />}
          </div>
        </div>
        {s.state === 'needs-fixing' && <p className="mt-3 text-[13px] text-warn">SnapTrade reports the connection disabled: these are its last saved numbers. Reconnect it from the Today card or Settings.</p>}
        {s.state === 'key-rejected' && <p className="mt-3 text-[13px] text-warn">SnapTrade didn't accept the saved key. Replace it on Settings → Connections.</p>}
        {s.state === 'error' && s.error && <p className="mt-3 text-[13px] text-warn">Last sync failed: {s.error}</p>}
        {message && (
          <p role="alert" className="mt-2 text-[13px] text-red-700 dark:text-red-300">
            {message}
          </p>
        )}
        {view.accounts.length > 1 && (
          <div className="mt-4 flex flex-wrap gap-1.5" role="group" aria-label="Account">
            {[{ id: null as string | null, name: 'All accounts' }, ...view.accounts].map((a) => (
              <Toggle key={a.id ?? 'all'} on={account === a.id} onClick={() => setAccount(a.id)}>
                {a.name}
              </Toggle>
            ))}
          </div>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <ValueCard view={view} shown={shown} />
        <AllocationCard view={view} />
      </div>
      <HoldingsCard view={view} shown={shown} />
      <p className="text-[12px] text-muted">Read-only: the hub shows what SnapTrade reports and never places or suggests trades. Changes are measured against the hub's last snapshot from before today.</p>
    </div>
  );
}

function Toggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`h-7 rounded-pill border px-3 text-[12px] font-medium transition ${on ? 'border-accent bg-accent/10 text-ink' : 'border-control bg-card text-muted hover:text-ink'}`}
    >
      {children}
    </button>
  );
}

// ---- Value over time ----

function ValueCard({ view, shown }: { view: PortfolioView; shown: boolean }) {
  const [range, setRange] = useState<Range>('3M');
  const [active, setActive] = useState<number | null>(null);
  const { points, short, startsOn } = rangePoints(view.series, range);
  const base = points[0]?.v;
  // Shown: dollars on the axis. Hidden: the series is an index, so the axis is % since the range's first day.
  const index = view.seriesKind === 'index';
  const yOf = (v: number) => (index ? (base ? (v / base - 1) * 100 : 0) : v);
  const changeOf = (v: number) => (base ? (v / base - 1) * 100 : null);
  const from = points[0] ? dayLabel(points[0].date) : '';
  const linePoints: LinePoint[] = points.map((p) => ({
    key: p.date,
    y: yOf(p.v),
    xLabel: dayLabel(p.date),
    ariaLabel: `${dayLabel(p.date)}: ${index ? 'amount hidden' : money(p.v)}, ${pct(changeOf(p.v))} since ${from}`,
  }));
  const at = points[active ?? points.length - 1];
  const start = rangeStart(range);

  return (
    <Card as="section" className="min-w-0 p-5 lg:col-span-2" aria-labelledby="value-h" data-testid="portfolio-value">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="value-h" className="text-[15px] font-semibold text-ink">
          Value over time
        </h2>
        <span className="flex-1" />
        <div role="group" aria-label="Range" className="flex gap-1">
          {RANGES.map((r) => (
            <Toggle key={r} on={range === r} onClick={() => setRange(r)}>
              {r}
            </Toggle>
          ))}
        </div>
      </div>
      {at && (
        <p className="mt-2 flex flex-wrap items-baseline gap-x-2 text-[13px]" data-testid="value-readout">
          <span className="font-medium text-ink">{dayLabel(at.date)}</span>
          <span className="text-ink">{index ? HIDDEN : money(at.v)}</span>
          {points.length > 1 && (
            <span className="flex items-center gap-1 text-muted">
              <Pct v={changeOf(at.v)} /> since {from}
            </span>
          )}
        </p>
      )}
      <div className="mt-2">
        {points.length > 1 ? (
          <LineChart
            points={linePoints}
            formatY={(v) => (index ? pct(v, Math.abs(v) < 10 ? 1 : 0) : shortMoney(v))}
            label={`Portfolio value, ${range}. Tab to a point, then use the arrow keys.`}
            onActive={setActive}
          />
        ) : (
          <p className="py-10 text-center text-[13px] text-muted">The line starts after a second day of snapshots.</p>
        )}
      </div>
      {short && startsOn && (
        <p className="mt-1 text-[12px] text-muted" data-testid="history-starts">
          History starts {dayLabel(startsOn)}
          {start && points.length > 0 ? `, so this range is shorter than ${range}` : ''}.
        </p>
      )}
      {!shown && <p className="mt-1 text-[12px] text-muted">Dollar amounts are hidden: the axis shows % since the range's first day.</p>}
    </Card>
  );
}

// ---- Allocation ----

const OTHER_COLOR = '#9AA1AC';

function AllocationCard({ view }: { view: PortfolioView }) {
  const [by, setBy] = useState<'holding' | 'type'>('holding');
  const slices = by === 'holding' ? view.byHolding : view.byType;
  const segments = slices.map((sl, i) => ({ key: sl.key, label: sl.label, value: sl.pct, color: sl.key === 'other' ? OTHER_COLOR : PROJECT_PALETTE[i % PROJECT_PALETTE.length].base, title: `${sl.label}: ${pct(sl.pct, 1).replace('+', '')}` }));
  return (
    <Card as="section" className="min-w-0 p-5" aria-labelledby="alloc-h" data-testid="portfolio-allocation">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="alloc-h" className="text-[15px] font-semibold text-ink">
          Allocation
        </h2>
        <span className="flex-1" />
        <div role="group" aria-label="Group by" className="flex gap-1">
          <Toggle on={by === 'holding'} onClick={() => setBy('holding')}>
            By holding
          </Toggle>
          <Toggle on={by === 'type'} onClick={() => setBy('type')}>
            By type
          </Toggle>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-5">
        <Donut segments={segments} size={140} thickness={18} label={`Allocation by ${by}: ${segments.map((x) => x.title).join(', ')}`} />
        <ul className="min-w-[140px] flex-1 space-y-1 text-[13px]" data-testid="allocation-legend">
          {segments.map((x) => (
            <li key={x.key} className="flex items-center gap-2">
              <Swatch color={x.color} />
              <span className="min-w-0 flex-1 truncate text-ink">{x.label}</span>
              <span className="tnum text-muted">{x.value.toFixed(1)}%</span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

// ---- Holdings ----

/** The cash balance row the server adds (not a position). */
const CASH_ROW = 'cash:';
const TYPE_NAME: Record<HoldingView['type'], string> = { stock: 'Stock', etf: 'ETF', fund: 'Fund', cash: 'Cash', other: 'Other' };
const qty = (v: number | null) => (v === null ? null : v.toLocaleString('en-US', { maximumFractionDigits: 4 }));

const COLUMNS: { key: SortKey; label: string; numeric?: boolean; dollars?: boolean }[] = [
  { key: 'symbol', label: 'Symbol' },
  { key: 'description', label: 'Description' },
  { key: 'type', label: 'Type' },
  { key: 'quantity', label: 'Quantity', numeric: true, dollars: true },
  { key: 'price', label: 'Price', numeric: true, dollars: true },
  { key: 'value', label: 'Value', numeric: true, dollars: true },
  { key: 'weight', label: '% of portfolio', numeric: true },
  { key: 'gain', label: 'Gain/loss $', numeric: true, dollars: true },
  { key: 'gainPct', label: 'Gain/loss %', numeric: true },
];

function HoldingsCard({ view, shown }: { view: PortfolioView; shown: boolean }) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'value', dir: 'desc' });
  // While hidden, the dollar columns are blank, so sorting by value uses % of portfolio (the same order).
  const key: SortKey = !shown && (sort.key === 'value' || sort.key === 'price' || sort.key === 'quantity') ? 'weight' : !shown && sort.key === 'gain' ? 'gainPct' : sort.key;
  const rows = sortHoldings(view.holdings, key, sort.dir);
  const by = (k: SortKey) => setSort((s) => (s.key === k ? { key: k, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key: k, dir: COLUMNS.find((c) => c.key === k)?.numeric ? 'desc' : 'asc' }));
  const hiddenCell = (
    <>
      <span aria-hidden>{HIDDEN}</span>
      <span className="sr-only">hidden</span>
    </>
  );
  // Quantity isn't a dollar amount, but with a public price it gives one away, so it hides too.
  const hiddenQty = (
    <>
      <span aria-hidden>•••••</span>
      <span className="sr-only">hidden</span>
    </>
  );
  const td = 'px-3 py-2 whitespace-nowrap';
  return (
    <Card as="section" className="min-w-0 p-5" aria-labelledby="holdings-h" data-testid="portfolio-holdings">
      <h2 id="holdings-h" className="text-[15px] font-semibold text-ink">
        Holdings <span className="font-mono text-[13px] font-normal text-muted">({view.holdings.length})</span>
      </h2>
      <div className="relative mt-3 -mx-5 overflow-x-auto px-5">
        <table className="w-full min-w-[760px] text-[13px]">
          <caption className="sr-only">Holdings, sortable by any column. Gain/loss shows "—" when the average cost isn't known.</caption>
          <thead>
            <tr className="border-b border-line text-left text-[12px] text-muted">
              {COLUMNS.map((c) => (
                <th key={c.key} scope="col" aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={`px-3 py-2 font-medium ${c.numeric ? 'text-right' : ''}`}>
                  <button type="button" onClick={() => by(c.key)} className="inline-flex items-center gap-1 hover:text-ink">
                    {c.label}
                    <span aria-hidden className={sort.key === c.key ? 'text-ink' : 'opacity-0'}>
                      {sort.dir === 'asc' ? '↑' : '↓'}
                    </span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-b border-line/60 last:border-0">
                <th scope="row" className={`${td} text-left font-mono font-semibold text-ink`}>
                  {r.symbol}
                </th>
                <td className={`${td} max-w-[260px] truncate text-muted`} title={r.description ?? undefined}>
                  {r.description ?? '—'}
                </td>
                <td className={`${td} text-muted`}>{TYPE_NAME[r.type]}</td>
                <td className={`${td} text-right tnum`}>{r.key === CASH_ROW ? '—' : shown ? (qty(r.quantity) ?? '—') : hiddenQty}</td>
                <td className={`${td} text-right tnum`}>{r.key === CASH_ROW ? '—' : shown ? (r.price === null ? '—' : money(r.price)) : hiddenCell}</td>
                <td className={`${td} text-right font-medium text-ink`}>{shown ? (r.value === null ? '—' : <Money v={r.value} />) : hiddenCell}</td>
                <td className={`${td} text-right tnum text-ink`}>{r.weight === null ? '—' : `${r.weight.toFixed(1)}%`}</td>
                <td className={`${td} text-right`}>{r.gainPct === null ? <span className="text-muted">—</span> : shown ? <Money v={r.gain} signed /> : hiddenCell}</td>
                <td className={`${td} text-right`}>{<Pct v={r.gainPct} />}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-line font-semibold text-ink">
              <th scope="row" className={`${td} text-left`} colSpan={5}>
                Total
              </th>
              <td className={`${td} text-right`} data-testid="holdings-total">
                <Money v={view.totals.value} />
              </td>
              <td className={`${td} text-right tnum`}>{view.holdings.length ? '100%' : '—'}</td>
              <td className={`${td} text-right`}>{view.totals.gainPct === null ? <span className="text-muted">—</span> : <Money v={view.totals.gain} signed />}</td>
              <td className={`${td} text-right`}>
                <Pct v={view.totals.gainPct} />
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      {view.holdings.some((h) => h.gainPct === null && h.type !== 'cash') && <p className="mt-2 text-[12px] text-muted">"—" means the broker didn't report an average cost, so gain/loss isn't known. Totals count only holdings with a cost.</p>}
    </Card>
  );
}
