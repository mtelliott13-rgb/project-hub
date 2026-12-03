// Portfolio (read-only SnapTrade): the read-only guard, request signing, sync
// and storage, "connection needs fixing", a rejected key stopping requests,
// daily snapshots, the "since <time>" change, the market-hours schedule, and
// Disconnect deleting everything. A fake SnapTrade sits behind a mocked fetch;
// nothing touches the network. Every account, id, ticker and amount is made up.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/server/app.ts';
import { MIGRATIONS_DIR } from '../src/server/config.ts';
import {
  AccountSchema,
  canonicalJson,
  checkRequest,
  plan,
  PORTAL_PATH,
  READ_PATHS,
  requestRefusal,
  sign,
  signaturePayload,
  SNAPTRADE_ORIGIN,
  snaptradeClient,
  snaptradeConnector,
} from '../src/server/connectors/snaptrade.ts';
import { openDb } from '../src/server/db/index.ts';
import { portfolioAccounts, portfolioMarkers, portfolioPositions, portfolioPrices, portfolioSnapshots, settings } from '../src/server/db/schema.ts';
import { markerHash } from '../src/server/portfolio.ts';
import { assetTypeOf, changeSince, defaultAccountName, historySeries, localDate, marketValueOf, portfolioSyncDue } from '../src/server/portfolio-rules.ts';
import { memorySecrets } from '../src/server/secrets.ts';
import { setSetting } from '../src/server/settings.ts';
import { scanText } from '../scripts/check-secrets.ts';
import { HUB, PAGE_GET, testDeps } from './helpers.ts';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const PAGE_WRITE = { ...PAGE_GET, Origin: HUB, 'Content-Type': 'application/json' };
// Made-up credentials and ids.
const CLIENT_ID = 'TEST-CLIENT-0001';
const CONSUMER_KEY = 'testConsumerKey0123456789abcdef';
const CONN = '00000000-0000-4000-8000-00000000c001';
const ACCT = '00000000-0000-4000-8000-00000000a001';
const ACCT2 = '00000000-0000-4000-8000-00000000a002';

type Call = { method: string; path: string; query: string; body: string | undefined; signature: string | null };

/** A fake SnapTrade with one connection and one or two accounts. Records every call. */
function fakeSnapTrade() {
  const f = {
    calls: [] as Call[],
    disabled: false,
    reject: false,
    historyEnabled: false,
    twoAccounts: false,
    failStatus: null as number | null,
    total: 10_000,
    fetch: (async (input: string | URL, init: RequestInit = {}) => {
      const u = new URL(String(input));
      const method = init.method ?? 'GET';
      const headers = new Headers(init.headers);
      f.calls.push({ method, path: u.pathname, query: u.search.slice(1), body: typeof init.body === 'string' ? init.body : undefined, signature: headers.get('Signature') });
      const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
      if (f.failStatus) return json({ detail: 'unavailable' }, f.failStatus);
      if (f.reject) return json({ detail: 'Unable to verify signature sent', status_code: 401, code: '1076' }, 401);
      const p = u.pathname;
      const account = (id: string, rawType: string, total: number) => ({
        kind: 'investment',
        id,
        connection_id: CONN,
        raw_type: rawType,
        is_paper: false,
        masked_account_number: '****4321',
        institution_account_id: 'Q99887766',
        display_name: 'Example Brokerage 4321',
        net_value: { amount: total, currency: 'USD' },
        // The shape Personal keys really send: plain timestamp strings, plus fields the hub ignores.
        status: 'open',
        institution_id: '00000000-0000-4000-8000-00000000e001',
        cash_or_margin: 'cash',
        sync_status: {
          transactions: { last_successful_sync: '2026-12-01', first_transaction_date: '2024-01-02', initial_sync_completed: true },
          orders: '2026-12-01T14:00:00.000000Z',
          positions: '2026-12-01T14:00:00.000000Z',
          balances: '2026-12-01T14:00:00.000000Z',
        },
      });
      const accounts = [account(ACCT, 'Individual', f.total), ...(f.twoAccounts ? [account(ACCT2, 'Roth IRA', 5_000)] : [])];
      if (p === '/accounts/all') return json({ results: [...accounts, { kind: 'deposit', id: '00000000-0000-4000-8000-00000000d001' }] });
      if (p === '/authorizations')
        return json([
          { id: CONN, type: 'read', disabled: f.disabled, disabled_date: f.disabled ? '2026-11-30T10:00:00Z' : null, brokerage: { name: 'Example Broker', display_name: 'Example Broker' }, data_freshness_mode: { institution: 'realtime', snaptrade: 'realtime' } },
        ]);
      if (p === `/connections/${CONN}/accounts`) return json({ results: accounts });
      if (p.endsWith('/positions/all'))
        return json({
          results: [
            { instrument: { kind: 'stock', symbol: 'ZWID', description: 'Zephyr Widgets Inc.', currency: 'USD' }, units: '10', price: '50.5', cost_basis: '40', currency: 'USD' },
            { instrument: { kind: 'etf', symbol: 'QXTF', description: 'Quixote Total Market ETF', currency: 'USD' }, units: 20, price: 100, cost_basis: null, currency: 'USD' },
            { instrument: { kind: 'mutualfund', symbol: 'MMKTX', description: 'Example Money Market', currency: 'USD' }, units: 500, price: 1, currency: 'USD', cash_equivalent: true },
          ],
          data_freshness: { as_of: '2026-12-01T14:41:00.000Z' },
        });
      if (p.endsWith('/balances')) return json([{ currency: { code: 'USD' }, cash: '500' }]);
      if (p.endsWith('/balanceHistory'))
        return f.historyEnabled
          ? json({ currency: 'USD', history: [{ date: '2026-11-28', total_value: '9800' }, { date: '2026-11-29', total_value: '9900' }, { date: '2026-12-01', total_value: '1' }] })
          : json({ detail: 'Feature not enabled' }, 403);
      if (p === PORTAL_PATH) return json({ redirectURI: 'https://app.snaptrade.com/connect?token=made-up' });
      return json({ detail: 'not found' }, 404);
    }) as typeof fetch,
  };
  return f;
}

