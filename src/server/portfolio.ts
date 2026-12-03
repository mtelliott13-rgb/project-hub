// Portfolio: your brokerage accounts through SnapTrade, read-only.
//
// - Sync (at start, hourly on weekdays in US market hours plus once after the
//   close, and on Sync now; see portfolioSyncDue): the connections (to spot a
//   disabled one), then each connection's investment accounts, and for each
//   account its positions and balances. Stored in portfolio_accounts and
//   portfolio_positions, replaced each sync; plus one snapshot per account per
//   day in portfolio_snapshots, overwritten by each sync that day.
// - SnapTrade's own "data as of" (positions' data_freshness.as_of) is kept per
//   account, so the page can say how fresh the numbers are.
// - Once a day it asks for SnapTrade's estimated value history (a beta add-on,
//   off unless you turn it on in SnapTrade's dashboard). A 403 means it's off;
//   the chart then starts the day you connected.
// - Account numbers are never stored: only a keyed hash of each one, for
//   check:secrets. Names default to the account type.
// - Disconnecting deletes every portfolio table and the bookkeeping.
//
// Nothing here goes to Claude, /agent or MCP, and nothing suggests a trade.
import crypto from 'node:crypto';
import { eq, lt, notInArray } from 'drizzle-orm';
import type { Db } from './db/index.ts';
import { portfolioAccounts, portfolioFlows, portfolioMarkers, portfolioPositions, portfolioPrices, portfolioSnapshots, type PortfolioAccount } from './db/schema.ts';
import { buildView, type PortfolioView } from './portfolio-view.ts';
import type { ConnectorRegistry } from './connectors/registry.ts';
import { AuthRejected, ConnectorError, type ConnectorContext } from './connectors/types.ts';
import { NotEnabled, SCAN_KEY, snaptradeClient, type SnapAccount, type SnapClient, type SnapPositions, type SnapTransaction } from './connectors/snaptrade.ts';
import { getSetting, setSetting } from './settings.ts';
import { assetTypeOf, defaultAccountName, localDate, marketValueOf, type AssetType } from './portfolio-rules.ts';

export const PORTFOLIO_ID = 'snaptrade';
/** Days of per-holding prices kept, for movers. */
const PRICE_DAYS = 14;

const S = {
  connections: 'portfolio.connections',
  history: 'portfolio.history',
  historyAt: 'portfolio.history-at',
  hideDollars: 'portfolio.hide-dollars',
  flowsAt: 'portfolio.flows-at',
} as const;
/** Bookkeeping deleted with the data. ("Hide dollar amounts by default" is a preference and stays.) */
const DATA_SETTINGS = [S.connections, S.history, S.historyAt, S.flowsAt];

/** A connection as stored (settings) and shown (without its id). */
type StoredConnection = { id: string; name: string; type: string | null; disabled: boolean; disabledAt: string | null; delayed: boolean };

export type PortfolioState = 'not-set-up' | 'ready' | 'needs-fixing' | 'key-rejected' | 'error';
export type PortfolioStatus = {
  state: PortfolioState;
  lastSyncAt: string | null;
  error: string | null;
  accountCount: number;
  connections: Omit<StoredConnection, 'id'>[];
  /** The oldest "data as of" across accounts (ISO), or null. */
  asOf: string | null;
  /** SnapTrade's value history: 'on' (backfilled), 'off' (not enabled for the key), null (not asked yet). */
  history: 'on' | 'off' | null;
  /** Client ID and consumer key are saved, so Connect/Reconnect can be clicked. */
  canConnect: boolean;
  /** Settings: hide dollar amounts until the eye button is clicked (default on). */
  hideDollars: boolean;
  sample: boolean;
};

export type PortfolioDeps = {
  db: Db;
  registry: ConnectorRegistry;
  now?: () => Date;
  onChange?: () => void;
  log?: (line: string) => void;
  /** Sample data: the portfolio comes from seeded tables and never syncs. */
  sample?: boolean;
  /** Builds the SnapTrade client for portal links (tests can pass their own). */
  client?: (ctx: ConnectorContext) => SnapClient;
};

/** A request the page made that can't be done (unknown account, bad name). */
export class PortfolioInputError extends Error {}

