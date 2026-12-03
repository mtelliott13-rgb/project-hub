// The Portfolio card (Today page, full width under Agenda and Email): total
// value, the change since the last snapshot from before today (percent always,
// dollars only while shown), a sparkline, the top 3 movers, how fresh the
// broker's data is, and one clear button for each problem: set up, reconnect
// the brokerage in SnapTrade, fix the key, or try a failed sync again.
// Read-only and no advice: it only shows what SnapTrade sent.
import { AlertTriangle, ArrowRight, ExternalLink, FlaskConical, PieChart, Settings } from 'lucide-react';
import { useState } from 'react';
import type { PortfolioStatus, PortfolioView } from '../api.ts';
import { Sparkline } from '../charts.tsx';
import { Link, navigate } from '../router.tsx';
import { ago, Card, Pill, PrimaryButton } from '../ui.tsx';
import { asOfLabel, direction, whenLabel } from './model.ts';
import { ChangeLine, EyeButton, Money, Pct, usePortfolio, useSyncPortfolio } from './parts.tsx';
import { brokerName, usePortal } from './PortfolioSettings.tsx';

/** Days of history the sparkline shows. */
const SPARK_DAYS = 30;

export function PortfolioCard() {
  const p = usePortfolio();
  return <PortfolioCardView status={p.status} view={p.view} shown={p.shown} toggle={p.toggle} error={p.error} />;
}