function setup(start = new Date('2026-12-01T15:00:00Z')) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-hub-portfolio-'));
  dirs.push(dir);
  const db = openDb(path.join(dir, 'hub.db'), MIGRATIONS_DIR);
  const fake = fakeSnapTrade();
  const clock = { now: start };
  // eslint-disable-next-line prefer-const
  let t: ReturnType<typeof testDeps>;
  const snap = snaptradeConnector({
    onSync: (client, ctx) => t.portfolio.syncWith(client, ctx),
    onDisconnect: () => t.portfolio.wipe(),
    scheduledSyncDue: portfolioSyncDue,
  });
  t = testDeps(db, { connectors: [snap], fetch: fake.fetch, now: () => clock.now });
  const app = createApp(t.deps);
  const save = () => t.connectors.saveFields('snaptrade', { 'client-id': CLIENT_ID, 'consumer-key': CONSUMER_KEY });
  const connect = async () => {
    await save();
    return t.connectors.connect('snaptrade');
  };
  return { db, t, app, fake, clock, save, connect };
}

/** Every call the fake saw was an allowed read, or the one portal POST with its fixed body. */
function expectOnlyReads(calls: Call[]) {
  for (const c of calls) {
    if (c.method === 'GET') {
      expect(READ_PATHS.some((p) => p.re.test(c.path)), c.path).toBe(true);
      expect(c.body).toBeUndefined();
    } else {
      expect(c.method).toBe('POST');
      expect(c.path).toBe(PORTAL_PATH);
      const b = JSON.parse(c.body ?? 'null');
      expect(b.connectionType).toBe('read');
      expect(Object.keys(b).every((k) => k === 'connectionType' || k === 'reconnect')).toBe(true);
    }
    expect(c.query).toMatch(/^clientId=[^&]+&timestamp=\d+$/);
  }
}

