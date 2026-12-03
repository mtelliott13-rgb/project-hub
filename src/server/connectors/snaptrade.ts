// The Portfolio connector: your own brokerage accounts (Fidelity) through a
// SnapTrade Personal API key. Read-only, enforced here:
//
// - Every request is planned by one builder (`plan*` below) and checked by
//   `checkRequest` twice: once when planned, and again on the exact method, URL
//   and body just before fetch. Allowed: GET to the paths in READ_PATHS, and one
//   POST, /snapTrade/login (the Connection Portal), whose body the builder makes
//   from `connectionType: "read"` and an optional reconnect id. Only the
//   account transactions path takes query parameters (cash-flow types, offset,
//   limit), each checked against an exact format. No order, trade,
//   quote or account-changing endpoint is reachable: they aren't in the list.
// - A Personal key has no userId/userSecret: requests carry clientId and a
//   timestamp in the query, signed with the consumer key (Request Signatures
//   guide, https://docs.snaptrade.com/docs/request-signatures).
// - Both the client ID and the consumer key are secrets (SnapTrade: "They grant
//   access to your own account"), so both live in the Keychain.
// - We never call the manual refresh endpoint: SnapTrade disables it for
//   Personal (real-time) plans, and charges for it on others.
import crypto from 'node:crypto';
import { z } from 'zod';
import { AuthRejected, ConnectorError, type Connector, type ConnectorContext } from './types.ts';

export const SNAPTRADE_ORIGIN = 'https://api.snaptrade.com';
const TIMEOUT_MS = 20_000;

const UUID_SRC = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
export const UUID = new RegExp(`^${UUID_SRC}$`);

/**
 * Transaction types the hub asks for: money moving in or out of an account,
 * and dividends. Never trades. (SnapTrade's account transactions, the
 * replacement for the deprecated activities endpoint.)
 */
export const FLOW_TYPES = ['CONTRIBUTION', 'WITHDRAWAL', 'DIVIDEND', 'TRANSFER', 'EXTERNAL_ASSET_TRANSFER_IN', 'EXTERNAL_ASSET_TRANSFER_OUT'] as const;
const FLOW_TYPE_LIST = new RegExp(`^(?:${FLOW_TYPES.join('|')})(?:,(?:${FLOW_TYPES.join('|')}))*$`);

/**
 * The only GET paths the hub may call, each with the query parameters it may
 * carry (after clientId and timestamp), in this order, and their exact format.
 * Anything else is refused before it's sent.
 */
export const READ_PATHS: { name: string; re: RegExp; params?: Record<string, RegExp> }[] = [
  { name: 'list accounts', re: /^\/accounts\/all$/ },
  { name: 'list connections', re: /^\/authorizations$/ },
  { name: 'accounts of a connection', re: new RegExp(`^/connections/${UUID_SRC}/accounts$`) },
  { name: 'positions', re: new RegExp(`^/accounts/${UUID_SRC}/positions/all$`) },
  { name: 'balances', re: new RegExp(`^/accounts/${UUID_SRC}/balances$`) },
  { name: 'account value history', re: new RegExp(`^/accounts/${UUID_SRC}/balanceHistory$`) },
  {
    name: 'account transactions (deposits, withdrawals, dividends)',
    re: new RegExp(`^/accounts/${UUID_SRC}/transactions$`),
    params: { type: FLOW_TYPE_LIST, offset: /^(?:0|[1-9]\d{0,5})$/, limit: /^(?:[1-9]\d{0,2}|1000)$/ },
  },
];
/** The one non-GET: a Connection Portal link, for adding or fixing a read-only connection. */
export const PORTAL_PATH = '/snapTrade/login';

export type PlannedRequest = { method: 'GET' | 'POST'; path: string; body: Record<string, string> | null; query?: [string, string][] };

