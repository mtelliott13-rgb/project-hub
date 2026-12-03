// Pieces the Portfolio card and page share: the data hook (which asks for
// dollar amounts only while they're shown), hidden-amount text, the change
// line (arrow plus words, never colour alone) and the eye button.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownRight, ArrowRight, ArrowUpRight, Eye, EyeOff, RefreshCw } from 'lucide-react';
import { fetchPortfolio, fetchPortfolioStatus, syncPortfolio } from '../api.ts';
import { IconButton, SoftButton } from '../ui.tsx';
import { DIRECTION_WORD, HIDDEN, changeLabel, direction, money, pct, type Direction } from './model.ts';
import { useDollars } from './privacy.ts';

/** Status, privacy mode and the numbers. Dollar amounts are requested only while shown. */
export function usePortfolio(account: string | null = null) {
  const status = useQuery({ queryKey: ['portfolio-status'], queryFn: fetchPortfolioStatus });
  const [shown, toggle] = useDollars(status.data?.hideDollars);
  // No placeholder data: hiding must never keep showing the revealed answer.
  const data = useQuery({ queryKey: ['portfolio', shown, account], queryFn: () => fetchPortfolio(shown, account), enabled: !!status.data });
  return { status: data.data?.status ?? status.data, view: data.data?.view ?? null, error: data.error ?? status.error, shown, toggle, loading: data.isPending };
}

export function useSyncPortfolio(onError: (m: string | null) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: syncPortfolio,
    onMutate: () => onError(null),
    onSuccess: () => void queryClient.invalidateQueries(),
    onError: (e: Error) => onError(e.message),
  });
}

/** A dollar amount, or the hidden mask (with "hidden" for screen readers). */
export function Money({ v, signed, cents = true, className = '' }: { v: number | null | undefined; signed?: boolean; cents?: boolean; className?: string }) {
  if (v === null || v === undefined)
    return (
      <span className={className}>
        <span aria-hidden>{HIDDEN}</span>
        <span className="sr-only">amount hidden</span>
      </span>
    );
  return <span className={`tnum ${className}`}>{money(v, { signed, cents })}</span>;
}

export const toneClass: Record<Direction, string> = { up: 'text-live', down: 'text-red-700 dark:text-red-400', flat: 'text-muted' };
const ARROWS: Record<Direction, typeof ArrowUpRight> = { up: ArrowUpRight, down: ArrowDownRight, flat: ArrowRight };

export function Arrow({ d, size = 14 }: { d: Direction; size?: number }) {
  const A = ARROWS[d];
  return <A size={size} aria-hidden className="shrink-0" />;
}

/** A percentage with an arrow and the word for screen readers: "↗ +3.20%". */
export function Pct({ v, places = 2, className = '' }: { v: number | null | undefined; places?: number; className?: string }) {
  if (v === null || v === undefined) return <span className="text-muted">—</span>;
  const d = direction(v);
  return (
    <span className={`inline-flex items-center gap-0.5 tnum ${toneClass[d]} ${className}`}>
      <Arrow d={d} size={12} />
      <span className="sr-only">{DIRECTION_WORD[d]} </span>
      {pct(v, places)}
    </span>
  );
}

/** "↗ Up 0.64% since yesterday 4:05 PM · +$305.10" (gain excluding deposits; the dollars only while shown). */
export function ChangeLine({ change, shown, className = '' }: { change: { pct: number | null; amount: number | null; since: string; adjusted?: boolean } | null; shown: boolean; className?: string }) {
  if (!change) return <p className={`text-[13px] text-muted ${className}`}>No earlier value yet: the change shows from the next day on.</p>;
  const d = direction(change.pct);
  return (
    <p className={`flex flex-wrap items-center gap-x-1.5 text-[13px] font-medium ${toneClass[d]} ${className}`} data-testid="portfolio-change">
      <Arrow d={d} />
      <span>{changeLabel(change)}</span>
      {shown && change.amount !== null && <span className="tnum">· {money(change.amount, { signed: true })}</span>}
    </p>
  );
}

export function EyeButton({ shown, toggle }: { shown: boolean; toggle: () => void }) {
  return (
    <IconButton label={shown ? 'Hide dollar amounts' : 'Show dollar amounts'} pressed={shown} onClick={toggle}>
      {shown ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}
    </IconButton>
  );
}

export function SyncButton({ onClick, pending, disabled }: { onClick: () => void; pending: boolean; disabled?: boolean }) {
  return (
    <SoftButton onClick={onClick} disabled={pending || disabled}>
      <RefreshCw size={13} aria-hidden className={pending ? 'hub-busy' : ''} /> {pending ? 'Syncing…' : 'Sync now'}
    </SoftButton>
  );
}