describe('read-only guard', () => {
  it('allows only GETs on the read list, and the one portal POST with a read-only body', () => {
    for (const p of [plan.accounts(), plan.connections(), plan.connectionAccounts(CONN), plan.positions(ACCT), plan.balances(ACCT), plan.history(ACCT), plan.portal(), plan.portal(CONN)])
      expect(requestRefusal(p.method, p.path, p.body)).toBeNull();
    // Trading, quotes, order lookups, refresh, account-changing and user endpoints: all refused, whatever the method.
    const forbidden = [
      '/trade/place',
      '/trade/impact',
      `/accounts/${ACCT}/trading/simple`,
      `/accounts/${ACCT}/trading/cancel`,
      `/accounts/${ACCT}/quotes`,
      `/accounts/${ACCT}/orders/all`,
      `/accounts/${ACCT}/transactions`,
      `/authorizations/${CONN}/refresh`,
      `/authorizations/${CONN}/disable`,
      `/authorizations/${CONN}`,
      '/snapTrade/registerUser',
      '/snapTrade/deleteUser',
      '/snapTrade/resetUserSecret',
      '/api/v1/accounts',
      `/accounts/${ACCT}/positions/all/../../trading/simple`,
      '/accounts/not-a-uuid/positions/all',
      '/accounts/all/',
    ];
    for (const path of forbidden) for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) expect(requestRefusal(m, path, null), `${m} ${path}`).not.toBeNull();
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) expect(requestRefusal(m, '/accounts/all', null)).not.toBeNull();
    // The portal POST: only connectionType "read", only a UUID reconnect, nothing else.
    expect(requestRefusal('POST', PORTAL_PATH, { connectionType: 'trade' })).not.toBeNull();
    expect(requestRefusal('POST', PORTAL_PATH, { connectionType: 'trade-if-available' })).not.toBeNull();
    expect(requestRefusal('POST', PORTAL_PATH, { connectionType: 'read', broker: 'X' })).not.toBeNull();
    expect(requestRefusal('POST', PORTAL_PATH, { connectionType: 'read', reconnect: '../x' })).not.toBeNull();
    expect(requestRefusal('POST', PORTAL_PATH, null)).not.toBeNull();
    expect(requestRefusal('PUT', PORTAL_PATH, { connectionType: 'read' })).not.toBeNull();
    expect(requestRefusal('GET', '/accounts/all', { a: 1 })).not.toBeNull();
    expect(() => plan.positions('../trade/place')).toThrow();
  });

  it('checks the exact URL just before sending: host, query and body', () => {
    const ok = `${SNAPTRADE_ORIGIN}/accounts/all?clientId=X&timestamp=1`;
    expect(() => checkRequest('GET', ok, undefined)).not.toThrow();
    expect(() => checkRequest('GET', 'https://evil.example/accounts/all?clientId=X&timestamp=1', undefined)).toThrow();
    expect(() => checkRequest('GET', 'http://api.snaptrade.com/accounts/all?clientId=X&timestamp=1', undefined)).toThrow();
    expect(() => checkRequest('GET', `${SNAPTRADE_ORIGIN}/accounts/all?clientId=X&timestamp=1&userId=y`, undefined)).toThrow();
    expect(() => checkRequest('GET', `${SNAPTRADE_ORIGIN}/accounts/all?clientId=X&timestamp=1`, '{}')).toThrow();
    expect(() => checkRequest('POST', `${SNAPTRADE_ORIGIN}/trade/place?clientId=X&timestamp=1`, '{"action":"BUY"}')).toThrow();
    expect(() => checkRequest('POST', `${SNAPTRADE_ORIGIN}${PORTAL_PATH}?clientId=X&timestamp=1`, '{"connectionType":"read"}')).not.toThrow();
    expect(() => checkRequest('POST', `${SNAPTRADE_ORIGIN}${PORTAL_PATH}?clientId=X&timestamp=1`, '{"connectionType":"trade"}')).toThrow();
  });

  it('a non-GET or a path off the list never reaches fetch', async () => {
    const fake = fakeSnapTrade();
    const client = snaptradeClient({ secrets: memorySecrets({ 'client-id': CLIENT_ID, 'consumer-key': CONSUMER_KEY }), fetch: fake.fetch, now: () => new Date() });
    await expect(client.send({ method: 'POST', path: '/trade/place', body: { action: 'BUY' } })).rejects.toThrow(/Refused/);
    await expect(client.send({ method: 'GET', path: `/accounts/${ACCT}/quotes`, body: null })).rejects.toThrow(/Refused/);
    await expect(client.send({ method: 'DELETE' as 'GET', path: `/authorizations/${CONN}`, body: null })).rejects.toThrow(/Refused/);
    await expect(client.send({ method: 'POST', path: `/authorizations/${CONN}/refresh`, body: null })).rejects.toThrow(/Refused/);
    await expect(client.send({ method: 'POST', path: PORTAL_PATH, body: { connectionType: 'trade' } })).rejects.toThrow(/Refused/);
    expect(fake.calls).toEqual([]);
  });

  it('connect, sync, backfill and the portal make only allowed requests', async () => {
    const s = setup();
    s.fake.historyEnabled = true;
    await s.connect();
    s.fake.disabled = true;
    await s.t.connectors.sync('snaptrade');
    await s.t.portfolio.portalUrl(false);
    await s.t.portfolio.portalUrl(true);
    expect(s.fake.calls.length).toBeGreaterThan(5);
    expectOnlyReads(s.fake.calls);
    // Never the refresh endpoint, never userId/userSecret (Personal keys have none).
    expect(s.fake.calls.some((c) => c.path.includes('refresh'))).toBe(false);
    expect(s.fake.calls.some((c) => /user(Id|Secret)/.test(c.query))).toBe(false);
  });
});