/** Why this request may not be sent, or null if it may. `query` is what follows clientId and timestamp. */
export function requestRefusal(method: string, path: string, body: unknown, query: [string, string][] = []): string | null {
  if (method === 'GET') {
    if (body !== null && body !== undefined) return 'GET with a body';
    const allowed = READ_PATHS.find((p) => p.re.test(path));
    if (!allowed) return `GET ${path} is not on the read-only list`;
    const order = Object.keys(allowed.params ?? {});
    let last = -1;
    for (const [k, v] of query) {
      const at = order.indexOf(k);
      if (at < 0) return `query parameter ${k} is not allowed on ${allowed.name}`;
      if (at <= last) return 'query parameters out of order or repeated';
      if (!allowed.params![k].test(v)) return `query parameter ${k} has an unexpected value`;
      last = at;
    }
    return null;
  }
  if (query.length) return 'query parameters on a non-GET request';
  if (method === 'POST' && path === PORTAL_PATH) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return 'portal request without its body';
    const b = body as Record<string, unknown>;
    const keys = Object.keys(b);
    if (b.connectionType !== 'read') return 'portal connections must be read-only';
    if (keys.some((k) => k !== 'connectionType' && k !== 'reconnect')) return 'portal request with an unexpected field';
    if ('reconnect' in b && !(typeof b.reconnect === 'string' && UUID.test(b.reconnect))) return 'reconnect must be a connection id';
    return null;
  }
  return `${method} ${path} is not allowed: the hub only reads`;
}

/** Checks the exact request about to be sent: host, method, path, query and body. Throws if refused. */
export function checkRequest(method: string, url: string, bodyText: string | undefined): void {
  const refuse = (why: string) => {
    throw new ConnectorError('refused', `Refused a SnapTrade request (${why}).`);
  };
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return refuse('bad URL');
  }
  if (u.origin !== SNAPTRADE_ORIGIN || u.username || u.password || u.hash) refuse('not api.snaptrade.com');
  const entries = [...u.searchParams.entries()];
  if (entries.length < 2 || entries[0][0] !== 'clientId' || entries[1][0] !== 'timestamp') refuse('unexpected query');
  const extra = entries.slice(2);
  let body: unknown = null;
  if (bodyText !== undefined) {
    try {
      body = JSON.parse(bodyText);
    } catch {
      refuse('body is not JSON');
    }
  }
  const why = requestRefusal(method, u.pathname, body, extra);
  if (why) refuse(why);
}

// ---- Signing (https://docs.snaptrade.com/docs/request-signatures) ----

/** JSON with object keys sorted at every level and no whitespace. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .filter((k) => o[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(',')}}`;
}

/** The string that gets signed: content (null without a body), path and the raw query. */
export function signaturePayload(path: string, query: string, body: unknown): string {
  const content = body === undefined || body === null || (typeof body === 'object' && Object.keys(body as object).length === 0) ? null : body;
  return canonicalJson({ content, path, query });
}

export function sign(consumerKey: string, path: string, query: string, body: unknown): string {
  return crypto.createHmac('sha256', consumerKey).update(signaturePayload(path, query, body), 'utf8').digest('base64');
}

// ---- Planned requests: the only way a request is made ----

const uuid = (id: string, what: string) => {
  if (!UUID.test(id)) throw new ConnectorError('refused', `Refused a SnapTrade request (${what} isn't an id).`);
  return id;
};
export const plan = {
  accounts: (): PlannedRequest => ({ method: 'GET', path: '/accounts/all', body: null }),
  connections: (): PlannedRequest => ({ method: 'GET', path: '/authorizations', body: null }),
  connectionAccounts: (connectionId: string): PlannedRequest => ({ method: 'GET', path: `/connections/${uuid(connectionId, 'connection')}/accounts`, body: null }),
  positions: (accountId: string): PlannedRequest => ({ method: 'GET', path: `/accounts/${uuid(accountId, 'account')}/positions/all`, body: null }),
  balances: (accountId: string): PlannedRequest => ({ method: 'GET', path: `/accounts/${uuid(accountId, 'account')}/balances`, body: null }),
  history: (accountId: string): PlannedRequest => ({ method: 'GET', path: `/accounts/${uuid(accountId, 'account')}/balanceHistory`, body: null }),
  /** Deposits, withdrawals, transfers and dividends, newest first, one page of up to 1000. */
  transactions: (accountId: string, offset = 0): PlannedRequest => ({
    method: 'GET',
    path: `/accounts/${uuid(accountId, 'account')}/transactions`,
    body: null,
    query: [
      ['type', FLOW_TYPES.join(',')],
      ['offset', String(offset)],
      ['limit', '1000'],
    ],
  }),
  portal: (reconnect?: string): PlannedRequest => ({
    method: 'POST',
    path: PORTAL_PATH,
    body: reconnect ? { connectionType: 'read', reconnect: uuid(reconnect, 'connection') } : { connectionType: 'read' },
  }),
};

