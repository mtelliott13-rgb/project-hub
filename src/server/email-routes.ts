// The Email API for the hub's own page. Everything is under /api/*, so the
// app-wide check (hubPageRefusal) requires the page token, and for writes the
// hub's Origin and JSON; the writes here also check Origin themselves.
// Answers are no-store. Email is never exposed through /agent or MCP.
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { emailDto, EmailInputError, type EmailService } from './email.ts';
import { checkSchoolDomain, checkSchoolLabel } from './email-rules.ts';

// An empty string clears the school domain or label.
const settingsBody = z
  .object({ enabled: z.boolean().optional(), claudeSort: z.boolean().optional(), schoolDomain: z.string().max(300).optional(), schoolLabel: z.string().max(100).optional() })
  .strict();

const correctionBody = z
  .object({ messageId: z.string().regex(/^[0-9a-zA-Z_-]{1,64}$/), verdict: z.enum(['priority', 'not', 'clear']), scope: z.enum(['sender', 'domain']).optional() })
  .strict();

export type EmailRouteDeps = { email: EmailService; origins: string[] };

export function addEmailRoutes(app: Hono, { email, origins }: EmailRouteDeps) {
  const ownOrigin = (c: Context) => origins.includes(c.req.header('Origin') ?? '');
  const refuse = (c: Context) => c.json({ error: 'requests must come from the hub page (Origin)' }, 403);

  app.use('/api/email/*', bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: 'Too large' }, 413) }));
  app.use('/api/email', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  });
  app.use('/api/email/*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  });

  app.get('/api/email', (c) => {
    const slug = c.req.query('project');
    const status = email.status();
    const on = status.enabled;
    return c.json({ status, messages: on ? email.list(slug && /^[a-z0-9-]+$/.test(slug) ? slug : undefined).map(emailDto) : [] });
  });

  app.put('/api/email/settings', async (c) => {
    if (!ownOrigin(c)) return refuse(c);
    const parsed = settingsBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Expected { enabled?, claudeSort?, schoolDomain?, schoolLabel? }' }, 400);
    const school: { domain?: string | null; label?: string | null } = {};
    for (const [field, raw, check] of [['domain', parsed.data.schoolDomain, checkSchoolDomain], ['label', parsed.data.schoolLabel, checkSchoolLabel]] as const) {
      if (raw === undefined) continue;
      if (raw.trim() === '') school[field] = null;
      else {
        const r = check(raw);
        if (!r.ok) return c.json({ error: r.reason }, 400);
        school[field] = r.value;
      }
    }
    if (parsed.data.claudeSort !== undefined) email.setClaudeSort(parsed.data.claudeSort);
    if (Object.keys(school).length) await email.setSchool(school);
    if (parsed.data.enabled !== undefined) await email.setEnabled(parsed.data.enabled);
    return c.json({ status: email.status() });
  });

  // "Mark as priority" / "Not priority" (just this sender or the whole domain), or "clear" to undo.
  app.post('/api/email/corrections', async (c) => {
    if (!ownOrigin(c)) return refuse(c);
    const parsed = correctionBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Expected { messageId, verdict: "priority" | "not" | "clear", scope: "sender" | "domain" }' }, 400);
    const { messageId, verdict, scope } = parsed.data;
    if (!email.status().enabled) return c.json({ error: 'Email is off' }, 409);
    try {
      if (verdict === 'clear') return c.json(await email.clearCorrection(messageId));
      if (!scope) return c.json({ error: 'Choose "Just this sender" or "Whole domain"' }, 400);
      return c.json(await email.correct(messageId, verdict, scope));
    } catch (e) {
      if (e instanceof EmailInputError) return c.json({ error: e.message }, 400);
      throw e;
    }
  });

  app.post('/api/email/sync', async (c) => {
    if (!ownOrigin(c)) return refuse(c);
    const s = email.status();
    if (s.state !== 'ready' && s.state !== 'error') return c.json({ error: 'Email is not connected', code: s.state, status: s }, 409);
    email.retrySorting();
    await email.sync();
    return c.json({ status: email.status() });
  });
}