describe('request signing', () => {
  it("builds SnapTrade's documented canonical string and signs it with HMAC-SHA256", () => {
    // The example from https://docs.snaptrade.com/docs/request-signatures (it gives no expected digest).
    const payload = signaturePayload('/symbols', 'clientId=YOUR_CLIENT_ID&timestamp=1715123456', { substring: 'AAPL' });
    expect(payload).toBe('{"content":{"substring":"AAPL"},"path":"/symbols","query":"clientId=YOUR_CLIENT_ID&timestamp=1715123456"}');
    // Computed separately: printf '%s' "$payload" | openssl dgst -sha256 -hmac YOUR_CONSUMER_KEY -binary | base64
    expect(sign('YOUR_CONSUMER_KEY', '/symbols', 'clientId=YOUR_CLIENT_ID&timestamp=1715123456', { substring: 'AAPL' })).toBe('TIrAXRIywVDtud68tti2kh1fDmzi/2aNdmhABjvabMw=');
    // GETs and empty bodies sign content: null; keys sorted at every level.
    expect(signaturePayload('/accounts/all', 'q', null)).toBe('{"content":null,"path":"/accounts/all","query":"q"}');
    expect(signaturePayload('/x', 'q', {})).toBe('{"content":null,"path":"/x","query":"q"}');
    expect(canonicalJson({ b: { d: 1, c: [2, { f: 1, e: 2 }] }, a: 'x' })).toBe('{"a":"x","b":{"c":[2,{"e":2,"f":1}],"d":1}}');
  });

  it('signs exactly the path and query it sends', async () => {
    const s = setup();
    await s.connect();
    for (const c of s.fake.calls) {
      const body = c.body ? JSON.parse(c.body) : null;
      const expected = crypto.createHmac('sha256', CONSUMER_KEY).update(signaturePayload(c.path, c.query, body)).digest('base64');
      expect(c.signature).toBe(expected);
      expect(c.query).toBe(`clientId=${CLIENT_ID}&timestamp=${Math.floor(s.clock.now.getTime() / 1000)}`);
    }
  });
});

describe('connect and sync', () => {
  it('Connect checks the key with one call and shows only the number of accounts', async () => {
    const s = setup();
    await s.save();
    const n = s.fake.calls.length;
    expect(n).toBe(0);
    const r = await s.t.connectors.connect('snaptrade');
    expect(s.fake.calls[0].path).toBe('/accounts/all');
    expect(r.status.state).toBe('connected');
    expect(r.status.account).toBe('1 account found');
    // Never an account number, masked or not, in anything the page gets.
    const page = JSON.stringify([await (await s.app.request(`${HUB}/api/connectors`, { headers: PAGE_GET })).json(), await (await s.app.request(`${HUB}/api/portfolio/status`, { headers: PAGE_GET })).json(), await (await s.app.request(`${HUB}/api/portfolio/accounts`, { headers: PAGE_GET })).json()]);
    expect(page).not.toMatch(/4321|Q99887766|Example Brokerage 4321/);
    expect(page).not.toContain(CONSUMER_KEY);
    expect(page).not.toContain(CLIENT_ID);
  });

  it('stores accounts, positions and the data-as-of time; never the account number', async () => {
    const s = setup();
    await s.connect();
    const [a] = s.db.select().from(portfolioAccounts).all();
    expect(a).toMatchObject({ id: ACCT, name: 'Individual', customName: null, cash: 500, totalValue: 10_000, currency: 'USD' });
    expect(a.asOf?.toISOString()).toBe('2026-12-01T14:41:00.000Z');
    const pos = s.db.select().from(portfolioPositions).all();
    expect(pos.map((p) => [p.symbol, p.assetType, p.quantity, p.price, p.marketValue, p.avgCost, p.cashEquivalent])).toEqual([
      ['ZWID', 'stock', 10, 50.5, 505, 40, false],
      ['QXTF', 'etf', 20, 100, 2000, null, false],
      ['MMKTX', 'fund', 500, 1, 500, null, true],
    ]);
    const dump = JSON.stringify(s.db.$client.prepare("SELECT * FROM portfolio_accounts").all()) + JSON.stringify(s.db.select().from(settings).all());
    expect(dump).not.toMatch(/4321|Q99887766/);
    // Only keyed hashes of the account-number values are kept.
    const key = Buffer.from((await s.t.secrets.get('snaptrade.scan-key'))!, 'hex');
    expect(s.db.select().from(portfolioMarkers).all().map((m) => m.hash).sort()).toEqual([markerHash(key, '4321'), markerHash(key, 'Q99887766')].sort());
  });

  it('keeps a renamed account name across syncs', async () => {
    const s = setup();
    await s.connect();
    const r = await s.app.request(`${HUB}/api/portfolio/accounts/${ACCT}`, { method: 'PUT', headers: PAGE_WRITE, body: JSON.stringify({ name: 'Long-term' }) });
    expect(r.status).toBe(200);
    await s.t.connectors.sync('snaptrade');
    expect(s.db.select().from(portfolioAccounts).get()?.customName).toBe('Long-term');
    expect((await (await s.app.request(`${HUB}/api/portfolio/accounts`, { headers: PAGE_GET })).json())[0].name).toBe('Long-term');
  });

  it('shows "connection needs fixing" when SnapTrade reports the connection disabled, and the portal reconnects it read-only', async () => {
    const s = setup();
    await s.connect();
    expect((await s.t.portfolio.status()).state).toBe('ready');
    s.fake.disabled = true;
    await s.t.connectors.sync('snaptrade');
    const st = await s.t.portfolio.status();
    expect(st.state).toBe('needs-fixing');
    expect(st.connections[0]).toMatchObject({ name: 'Example Broker', disabled: true });
    expect(JSON.stringify(st)).not.toContain(CONN);
    const r = await s.app.request(`${HUB}/api/portfolio/portal`, { method: 'POST', headers: PAGE_WRITE, body: JSON.stringify({ fix: true }) });
    expect(await r.json()).toEqual({ url: 'https://app.snaptrade.com/connect?token=made-up' });
    const portal = s.fake.calls.at(-1)!;
    expect(JSON.parse(portal.body!)).toEqual({ connectionType: 'read', reconnect: CONN });
    // The page can't pick the connection, or ask for a trade connection.
    for (const body of [{ fix: true, reconnect: CONN }, { connectionType: 'trade' }]) {
      expect((await s.app.request(`${HUB}/api/portfolio/portal`, { method: 'POST', headers: PAGE_WRITE, body: JSON.stringify(body) })).status).toBe(400);
    }
  });

  it('a rejected key stops all requests until it is fixed: no retry loop', async () => {
    const s = setup();
    await s.connect();
    s.fake.reject = true;
    await s.t.connectors.sync('snaptrade');
    expect(s.t.connectors.state('snaptrade')).toBe('needs-reconnect');
    const st = await s.t.portfolio.status();
    expect(st.state).toBe('key-rejected');
    expect(st.error).toMatch(/rejected the client ID or consumer key/);
    const n = s.fake.calls.length;
    // Sync now, the schedule (in market hours) and the portal all make no request.
    await s.t.connectors.sync('snaptrade');
    s.clock.now = new Date('2026-12-01T18:00:00Z');
    expect(s.t.connectors.scheduledTick('snaptrade')).not.toBeNull();
    await s.t.connectors.scheduledTick('snaptrade');
    expect((await s.app.request(`${HUB}/api/portfolio/sync`, { method: 'POST', headers: PAGE_WRITE, body: '{}' })).status).toBe(409);
    await expect(s.t.portfolio.portalUrl(false)).rejects.toThrow();
    expect(s.fake.calls.length).toBe(n);
    // Fixing the key and clicking Reconnect starts again.
    s.fake.reject = false;
    await s.t.connectors.connect('snaptrade');
    expect((await s.t.portfolio.status()).state).toBe('ready');
  });

  it('a failed sync shows "sync failed", keeps the last data, and tries again on schedule', async () => {
    const s = setup();
    await s.connect();
    s.fake.failStatus = 503;
    await s.t.connectors.sync('snaptrade');
    const st = await s.t.portfolio.status();
    expect(st.state).toBe('error');
    expect(st.error).toMatch(/SnapTrade answered 503/);
    expect(s.db.select().from(portfolioAccounts).all()).toHaveLength(1);
    s.fake.failStatus = null;
    await s.t.connectors.sync('snaptrade');
    expect((await s.t.portfolio.status()).state).toBe('ready');
  });
});