export function portfolioService(deps: PortfolioDeps) {
  const { db, registry, now = () => new Date(), onChange = () => {}, log = () => {}, sample = false } = deps;
  const get = (k: string) => getSetting(db, k);
  const set = (k: string, v: unknown) => setSetting(db, k, v);
  const connections = (): StoredConnection[] => {
    const v = get(S.connections);
    return Array.isArray(v) ? (v as StoredConnection[]) : [];
  };

  async function status(): Promise<PortfolioStatus> {
    const hideDollars = get(S.hideDollars) !== false;
    const accounts = db.select().from(portfolioAccounts).all();
    const asOfs = accounts.map((a) => a.asOf?.getTime()).filter((t): t is number => typeof t === 'number');
    const base = {
      lastSyncAt: null as string | null,
      error: null as string | null,
      accountCount: accounts.length,
      connections: connections().map(({ id: _id, ...c }) => c),
      asOf: asOfs.length ? new Date(Math.min(...asOfs)).toISOString() : null,
      history: (get(S.history) as 'on' | 'off' | null) ?? null,
      canConnect: false,
      hideDollars,
      sample,
    };
    if (sample) return { ...base, state: 'ready' };
    if (!registry.ids().includes(PORTFOLIO_ID)) return { ...base, state: 'not-set-up' };
    const c = await registry.status(PORTFOLIO_ID);
    const s = { ...base, lastSyncAt: c.lastSyncAt, error: c.error, canConnect: c.canConnect };
    switch (c.state) {
      case 'not-set-up':
        return { ...s, state: 'not-set-up', error: null };
      case 'needs-reconnect':
        return { ...s, state: 'key-rejected' };
      case 'error':
        return { ...s, state: 'error' };
      default:
        return base.connections.some((x) => x.disabled) ? { ...s, state: 'needs-fixing', error: null } : { ...s, state: 'ready', error: null };
    }
  }

  // ---- Fingerprints for check:secrets ----
  async function scanKey(ctx: ConnectorContext): Promise<Buffer> {
    let hex = await ctx.secrets.get(SCAN_KEY);
    if (!hex || !/^[0-9a-f]{64}$/.test(hex)) {
      hex = crypto.randomBytes(32).toString('hex');
      await ctx.secrets.set(SCAN_KEY, hex);
    }
    return Buffer.from(hex, 'hex');
  }
  /** Keyed hashes of the account-number-like values in an account; the values are dropped. */
  function fingerprints(key: Buffer, a: SnapAccount): { hash: string; kind: 'last4' | 'full' }[] {
    const h = (v: string) => markerHash(key, v);
    const out: { hash: string; kind: 'last4' | 'full' }[] = [];
    const last4 = /(\d{4})\s*$/.exec(a.masked_account_number ?? '')?.[1];
    if (last4) out.push({ hash: h(last4), kind: 'last4' });
    const full = normalizeToken(a.institution_account_id ?? '');
    if (full.length >= 6) out.push({ hash: h(full), kind: 'full' });
    return out;
  }

  type Fetched = { account: SnapAccount; connectionId: string; positions: SnapPositions; cash: number | null };

  /** The sync itself, given a SnapTrade client (the connector calls this). Returns the connector's account line. */
  async function syncWith(client: SnapClient, ctx: ConnectorContext): Promise<{ account: string }> {
    if (sample) return { account: 'Sample data' };
    const at = now();
    const conns = await client.connections();
    set(
      S.connections,
      conns.map((c) => ({
        id: c.id,
        name: c.brokerage?.display_name || c.brokerage?.name || 'Brokerage',
        type: c.type ?? null,
        disabled: c.disabled === true,
        disabledAt: c.disabled_date ?? null,
        delayed: c.data_freshness_mode?.institution === 'delayed' || c.data_freshness_mode?.snaptrade === 'delayed',
      })),
    );
    const fetched: Fetched[] = [];
    for (const conn of conns) {
      // A disabled connection still answers with its last cached state.
      const accounts = (await client.connectionAccounts(conn.id)).filter((a) => a.kind === 'investment' && a.is_paper !== true);
      for (const account of accounts) {
        const positions = await client.positions(account.id);
        const balances = await client.balances(account.id);
        const currency = account.net_value?.currency ?? 'USD';
        const own = balances.filter((b) => (b.currency?.code ?? currency) === currency);
        const cash = own.some((b) => b.cash !== null) ? own.reduce((s, b) => s + (b.cash ?? 0), 0) : null;
        fetched.push({ account, connectionId: conn.id, positions, cash });
      }
    }

    const key = await scanKey(ctx);
    const today = localDate(at);
    db.transaction((tx) => {
      for (const m of fetched.flatMap((f) => fingerprints(key, f.account))) tx.insert(portfolioMarkers).values(m).onConflictDoNothing().run();
      for (const { account: a, connectionId, positions, cash } of fetched) {
        const currency = a.net_value?.currency ?? positions.results.find((p) => p.currency)?.currency ?? 'USD';
        const rows = positions.results.map((p) => {
          const kind = p.instrument?.kind ?? null;
          return {
            accountId: a.id,
            symbol: (p.instrument?.symbol ?? p.instrument?.raw_symbol ?? null)?.slice(0, 40) ?? null,
            description: p.instrument?.description?.slice(0, 200) ?? null,
            assetType: assetTypeOf(kind) as AssetType,
            quantity: p.units,
            price: p.price,
            marketValue: marketValueOf(kind, p.units, p.price, p.instrument?.multiplier ?? null),
            avgCost: p.cost_basis,
            currency: p.currency ?? p.instrument?.currency ?? currency,
            cashEquivalent: p.cash_equivalent === true,
          };
        });
        const invested = rows.filter((r) => !r.cashEquivalent).reduce((s, r) => s + (r.marketValue ?? 0), 0);
        const total = a.net_value?.amount ?? (rows.length || cash !== null ? invested + (cash ?? 0) : null);
        const asOfRaw = positions.data_freshness?.as_of ?? a.sync_status?.positions ?? null;
        const asOf = asOfRaw && !Number.isNaN(Date.parse(asOfRaw)) ? new Date(asOfRaw) : null;
        const values = { connectionId, name: defaultAccountName(a.raw_type), cash, totalValue: total, currency, asOf, syncedAt: at };
        tx.insert(portfolioAccounts).values({ id: a.id, ...values }).onConflictDoUpdate({ target: portfolioAccounts.id, set: values }).run();
        tx.delete(portfolioPositions).where(eq(portfolioPositions.accountId, a.id)).run();
        if (rows.length) tx.insert(portfolioPositions).values(rows).run();
        for (const r of rows) {
          if (!r.symbol || r.price === null || r.assetType === 'cash' || r.cashEquivalent) continue;
          const price = { price: r.price, takenAt: at };
          tx.insert(portfolioPrices).values({ date: today, symbol: r.symbol, ...price }).onConflictDoUpdate({ target: [portfolioPrices.date, portfolioPrices.symbol], set: price }).run();
        }
        if (total !== null) {
          const snap = { totalValue: total, currency, takenAt: at, source: 'hub' as const };
          tx.insert(portfolioSnapshots).values({ date: today, accountId: a.id, ...snap }).onConflictDoUpdate({ target: [portfolioSnapshots.date, portfolioSnapshots.accountId], set: snap }).run();
        }
      }
      tx.delete(portfolioPrices).where(lt(portfolioPrices.date, localDate(new Date(at.getTime() - PRICE_DAYS * 86_400_000)))).run();
      // Accounts SnapTrade no longer lists go (their snapshots stay, as history).
      const ids = fetched.map((f) => f.account.id);
      const gone = ids.length ? tx.select({ id: portfolioAccounts.id }).from(portfolioAccounts).where(notInArray(portfolioAccounts.id, ids)).all() : tx.select({ id: portfolioAccounts.id }).from(portfolioAccounts).all();
      for (const g of gone) {
        tx.delete(portfolioPositions).where(eq(portfolioPositions.accountId, g.id)).run();
        tx.delete(portfolioAccounts).where(eq(portfolioAccounts.id, g.id)).run();
      }
    });
    await backfill(client, fetched.map((f) => f.account.id), today);
    await readFlows(client, fetched.map((f) => f.account.id), today);
    onChange();
    const n = fetched.length;
    return { account: `${n} account${n === 1 ? '' : 's'} found` };
  }

  /** SnapTrade's estimated value history, at most once a day; days the hub has its own snapshot for keep it. */
  async function backfill(client: SnapClient, accountIds: string[], today: string) {
    if (get(S.historyAt) === today || accountIds.length === 0) return;
    try {
      for (const id of accountIds) {
        const h = await client.history(id);
        const at = now();
        db.transaction((tx) => {
          for (const item of h.history ?? []) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(item.date) || item.date >= today || item.total_value === null) continue;
            const existing = tx.select().from(portfolioSnapshots).where(eq(portfolioSnapshots.date, item.date)).all().find((s) => s.accountId === id);
            if (existing?.source === 'hub') continue;
            const snap = { totalValue: item.total_value, currency: h.currency ?? 'USD', takenAt: at, source: 'snaptrade' as const };
            tx.insert(portfolioSnapshots).values({ date: item.date, accountId: id, ...snap }).onConflictDoUpdate({ target: [portfolioSnapshots.date, portfolioSnapshots.accountId], set: snap }).run();
          }
        });
      }
      set(S.history, 'on');
    } catch (e) {
      if (e instanceof NotEnabled) set(S.history, 'off');
      else if (e instanceof AuthRejected) throw e;
      // Anything else: the history is a bonus; try again tomorrow.
      else log(`Portfolio: value history not read (${e instanceof ConnectorError ? e.message : 'unexpected error'})`);
    }
    set(S.historyAt, today);
  }

  /**
   * Deposits, withdrawals, transfers and dividends, once a day (SnapTrade's copy
   * refreshes daily), replacing each account's rows. A failure keeps the old
   * rows and tries again at the next sync.
   */
  async function readFlows(client: SnapClient, accountIds: string[], today: string) {
    if (get(S.flowsAt) === today || accountIds.length === 0) return;
    try {
      for (const id of accountIds) {
        // Today's price, only as the last resort for an unpriced share transfer (and then marked as an estimate).
        const held = db.select().from(portfolioPositions).where(eq(portfolioPositions.accountId, id)).all();
        const todayPrice = (symbol: string) => held.find((p) => p.symbol === symbol)?.price ?? null;
        const rows = (await client.transactions(id)).map((t, i) => flowRow(id, t, i, todayPrice)).filter((r): r is NonNullable<typeof r> => r !== null);
        db.transaction((tx) => {
          tx.delete(portfolioFlows).where(eq(portfolioFlows.accountId, id)).run();
          for (const r of rows) tx.insert(portfolioFlows).values(r).onConflictDoNothing().run();
        });
      }
      set(S.flowsAt, today);
    } catch (e) {
      if (e instanceof AuthRejected) throw e;
      log(`Portfolio: deposits not read (${e instanceof ConnectorError ? e.message : 'unexpected error'})`);
    }
  }

  /** Deletes every portfolio table and the bookkeeping (Disconnect). */
  function wipe() {
    db.transaction((tx) => {
      tx.delete(portfolioPositions).run();
      tx.delete(portfolioAccounts).run();
      tx.delete(portfolioSnapshots).run();
      tx.delete(portfolioMarkers).run();
      tx.delete(portfolioPrices).run();
      tx.delete(portfolioFlows).run();
    });
    for (const k of DATA_SETTINGS) set(k, null);
    onChange();
  }

  /**
   * A Connection Portal link for a read-only connection: a new one, or (fix)
   * reconnecting the first disabled connection. The id comes from the hub's own
   * list, never from the page.
   */
  async function portalUrl(fix: boolean): Promise<string> {
    if (sample) throw new ConnectorError('sample', 'This is the sample data: the portfolio makes no outside requests.');
    if (!registry.isActive(PORTFOLIO_ID)) throw new ConnectorError('not-ready', 'Connect the Portfolio connector first.');
    const reconnect = fix ? connections().find((c) => c.disabled)?.id : undefined;
    if (fix && !reconnect) throw new ConnectorError('not-ready', 'No connection needs fixing.');
    const ctx = registry.context(PORTFOLIO_ID);
    try {
      return await (deps.client ?? snaptradeClient)(ctx).portalUrl(reconnect);
    } catch (e) {
      if (e instanceof AuthRejected) await registry.markNeedsReconnect(PORTFOLIO_ID, e);
      throw new ConnectorError('portal', (await registry.safeMessage(PORTFOLIO_ID, e)).message);
    }
  }

  function rename(accountId: string, name: string | null) {
    const row = db.select().from(portfolioAccounts).where(eq(portfolioAccounts.id, accountId)).get();
    if (!row) throw new PortfolioInputError('No such account');
    const clean = name === null ? null : name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60) || null;
    db.update(portfolioAccounts).set({ customName: clean }).where(eq(portfolioAccounts.id, accountId)).run();
    onChange();
  }

  function setHideDollars(on: boolean) {
    set(S.hideDollars, on);
    onChange();
  }

  const accounts = (): PortfolioAccount[] => db.select().from(portfolioAccounts).all();

  /**
   * The card's and page's data. Unless `reveal`, every dollar amount (and
   * quantity) is left out here on the server, so it never reaches the page.
   */
  function view(opts: { reveal: boolean; account?: string | null }): PortfolioView {
    return buildView({
      accounts: accounts(),
      positions: db.select().from(portfolioPositions).all(),
      snapshots: db.select().from(portfolioSnapshots).all(),
      prices: db.select().from(portfolioPrices).all(),
      flows: db.select().from(portfolioFlows).all(),
      flowsRead: get(S.flowsAt) !== null && get(S.flowsAt) !== undefined,
      now: now(),
      reveal: opts.reveal,
      account: opts.account ?? null,
    });
  }

  return { status, syncWith, wipe, portalUrl, rename, setHideDollars, accounts, view };
}

