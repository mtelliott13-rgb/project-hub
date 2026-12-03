// The Portfolio API for the hub's own page. Everything is under /api/*, so the
// app-wide check (hubPageRefusal) requires the page token, and for writes the
// hub's Origin and JSON; the writes here also check Origin themselves.
// Answers are no-store. The portfolio is never exposed through /agent or MCP,
// and nothing here sends it to Claude.
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { ConnectorRegistry } from './connectors/registry.ts';
import { ConnectorError } from './connectors/types.ts';
import { PORTFOLIO_ID, PortfolioInputError, type PortfolioService } from './portfolio.ts';

const portalBody = z.object({ fix: z.boolean().optional() }).strict();
const nameBody = z.object({ name: z.string().max(200).nullable() }).strict();
const settingsBody = z.object({ hideDollars: z.boolean() }).strict();
const ACCOUNT_ID = /^[0-9a-fA-F-]{36}$/;

export type PortfolioRouteDeps = { portfolio: PortfolioService; connectors: ConnectorRegistry; origins: string[] };

export function addPortfolioRoutes(app: Hono, { portfolio, connectors, origins }: PortfolioRouteDeps) {
  const ownOrigin = (c: Context) => origins.includes(c.req.header('Origin') ?? '');
  const refuse = (c: Context) => c.json({ error: 'requests must come from the hub page (Origin)' }, 403);
  const fail = (c: Context, e: unknown) => {
    if (e instanceof ConnectorError || e instanceof PortfolioInputError) return c.json({ error: e.message }, 400);
    return c.json({ error: 'Something went wrong; see the hub log.' }, 500);
  };

  for (const p of ['/api/portfolio', '/api/portfolio/*']) {
    app.use(p, async (c, next) => {
      await next();
      c.header('Cache-Control', 'no-store');
    });
  }
  app.use('/api/portfolio/*', bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: 'Too large' }, 413) }));

  app.get('/api/portfolio/status', async (c) => c.json(await portfolio.status()));

  /**
   * The card's and page's numbers. Dollar amounts are in the answer only with
   * ?reveal=1 (the eye button); otherwise they're left out here, not hidden by
   * the page. ?account=<id> narrows it to one account.
   */
  app.get('/api/portfolio', async (c) => {
    const account = c.req.query('account');
    if (account !== undefined && !ACCOUNT_ID.test(account)) return c.json({ error: 'No such account' }, 404);
    const status = await portfolio.status();
    const view = status.state === 'not-set-up' && !status.sample ? null : portfolio.view({ reveal: c.req.query('reveal') === '1', account: account ?? null });
    return c.json({ status, view });
  });

  /** Account names and freshness for Settings (no dollar amounts). */
  app.get('/api/portfolio/accounts', (c) =>
    c.json(portfolio.accounts().map((a) => ({ id: a.id, name: a.customName ?? a.name, defaultName: a.name, renamed: a.customName !== null, asOf: a.asOf?.toISOString() ?? null }))),
  );

  app.post('/api/portfolio/sync', async (c) => {
    if (!ownOrigin(c)) return refuse(c);
    if (!connectors.isActive(PORTFOLIO_ID)) return c.json({ error: 'The Portfolio connector isn\'t connected.' }, 409);
    await connectors.sync(PORTFOLIO_ID);
    return c.json(await portfolio.status());
  });

  // The one route that makes SnapTrade's only non-GET call: a Connection Portal
  // link for a read-only connection, opened by the page in a new tab.
  app.post('/api/portfolio/portal', async (c) => {
    if (!ownOrigin(c)) return refuse(c);
    const parsed = portalBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Expected { fix?: boolean }' }, 400);
    try {
      return c.json({ url: await portfolio.portalUrl(parsed.data.fix === true) });
    } catch (e) {
      return fail(c, e);
    }
  });

  app.put('/api/portfolio/accounts/:id', async (c) => {
    if (!ownOrigin(c)) return refuse(c);
    const id = c.req.param('id');
    if (!ACCOUNT_ID.test(id)) return c.json({ error: 'No such account' }, 404);
    const parsed = nameBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Expected { name: string | null }' }, 400);
    try {
      portfolio.rename(id, parsed.data.name);
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e);
    }
  });

  app.put('/api/portfolio/settings', async (c) => {
    if (!ownOrigin(c)) return refuse(c);
    const parsed = settingsBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Expected { hideDollars: boolean }' }, 400);
    portfolio.setHideDollars(parsed.data.hideDollars);
    return c.json(await portfolio.status());
  });
}