describe('snapshots and change', () => {
  it('overwrites within a day and builds history across days', async () => {
    const s = setup(new Date('2026-12-01T15:00:00Z'));
    await s.connect();
    s.fake.total = 10_100;
    s.clock.now = new Date('2026-12-01T16:00:00Z');
    await s.t.connectors.sync('snaptrade');
    let snaps = s.db.select().from(portfolioSnapshots).all();
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatchObject({ date: localDate(new Date('2026-12-01T16:00:00Z')), totalValue: 10_100, source: 'hub' });
    s.fake.total = 10_300;
    s.clock.now = new Date('2026-12-02T16:00:00Z');
    await s.t.connectors.sync('snaptrade');
    snaps = s.db.select().from(portfolioSnapshots).all();
    expect(snaps.map((x) => x.totalValue).sort()).toEqual([10_100, 10_300]);
    expect(historySeries(snaps.map((x) => ({ ...x, takenAt: x.takenAt })))).toHaveLength(2);
  });

  it('backfills SnapTrade value history when it is on, without replacing the hub\'s own days', async () => {
    const s = setup(new Date('2026-12-01T15:00:00Z'));
    s.fake.historyEnabled = true;
    await s.connect();
    const snaps = s.db.select().from(portfolioSnapshots).all().sort((a, b) => (a.date < b.date ? -1 : 1));
    expect(snaps.map((x) => [x.date, x.totalValue, x.source])).toEqual([
      ['2026-11-28', 9800, 'snaptrade'],
      ['2026-11-29', 9900, 'snaptrade'],
      [localDate(s.clock.now), 10_000, 'hub'],
    ]);
    expect((await s.t.portfolio.status()).history).toBe('on');
  });

  it('records that value history is off when SnapTrade answers 403, and asks at most once a day', async () => {
    const s = setup();
    await s.connect();
    expect((await s.t.portfolio.status()).history).toBe('off');
    await s.t.connectors.sync('snaptrade');
    expect(s.fake.calls.filter((c) => c.path.endsWith('/balanceHistory'))).toHaveLength(1);
  });

  it('computes change against the last snapshot before today, labelled since that time', () => {
    const snaps = [
      { date: '2026-11-29', accountId: 'a', totalValue: 900, takenAt: '2026-11-29T21:05:00Z' },
      { date: '2026-11-30', accountId: 'a', totalValue: 1000, takenAt: '2026-11-30T21:05:00Z' },
      { date: '2026-12-01', accountId: 'a', totalValue: 1010, takenAt: '2026-12-01T15:00:00Z' },
    ];
    const c = changeSince([{ id: 'a', totalValue: 1010 }], snaps, '2026-12-01');
    expect(c).toEqual({ kind: 'since', since: '2026-11-30T21:05:00.000Z', amount: 10, pct: 1 });
    // First day: nothing to compare with.
    expect(changeSince([{ id: 'a', totalValue: 1010 }], snaps.slice(2), '2026-12-01')).toBeNull();
    // Accounts without a baseline are left out of both sides.
    expect(changeSince([{ id: 'a', totalValue: 1010 }, { id: 'b', totalValue: 5000 }], snaps, '2026-12-01')?.amount).toBe(10);
  });

  it('carries an account forward over a missing day', () => {
    const s = historySeries([
      { date: '2026-11-01', accountId: 'a', totalValue: 100, takenAt: '' },
      { date: '2026-11-01', accountId: 'b', totalValue: 50, takenAt: '' },
      { date: '2026-11-02', accountId: 'a', totalValue: 110, takenAt: '' },
    ]);
    expect(s).toEqual([
      { date: '2026-11-01', value: 150 },
      { date: '2026-11-02', value: 160 },
    ]);
  });
});

