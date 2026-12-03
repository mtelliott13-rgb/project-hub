// Settings → Connections → Portfolio (SnapTrade): what's connected, a way to
// add or fix the brokerage connection in SnapTrade's Connection Portal, and
// account names. Never dollar amounts or account numbers.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ExternalLink, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { fetchPortfolioAccounts, fetchPortfolioStatus, portfolioPortal, renamePortfolioAccount, savePortfolioSettings, syncPortfolio, type ConnectorStatus, type PortfolioAccountName, type PortfolioStatus } from '../api.ts';
import { ago, PrimaryButton, SoftButton, Switch } from '../ui.tsx';
import { asOfLabel } from './model.ts';

/**
 * Opens SnapTrade's Connection Portal in a new tab. The tab is opened during
 * the click (so it isn't blocked as a pop-up), then sent to the link once the
 * hub has it; the link expires in 5 minutes.
 */
export function usePortal(onError: (m: string) => void) {
  return useMutation({
    mutationFn: async (fix: boolean) => {
      const tab = window.open('about:blank', '_blank');
      if (tab) tab.opener = null;
      try {
        const { url } = await portfolioPortal(fix);
        if (tab) tab.location.href = url;
        else window.location.assign(url);
      } catch (e) {
        tab?.close();
        throw e;
      }
    },
    onError: (e: Error) => onError(e.message),
  });
}

export function brokerName(s: PortfolioStatus | undefined): string | null {
  return s?.connections[0]?.name ?? null;
}