export function PortfolioCardView({ status: s, view, shown, toggle, error }: { status: PortfolioStatus | undefined; view: PortfolioView | null; shown: boolean; toggle: () => void; error?: Error | null }) {
  const [message, setMessage] = useState<string | null>(null);
  const portal = usePortal(setMessage);
  const sync = useSyncPortfolio(setMessage);
  const broker = brokerName(s);
  const hasData = !!view && view.accounts.length > 0;
  const spark = view?.series.slice(-SPARK_DAYS) ?? [];
  const sparkChange = spark.length > 1 ? (spark.at(-1)!.v / spark[0].v - 1) * 100 : null;

  return (
    <Card as="section" className="min-w-0 p-5" data-testid="portfolio-card" aria-labelledby="portfolio-h">
      <div className="flex flex-wrap items-center gap-2">
        <PieChart size={16} aria-hidden className="text-muted" />
        <h2 id="portfolio-h" className="text-[15px] font-semibold text-ink">
          Portfolio
        </h2>
        {s?.sample && (
          <Pill tone="neutral">
            <FlaskConical size={11} aria-hidden /> Sample data
          </Pill>
        )}
        {s && s.state !== 'not-set-up' && (
          <span className="text-[12px] text-muted" data-testid="portfolio-asof">
            <span className="hidden sm:inline">· </span>
            {asOfLabel(view?.asOf ?? s.asOf, broker)}
            {s.state === 'ready' && s.lastSyncAt && ` · checked ${ago(s.lastSyncAt)}`}
          </span>
        )}
        <span className="flex-1" />
        {hasData && <EyeButton shown={shown} toggle={toggle} />}
      </div>
      {error && <p className="mt-3 text-[13px] text-red-700 dark:text-red-300">{error.message}</p>}

      {s?.state === 'not-set-up' && (
        <div className="mt-3 flex flex-wrap items-center gap-3" data-testid="portfolio-setup">
          <p className="text-[13px] text-muted">See your brokerage holdings here, read-only, through SnapTrade.</p>
          <PrimaryButton onClick={() => navigate('/settings')} testId="portfolio-setup-button">
            <Settings size={13} aria-hidden /> Set up Portfolio
          </PrimaryButton>
        </div>
      )}
      {s?.state === 'needs-fixing' && (
        <Problem text={`SnapTrade reports the ${broker ?? 'brokerage'} connection disabled, so these are its last saved numbers.`}>
          <PrimaryButton onClick={() => portal.mutate(true)} disabled={portal.isPending} testId="portfolio-card-fix">
            <ExternalLink size={13} aria-hidden /> {portal.isPending ? 'Opening…' : `Reconnect ${broker ?? 'brokerage'} in SnapTrade`}
          </PrimaryButton>
        </Problem>
      )}
      {s?.state === 'key-rejected' && (
        <Problem text="SnapTrade didn't accept the saved key, so the hub has stopped asking until it's replaced.">
          <PrimaryButton onClick={() => navigate('/settings')} testId="portfolio-card-key">
            <Settings size={13} aria-hidden /> Fix the key in Settings
          </PrimaryButton>
        </Problem>
      )}
      {s?.state === 'error' && (
        <Problem text={`Last sync failed${s.error ? `: ${s.error}` : '.'}${s.lastSyncAt ? ` Showing numbers from ${ago(s.lastSyncAt)}.` : ''}`}>
          <PrimaryButton onClick={() => sync.mutate()} disabled={sync.isPending} testId="portfolio-card-retry">
            {sync.isPending ? 'Syncing…' : 'Try again'}
          </PrimaryButton>
        </Problem>
      )}
      {message && (
        <p role="alert" className="mt-2 text-[13px] text-red-700 dark:text-red-300">
          {message}
        </p>
      )}

      {s && s.state !== 'not-set-up' && !hasData && view && <p className="mt-3 text-[13px] text-muted">No accounts yet. Connect a brokerage on Settings → Connections, then Sync now.</p>}

      {hasData && view && (
        <div className="mt-3 grid grid-cols-1 items-center gap-x-8 gap-y-4 sm:grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
          <div className="min-w-0">
            <p className="text-tiny font-semibold tracking-[0.08em] text-muted uppercase">Total value</p>
            <p className="mt-0.5 text-[28px] leading-tight font-bold text-ink" data-testid="portfolio-total">
              <Money v={view.total} />
            </p>
            <ChangeLine change={view.change} shown={shown} className="mt-1" />
          </div>
          <div className="flex flex-col items-start gap-1">
            <Sparkline
              values={spark.map((x) => x.v)}
              width={160}
              height={44}
              color={direction(sparkChange) === 'down' ? 'var(--color-chart-chats)' : 'var(--color-accent)'}
              label={spark.length > 1 ? `Value over the last ${spark.length} days of snapshots: ${sparkChange! >= 0 ? 'up' : 'down'} ${Math.abs(sparkChange!).toFixed(1)}%` : 'Not enough history for a line yet'}
            />
            <span className="text-[11px] text-muted">{spark.length > 1 ? `Last ${spark.length} days` : 'History builds daily'}</span>
          </div>
          <div className="min-w-0 sm:col-span-2 lg:col-span-1">
            <p className="text-tiny font-semibold tracking-[0.08em] text-muted uppercase">
              Top movers{view.movers[0] && <span className="font-normal tracking-normal normal-case"> · since {whenLabel(view.movers[0].since)}</span>}
            </p>
            {view.movers.length === 0 ? (
              <p className="mt-1 text-[13px] text-muted">Movers show once there's a price from an earlier day.</p>
            ) : (
              <ul className="mt-1 space-y-0.5" data-testid="portfolio-movers">
                {view.movers.map((m) => (
                  <li key={m.symbol} className="flex items-center gap-2 text-[13px]">
                    <span className="w-14 shrink-0 font-mono font-semibold text-ink">{m.symbol}</span>
                    <span className="min-w-0 flex-1 truncate text-muted">{m.description}</span>
                    <Pct v={m.pct} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {s && s.state !== 'not-set-up' && (
        <div className="mt-4 flex justify-end">
          <Link to="/portfolio" className="inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline" data-testid="portfolio-open">
            Open portfolio <ArrowRight size={14} aria-hidden />
          </Link>
        </div>
      )}
    </Card>
  );
}

function Problem({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 rounded-btn border border-warn/40 bg-warn/10 p-2.5" data-testid="portfolio-problem">
      <p className="flex min-w-0 flex-[1_1_260px] items-start gap-1.5 text-[13px] text-ink">
        <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0 text-warn" />
        {text}
      </p>
      {children}
    </div>
  );
}