describe('schedule', () => {
  // 2026-12-01 is a Tuesday; Eastern is UTC-5 in December.
  const et = (hhmm: string, day = '2026-12-01') => new Date(`${day}T${hhmm}:00-05:00`);
  it('syncs hourly on weekdays from 9:30 to 4:00 Eastern, once after the close, and not otherwise', () => {
    expect(portfolioSyncDue(et('09:25'), null)).toBe(false);
    expect(portfolioSyncDue(et('09:30'), null)).toBe(true);
    expect(portfolioSyncDue(et('09:35'), et('08:00'))).toBe(true); // last sync was before the open (start-up)
    expect(portfolioSyncDue(et('10:00'), et('09:30'))).toBe(false);
    expect(portfolioSyncDue(et('10:30'), et('09:30'))).toBe(true);
    expect(portfolioSyncDue(et('15:55'), et('15:30'))).toBe(false);
    expect(portfolioSyncDue(et('16:00'), et('15:30'))).toBe(false);
    expect(portfolioSyncDue(et('16:05'), et('15:30'))).toBe(true);
    expect(portfolioSyncDue(et('16:10'), et('16:05'))).toBe(false);
    expect(portfolioSyncDue(et('17:00'), et('15:30'))).toBe(false);
    expect(portfolioSyncDue(et('22:00'), null)).toBe(false);
    // Saturday and Sunday: never.
    expect(portfolioSyncDue(et('11:00', '2026-12-05'), null)).toBe(false);
    expect(portfolioSyncDue(et('11:00', '2026-12-06'), null)).toBe(false);
    // Summer time (UTC-4) is handled by the time zone, not a fixed offset.
    expect(portfolioSyncDue(new Date('2026-07-01T13:30:00Z'), null)).toBe(true);
    expect(portfolioSyncDue(new Date('2026-07-01T13:25:00Z'), null)).toBe(false);
  });

  it('the registry tick follows the schedule; start-up and Sync now are not gated', async () => {
    const s = setup(et('20:00'));
    await s.connect(); // connecting syncs once, out of hours
    const n = s.fake.calls.length;
    expect(s.t.connectors.scheduledTick('snaptrade')).toBeNull();
    s.clock.now = et('10:00', '2026-12-02');
    await s.t.connectors.scheduledTick('snaptrade');
    expect(s.fake.calls.length).toBeGreaterThan(n);
    const m = s.fake.calls.length;
    s.clock.now = et('10:30', '2026-12-02');
    expect(s.t.connectors.scheduledTick('snaptrade')).toBeNull();
    await s.t.connectors.sync('snaptrade');
    expect(s.fake.calls.length).toBeGreaterThan(m);
  });
});