export function PortfolioSettings({ connector }: { connector: ConnectorStatus }) {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const status = useQuery({ queryKey: ['portfolio-status'], queryFn: fetchPortfolioStatus });
  const accounts = useQuery({ queryKey: ['portfolio-accounts'], queryFn: fetchPortfolioAccounts, enabled: (status.data?.accountCount ?? 0) > 0 });
  const portal = usePortal(setMessage);
  const sync = useMutation({
    mutationFn: syncPortfolio,
    onMutate: () => setMessage(null),
    onSuccess: () => void queryClient.invalidateQueries(),
    onError: (e: Error) => setMessage(e.message),
  });
  const hide = useMutation({
    mutationFn: (on: boolean) => savePortfolioSettings({ hideDollars: on }),
    onSuccess: () => void queryClient.invalidateQueries(),
    onError: (e: Error) => setMessage(e.message),
  });
  const s = status.data;
  if (!s) return null;
  const privacy = (
    <div className="mt-3">
      <Switch checked={s.hideDollars} onChange={(on) => hide.mutate(on)} disabled={hide.isPending} label="Hide dollar amounts by default" testId="portfolio-hide-dollars" />
      <p className="mt-0.5 ml-11 text-[12px] text-muted">The Today card and Portfolio page show $••••• until you click the eye button; percentages stay visible. Hidden amounts aren't sent to the page at all, so a screenshot or screen share can't show them.</p>
    </div>
  );
  if (connector.state === 'not-set-up' && !s.sample) return privacy;
  // The sample makes no outside requests, so it has no portal or Sync now.
  const live = !s.sample && (s.state === 'ready' || s.state === 'needs-fixing' || s.state === 'error');

  return (
    <section aria-labelledby="portfolio-settings-h" className="mt-4 border-t border-line pt-3" data-testid="portfolio-settings">
      <h4 id="portfolio-settings-h" className="text-[13px] font-semibold text-ink">
        Brokerage connection
      </h4>
      {s.state === 'needs-fixing' && (
        <div className="mt-2 rounded-btn border border-warn/40 bg-warn/10 p-2.5 text-[13px] text-ink" data-testid="portfolio-needs-fixing">
          <p className="flex items-center gap-1.5 font-medium">
            <AlertTriangle size={13} aria-hidden className="text-warn" /> Reconnect {brokerName(s) ?? 'your brokerage'} in SnapTrade
          </p>
          <p className="mt-0.5 text-[12px] text-muted">SnapTrade reports the connection disabled, so the numbers below are its last saved copy. Sign in again in SnapTrade's portal to fix it.</p>
          <PrimaryButton className="mt-2" onClick={() => portal.mutate(true)} disabled={portal.isPending} testId="portfolio-fix">
            <ExternalLink size={13} aria-hidden /> {portal.isPending ? 'Opening…' : `Reconnect ${brokerName(s) ?? 'brokerage'}`}
          </PrimaryButton>
        </div>
      )}
      {s.state === 'key-rejected' && <p className="mt-2 text-[13px] text-muted">Replace the client ID and consumer key above, then click Reconnect. The hub makes no requests to SnapTrade until then.</p>}

      {s.connections.length > 0 && (
        <ul className="mt-2 space-y-1 text-[13px]" data-testid="portfolio-connections">
          {s.connections.map((c, i) => (
            <li key={i} className="flex flex-wrap items-center gap-x-2">
              <span className="font-medium text-ink">{c.name}</span>
              <span className="text-muted">· {c.type === 'trade' ? 'trade-enabled in SnapTrade (the hub still only reads)' : 'read-only'}</span>
              {c.disabled && <span className="text-warn">· disabled{c.disabledAt ? ` since ${new Date(c.disabledAt).toLocaleDateString()}` : ''}</span>}
              {c.delayed && <span className="text-muted">· delayed data</span>}
            </li>
          ))}
        </ul>
      )}
      {live && s.connections.length === 0 && <p className="mt-2 text-[13px] text-muted">No brokerage connected in SnapTrade yet. Use Connect a brokerage, then Sync now.</p>}

      {live && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <SoftButton onClick={() => portal.mutate(false)} disabled={portal.isPending}>
            <ExternalLink size={13} aria-hidden /> Connect a brokerage
          </SoftButton>
          <SoftButton onClick={() => sync.mutate()} disabled={sync.isPending}>
            <RefreshCw size={13} aria-hidden className={sync.isPending ? 'hub-busy' : ''} /> {sync.isPending ? 'Syncing…' : 'Sync now'}
          </SoftButton>
          <span className="text-[12px] text-muted">
            {asOfLabel(s.asOf, brokerName(s))}
            {s.lastSyncAt && ` · checked ${ago(s.lastSyncAt)}`}
          </span>
        </div>
      )}
      <p className="mt-1.5 text-[12px] text-muted">
        Connections opened from here are read-only. Syncs run at start, hourly on weekdays from 9:30 AM to 4:00 PM Eastern plus once after the close, and when you click Sync now.
        {s.history === 'off' && " SnapTrade's account value history is off for this key (turn it on free under Add-ons in SnapTrade's dashboard), so the chart starts the day you connected."}
        {s.history === 'on' && ' Earlier days come from SnapTrade\'s estimated value history.'}
      </p>

      {privacy}

      {accounts.data && accounts.data.length > 0 && (
        <div className="mt-3" data-testid="portfolio-account-names">
          <p className="text-[12px] font-medium text-ink">Account names</p>
          <ul className="mt-1 space-y-1.5">
            {accounts.data.map((a) => (
              <AccountName key={a.id} a={a} onError={setMessage} />
            ))}
          </ul>
        </div>
      )}
      {message && (
        <p role="alert" className="mt-2 text-[13px] text-red-700 dark:text-red-300">
          {message}
        </p>
      )}
    </section>
  );
}

function AccountName({ a, onError }: { a: PortfolioAccountName; onError: (m: string) => void }) {
  const queryClient = useQueryClient();
  const [value, setValue] = useState(a.name);
  const save = useMutation({
    mutationFn: (name: string | null) => renamePortfolioAccount(a.id, name),
    onSuccess: () => void queryClient.invalidateQueries(),
    onError: (e: Error) => onError(e.message),
  });
  const id = `portfolio-name-${a.id}`;
  return (
    <li className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="sr-only">
        Name for the {a.defaultName} account
      </label>
      <input
        id={id}
        className="h-8 w-56 rounded-btn border border-control bg-card px-2.5 text-[13px] text-ink focus-visible:border-accent"
        value={value}
        maxLength={60}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && save.mutate(value.trim() || null)}
      />
      <SoftButton onClick={() => save.mutate(value.trim() || null)} disabled={save.isPending || value.trim() === a.name}>
        Save
      </SoftButton>
      {a.renamed && (
        <SoftButton
          onClick={() => {
            setValue(a.defaultName);
            save.mutate(null);
          }}
          disabled={save.isPending}
        >
          Use "{a.defaultName}"
        </SoftButton>
      )}
    </li>
  );
}