export type PortfolioService = ReturnType<typeof portfolioService>;

/** Letters and digits only, lowercased: how account-number-like tokens are compared. */
export function normalizeToken(v: string): string {
  return v.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
}

/** The keyed hash check:secrets compares with (HMAC-SHA-256, hex). */
export function markerHash(key: Buffer, value: string): string {
  return crypto.createHmac('sha256', key).update(normalizeToken(value)).digest('hex');
}

/**
 * One SnapTrade transaction as a stored flow, or null if it isn't one. Signed:
 * positive into the account. Only kind, date, amount, currency and whether the
 * value is an estimate are kept.
 *
 * A share transfer is valued at the transfer date's price whenever SnapTrade
 * gives it: units × the transaction's own price (checked against the amount
 * when both are there). With an amount but no price, the amount is used and
 * marked as an estimate, since its basis can't be checked. Only with neither
 * is today's price used (`todayPrice`, for shares still held), also marked.
 */
export function flowRow(accountId: string, t: SnapTransaction, index: number, todayPrice: (symbol: string) => number | null = () => null) {
  const kinds: Record<string, 'deposit' | 'withdrawal' | 'dividend' | 'transfer' | undefined> = { CONTRIBUTION: 'deposit', WITHDRAWAL: 'withdrawal', DIVIDEND: 'dividend', TRANSFER: 'transfer', EXTERNAL_ASSET_TRANSFER_IN: 'transfer', EXTERNAL_ASSET_TRANSFER_OUT: 'transfer' };
  const kind = kinds[t.type];
  const date = t.date?.slice(0, 10);
  if (!kind || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const given = t.amount !== null && Number.isFinite(t.amount) && t.amount !== 0 ? t.amount : null;
  const units = t.units !== null && t.units !== 0 ? t.units : null;
  const txPrice = t.price !== null && t.price > 0 ? t.price : null;
  let amount: number | null = null;
  let estimated = false;
  if (kind !== 'transfer' || units === null) {
    // Cash: SnapTrade's amount is the amount.
    amount = given;
  } else if (txPrice !== null) {
    // Shares, priced on the transfer date.
    amount = given !== null && Math.abs(Math.abs(given) - Math.abs(units * txPrice)) <= Math.max(0.02, Math.abs(given) * 0.001) ? given : units * txPrice;
  } else if (given !== null) {
    amount = given;
    estimated = true;
  } else {
    const p = t.instrument?.symbol ? todayPrice(t.instrument.symbol) : null;
    if (p !== null) {
      amount = units * p;
      estimated = true;
    }
  }
  if (amount === null || !Number.isFinite(amount) || amount === 0) return null;
  if (t.type === 'WITHDRAWAL' || t.type === 'EXTERNAL_ASSET_TRANSFER_OUT') amount = -Math.abs(amount);
  if (t.type === 'CONTRIBUTION' || t.type === 'EXTERNAL_ASSET_TRANSFER_IN' || t.type === 'DIVIDEND') amount = Math.abs(amount);
  // A plain TRANSFER takes its direction from the units when it was priced from them.
  if (t.type === 'TRANSFER' && units !== null && given === null) amount = Math.sign(units) * Math.abs(amount);
  const id = t.transaction_id?.slice(0, 80) || crypto.createHash('sha256').update(`${t.type}|${date}|${amount}|${index}`).digest('hex').slice(0, 32);
  return { accountId, id, date, kind, amount, currency: t.priced_in?.code ?? 'USD', estimated };
}