describe('SnapTrade answer formats', () => {
  // Made-up values in the structure GET /accounts/all returns for a Personal key
  // (field names and types checked against the real API; no real values).
  const personalAnswer = {
    results: [
      {
        kind: 'investment',
        id: ACCT,
        connection_id: CONN,
        display_name: 'Example Brokerage 0000',
        status: 'open',
        masked_account_number: '****0000',
        institution_account_id: 'Z00000000',
        institution_id: '00000000-0000-4000-8000-00000000e001',
        sync_status: {
          transactions: { last_successful_sync: '2026-12-01', first_transaction_date: '2024-01-02', initial_sync_completed: true },
          orders: '2026-12-01T14:00:00.000000Z',
          positions: '2026-12-01T14:05:00.000000Z',
          balances: '2026-12-01T14:06:00.000000Z',
        },
        raw_type: 'Individual',
        cash_or_margin: 'cash',
        is_paper: false,
        net_value: { amount: 1234.5, currency: 'USD' },
      },
    ],
  };
  const parse = (v: unknown) => z.object({ results: z.array(AccountSchema) }).parse(v).results;

  it("reads a Personal key's accounts answer: string sync times, extra fields dropped", () => {
    const [a] = parse(personalAnswer);
    expect(a.sync_status).toEqual({ positions: '2026-12-01T14:05:00.000000Z', balances: '2026-12-01T14:06:00.000000Z' });
    expect(a.net_value).toEqual({ amount: 1234.5, currency: 'USD' });
    expect(a).not.toHaveProperty('status');
    expect(a).not.toHaveProperty('institution_id');
  });

  it('still reads the documented object form, and nulls or odd shapes in optional fields', () => {
    const base = personalAnswer.results[0];
    expect(parse({ results: [{ ...base, sync_status: { positions: { last_successful_sync: '2026-12-01T14:05:00Z' }, balances: null } }] })[0].sync_status).toEqual({ positions: '2026-12-01T14:05:00Z', balances: null });
    const [odd] = parse({ results: [{ ...base, sync_status: { positions: 42 }, net_value: null, display_name: null, raw_type: { odd: true }, masked_account_number: null }] });
    expect(odd.sync_status?.positions).toBeNull();
    expect(odd.net_value).toBeNull();
    expect(odd.raw_type).toBeNull();
    // Only kind and id are required.
    expect(() => parse({ results: [{ kind: 'investment' }] })).toThrow();
  });

  it('connects and syncs with that shape', async () => {
    const s = setup();
    await s.connect();
    expect((await s.t.connectors.status('snaptrade')).state).toBe('connected');
    const [row] = s.db.select().from(portfolioAccounts).all();
    expect(row.totalValue).toBe(10_000);
    expect(row.asOf?.toISOString()).toBe('2026-12-01T14:41:00.000Z');
  });
});

describe('privacy mode on the server', () => {
  const get = async (s: ReturnType<typeof setup>, q = '') => {
    const r = await s.app.request(`${HUB}/api/portfolio${q}`, { headers: PAGE_GET });
    return { r, text: await r.text() };
  };

  it('leaves every dollar amount and quantity out of the answer unless revealed', async () => {
    const s = setup();
    s.fake.total = 12345.67;
    await s.connect();
    // A second day, so there is a change with an amount and a history line.
    s.fake.total = 12999.01;
    s.clock.now = new Date('2026-12-02T15:00:00Z');
    await s.t.connectors.sync('snaptrade');

    const hidden = await get(s);
    expect(hidden.r.headers.get('Cache-Control')).toBe('no-store');
    const v = JSON.parse(hidden.text).view;
    expect(v.hidden).toBe(true);
    expect(v.total).toBeNull();
    expect(v.change.amount).toBeNull();
    expect(v.change.pct).toBeCloseTo(5.29, 1);
    expect(v.seriesKind).toBe('index');
    expect(v.series.at(-1).v).toBe(100);
    expect(v.totals.value).toBeNull();
    expect(v.totals.gain).toBeNull();
    for (const h of v.holdings) for (const k of ['quantity', 'price', 'value', 'avgCost', 'gain']) expect(h[k], `${h.symbol}.${k}`).toBeNull();
    // Percentages stay.
    expect(v.holdings.every((h: { weight: number | null }) => typeof h.weight === 'number')).toBe(true);
    expect(v.holdings.find((h: { symbol: string }) => h.symbol === 'ZWID').gainPct).toBeCloseTo(26.25, 2);
    // None of the amounts appears anywhere in the text.
    for (const amount of ['12345', '12999', '653.34', '505', '2000', '50.5', '"40"', 'Example Brokerage 4321', '4321']) expect(hidden.text).not.toContain(amount);

    const shown = JSON.parse((await get(s, '?reveal=1')).text).view;
    expect(shown.hidden).toBe(false);
    expect(shown.total).toBe(12999.01);
    expect(shown.change.amount).toBeCloseTo(653.34, 2);
    expect(shown.holdings.find((h: { symbol: string }) => h.symbol === 'ZWID')).toMatchObject({ quantity: 10, price: 50.5, value: 505, avgCost: 40, gain: 105 });
  });

  it('counts money market cash equivalents as cash, and filters by account', async () => {
    const s = setup();
    s.fake.twoAccounts = true;
    await s.connect();
    const all = JSON.parse((await get(s, '?reveal=1')).text).view;
    expect(all.accounts.map((a: { name: string }) => a.name)).toEqual(['Individual', 'Roth IRA']);
    expect(all.holdings.find((h: { symbol: string }) => h.symbol === 'MMKTX').type).toBe('cash');
    expect(all.byType.map((x: { key: string }) => x.key)).toEqual(['etf', 'stock', 'cash']);
    const one = JSON.parse((await get(s, `?reveal=1&account=${ACCT2}`)).text).view;
    expect(one.account).toBe(ACCT2);
    expect(one.total).toBe(5000);
    expect((await get(s, '?account=not-an-id')).r.status).toBe(404);
  });

  it('sends no view before the connector is set up', async () => {
    const s = setup();
    const body = JSON.parse((await get(s)).text);
    expect(body.status.state).toBe('not-set-up');
    expect(body.view).toBeNull();
  });
});