// ---- What SnapTrade answers (lenient: unknown fields are dropped) ----

const num = z.union([z.number(), z.string()]).nullish().transform((v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
});

export const ConnectionSchema = z.object({
  id: z.string(),
  type: z.string().nullish(),
  disabled: z.boolean().nullish(),
  disabled_date: z.string().nullish(),
  brokerage: z.object({ name: z.string().nullish(), display_name: z.string().nullish(), slug: z.string().nullish() }).nullish(),
  data_freshness_mode: z.object({ institution: z.string().nullish(), snaptrade: z.string().nullish() }).nullish(),
});
export type SnapConnection = z.infer<typeof ConnectionSchema>;

/**
 * A sync time. Personal keys send a plain timestamp string; the OpenAPI spec
 * documents an object with last_successful_sync. Both become a string (or null).
 */
const syncStamp = z
  .union([z.string(), z.object({ last_successful_sync: z.string().nullish() })])
  .nullish()
  .transform((v) => (typeof v === 'string' ? v : (v?.last_successful_sync ?? null)))
  .catch(null);
/** A field the hub can do without: an unexpected shape becomes null instead of failing the whole answer. */
const optional = <T extends z.ZodType>(t: T) => t.nullish().catch(null);
// Only kind and id are required; unknown fields are dropped.
export const AccountSchema = z.object({
  kind: z.string(),
  id: z.string(),
  connection_id: optional(z.string()),
  raw_type: optional(z.string()),
  is_paper: optional(z.boolean()),
  // Read only to make a fingerprint for check:secrets; never stored or shown.
  masked_account_number: optional(z.string()),
  institution_account_id: optional(z.string()),
  display_name: optional(z.string()),
  net_value: optional(z.object({ amount: num, currency: z.string().nullish() })),
  sync_status: optional(z.object({ positions: syncStamp, balances: syncStamp })),
});
export type SnapAccount = z.infer<typeof AccountSchema>;

export const PositionsSchema = z.object({
  results: z.array(
    z.object({
      instrument: z
        .object({
          kind: z.string().nullish(),
          symbol: z.string().nullish(),
          raw_symbol: z.string().nullish(),
          description: z.string().nullish(),
          currency: z.string().nullish(),
          multiplier: num,
        })
        .nullish(),
      units: num,
      price: num,
      cost_basis: num,
      currency: z.string().nullish(),
      cash_equivalent: z.boolean().nullish(),
    }),
  ),
  data_freshness: z.object({ as_of: z.string().nullish() }).nullish(),
});
export type SnapPositions = z.infer<typeof PositionsSchema>;

export const BalancesSchema = z.array(z.object({ currency: z.object({ code: z.string().nullish() }).nullish(), cash: num }));
export const HistorySchema = z.object({ history: z.array(z.object({ date: z.string(), total_value: num })).nullish(), currency: z.string().nullish() });

export const TransactionsSchema = z.object({
  data: z.array(
    z.object({
      transaction_id: optional(z.string()),
      type: z.string(),
      date: optional(z.string()),
      amount: num,
      price: num,
      units: num,
      priced_in: optional(z.object({ kind: z.string().nullish(), code: z.string().nullish() })),
      instrument: optional(z.object({ symbol: z.string().nullish() })),
    }),
  ),
  pagination: optional(z.object({ offset: num, limit: num, total: num })),
});
export type SnapTransaction = z.infer<typeof TransactionsSchema>['data'][number];
/** At most this many pages of 1000 per account (a long history is still read in one sync). */
const MAX_TRANSACTION_PAGES = 20;