describe('disconnect', () => {
  it('deletes every portfolio table, the bookkeeping and the secrets; keeps the privacy preference', async () => {
    const s = setup();
    s.fake.historyEnabled = true;
    await s.connect();
    setSetting(s.db, 'portfolio.hide-dollars', false);
    expect(s.db.select().from(portfolioSnapshots).all().length).toBeGreaterThan(0);
    expect(s.db.select().from(portfolioPrices).all().length).toBeGreaterThan(0);
    await s.t.connectors.disconnect('snaptrade');
    for (const table of [portfolioAccounts, portfolioPositions, portfolioSnapshots, portfolioMarkers, portfolioPrices]) expect(s.db.select().from(table).all()).toEqual([]);
    const keys = s.db.select().from(settings).all().map((r) => r.key);
    expect(keys.filter((k) => k.startsWith('portfolio.'))).toEqual(['portfolio.hide-dollars']);
    for (const k of ['client-id', 'consumer-key', 'scan-key']) expect(await s.t.secrets.has(`snaptrade.${k}`)).toBe(false);
    expect((await s.t.portfolio.status()).state).toBe('not-set-up');
  });
});

describe('rules', () => {
  it('maps instrument kinds to five types and values options by contract', () => {
    expect(['stock', 'adr', 'preferred_stock', 'etf', 'mutualfund', 'cef', 'cash', 'bond', 'option', undefined].map(assetTypeOf)).toEqual([
      'stock',
      'stock',
      'stock',
      'etf',
      'fund',
      'fund',
      'cash',
      'other',
      'other',
      'other',
    ]);
    expect(marketValueOf('option', 2, 1.5, null)).toBe(300);
    expect(marketValueOf('stock', 2, 1.5, null)).toBe(3);
    expect(marketValueOf('stock', null, 1.5, null)).toBeNull();
  });

  it('names accounts by type, never by anything that looks like a number', () => {
    expect(defaultAccountName('Individual')).toBe('Individual');
    expect(defaultAccountName(null)).toBe('Investment account');
    expect(defaultAccountName('Individual 12345678')).toBe('Investment account');
  });
});

describe('check:secrets and the portfolio', () => {
  it('flags real account-number fingerprints, ids and names, but not tickers or generic types', () => {
    const key = crypto.randomBytes(32);
    const personal = {
      everywhere: [ACCT],
      stagedOnly: ['Kids college fund'],
      markers: { key, last4: new Set([markerHash(key, '4321')]), full: new Set([markerHash(key, 'Q99887766')]) },
    };
    const hits = (line: string) => scanText('x.ts', line, personal, true).map((f) => f.what);
    expect(hits('account Q99887766 here')).toHaveLength(1);
    expect(hits('account q-9988-7766 here')).toHaveLength(1);
    expect(hits('Fidelity ****4321')).toHaveLength(1);
    expect(hits('the one ending in 4321')).toHaveLength(1);
    expect(hits(`id ${ACCT}`)).toHaveLength(1);
    expect(hits('rename to Kids college fund')).toHaveLength(1);
    // Not: an unrelated number, a bare 4321 (a year, a port), tickers, generic account types.
    expect(hits('Q11112222 and ****9999 and port 4321')).toEqual([]);
    expect(hits('ZWID QXTF MMKTX VTI AAPL Individual Roth IRA')).toEqual([]);
  });
});