/** The feature isn't turned on for this key (SnapTrade answers 403), e.g. account value history. */
export class NotEnabled extends ConnectorError {
  constructor() {
    super('not-enabled', 'Not enabled for this SnapTrade key.');
  }
}

const REJECTED = 'SnapTrade rejected the client ID or consumer key. Replace them on Settings → Connections and click Reconnect.';

export type SnapClient = ReturnType<typeof snaptradeClient>;

/** Sends planned requests, signed, after checking them again. Secrets come from the Keychain per call. */
export function snaptradeClient(ctx: Pick<ConnectorContext, 'secrets' | 'fetch' | 'now'>) {
  async function send(req: PlannedRequest): Promise<unknown> {
    const why = requestRefusal(req.method, req.path, req.body, req.query ?? []);
    if (why) throw new ConnectorError('refused', `Refused a SnapTrade request (${why}).`);
    const clientId = await ctx.secrets.get('client-id');
    const consumerKey = await ctx.secrets.get('consumer-key');
    if (!clientId || !consumerKey) throw new ConnectorError('not-ready', 'Save the client ID and consumer key first.');
    const query = new URLSearchParams([['clientId', clientId], ['timestamp', String(Math.floor(ctx.now().getTime() / 1000))], ...(req.query ?? [])]).toString();
    const url = `${SNAPTRADE_ORIGIN}${req.path}?${query}`;
    const bodyText = req.body ? JSON.stringify(req.body) : undefined;
    // Checked again on exactly what goes out.
    checkRequest(req.method, url, bodyText);
    const headers: Record<string, string> = { Accept: 'application/json', Signature: sign(consumerKey, req.path, query, req.body) };
    if (bodyText) headers['Content-Type'] = 'application/json';
    const res = await ctx.fetch(url, { method: req.method, headers, body: bodyText, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const json = await res.json().catch(() => null);
    if (res.ok) return json;
    const code = String((json as { code?: unknown } | null)?.code ?? '');
    if (res.status === 401 || code === '1076') throw new AuthRejected(REJECTED);
    if (res.status === 403 && req.path.endsWith('/balanceHistory')) throw new NotEnabled();
    if (res.status === 429) throw new ConnectorError('rate-limited', 'SnapTrade asked the hub to slow down. It will try again at the next sync.');
    throw new ConnectorError('http', `SnapTrade answered ${res.status}. It will try again at the next sync.`);
  }
  const parse = <T>(schema: z.ZodType<T>, v: unknown, what: string): T => {
    const r = schema.safeParse(v);
    if (!r.success) throw new ConnectorError('bad-answer', `SnapTrade's ${what} answer wasn't in the expected format.`);
    return r.data;
  };
  return {
    send,
    /** Investment accounts across all connections (SnapTrade's daily cache): for the Connect check. */
    async accounts() {
      return parse(z.object({ results: z.array(AccountSchema) }), await send(plan.accounts()), 'accounts').results;
    },
    async connections() {
      return parse(z.array(ConnectionSchema), await send(plan.connections()), 'connections');
    },
    /** A connection's accounts; on a real-time plan (Personal) net value is fetched live. */
    async connectionAccounts(connectionId: string) {
      return parse(z.object({ results: z.array(AccountSchema) }), await send(plan.connectionAccounts(connectionId)), 'accounts').results;
    },
    async positions(accountId: string) {
      return parse(PositionsSchema, await send(plan.positions(accountId)), 'positions');
    },
    async balances(accountId: string) {
      return parse(BalancesSchema, await send(plan.balances(accountId)), 'balances');
    },
    async history(accountId: string) {
      return parse(HistorySchema, await send(plan.history(accountId)), 'value history');
    },
    /** Deposits, withdrawals, transfers and dividends (SnapTrade's daily copy), every page. */
    async transactions(accountId: string): Promise<SnapTransaction[]> {
      const out: SnapTransaction[] = [];
      for (let page = 0; page < MAX_TRANSACTION_PAGES; page++) {
        const r = parse(TransactionsSchema, await send(plan.transactions(accountId, out.length)), 'transactions');
        out.push(...r.data);
        const total = r.pagination?.total ?? null;
        if (r.data.length === 0 || total === null || out.length >= total) break;
      }
      return out;
    },
    /** A Connection Portal link (expires in 5 minutes), always for a read-only connection. */
    async portalUrl(reconnect?: string): Promise<string> {
      const r = parse(z.object({ redirectURI: z.string() }), await send(plan.portal(reconnect)), 'portal');
      let u: URL;
      try {
        u = new URL(r.redirectURI);
      } catch {
        throw new ConnectorError('bad-answer', "SnapTrade's portal link wasn't a link.");
      }
      if (u.protocol !== 'https:' || !(u.hostname === 'snaptrade.com' || u.hostname.endsWith('.snaptrade.com')))
        throw new ConnectorError('bad-answer', "SnapTrade's portal link didn't point at snaptrade.com.");
      return u.toString();
    },
  };
}

export const SNAPTRADE_SECRETS = ['client-id', 'consumer-key'] as const;
/** The Keychain item holding the key for check:secrets' account-number fingerprints. */
export const SCAN_KEY = 'scan-key';

export function snaptradeConnector(opts: {
  onSync: (client: SnapClient, ctx: ConnectorContext) => Promise<{ account?: string | null } | void>;
  onDisconnect: (ctx: ConnectorContext) => Promise<void> | void;
  /** Whether a scheduled sync should run now (US market hours, plus one after the close). */
  scheduledSyncDue: (now: Date, lastSyncAt: Date | null) => boolean;
  client?: (ctx: ConnectorContext) => SnapClient;
}): Connector {
  const client = opts.client ?? snaptradeClient;
  return {
    id: 'snaptrade',
    name: 'Portfolio (SnapTrade)',
    description:
      'Shows your brokerage accounts (Fidelity) on the Today page and the Portfolio page through your own SnapTrade Personal API key. Read-only: the hub never places orders or changes anything.',
    sends:
      'Signed read requests to api.snaptrade.com: your accounts, positions, balances and connection status. At start, hourly on weekdays during US market hours plus once after the close, and on Sync now. Nothing about your portfolio goes to Claude.',
    fields: [
      {
        key: 'client-id',
        label: 'Client ID',
        secret: true,
        help: 'From dashboard.snaptrade.com → API Key (Personal). SnapTrade says to keep it secret, so it goes in the macOS Keychain.',
        check: (v) => (/^[A-Za-z0-9._-]{4,200}$/.test(v) ? null : "That doesn't look like a SnapTrade client ID."),
      },
      {
        key: 'consumer-key',
        label: 'Consumer key',
        secret: true,
        help: 'Shown once when you create the key. Stored in the macOS Keychain.',
        check: (v) => (/^[A-Za-z0-9+/=._-]{16,400}$/.test(v) ? null : "That doesn't look like a SnapTrade consumer key."),
      },
    ],
    required: ['client-id', 'consumer-key'],
    // A 5-minute tick; scheduledSyncDue decides whether it runs.
    syncEveryMs: 5 * 60_000,
    syncOnStart: true,
    scheduledSyncDue: opts.scheduledSyncDue,
    async connect(ctx) {
      // One read-only call checks the key; the count is all that's shown.
      const accounts = (await client(ctx).accounts()).filter((a) => a.kind === 'investment');
      const n = accounts.length;
      return { kind: 'connected', account: `${n} account${n === 1 ? '' : 's'} found` };
    },
    async disconnect(ctx) {
      // Disconnect forgets everything: the data, the key and its fingerprints key.
      try {
        await opts.onDisconnect(ctx);
      } finally {
        for (const k of [...SNAPTRADE_SECRETS, SCAN_KEY]) await ctx.secrets.delete(k);
      }
    },
    async sync(ctx) {
      return opts.onSync(client(ctx), ctx);
    },
  };
}
