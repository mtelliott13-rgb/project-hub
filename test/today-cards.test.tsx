// Today's main row: the Agenda and Email cards have one fixed height, keep
// their header outside the scroll area, and scroll their lists in a focusable,
// labelled region with a bottom fade. Rendered statically with made-up data.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CalendarAnswer, EmailAnswer } from '../web/src/api.ts';
import { AgendaCard } from '../web/src/today/Agenda.tsx';
import { EmailCard } from '../web/src/today/EmailCard.tsx';
import { hasMoreBelow, MAIN_CARD_HEIGHT, ScrollArea } from '../web/src/ui.tsx';

const html = (node: ReactNode) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);

describe('hasMoreBelow', () => {
  it('is true only while content is hidden below the bottom edge', () => {
    expect(hasMoreBelow(0, 500, 900)).toBe(true);
    expect(hasMoreBelow(400, 500, 900)).toBe(false);
    expect(hasMoreBelow(399.5, 500, 900)).toBe(false); // fractional slack
    expect(hasMoreBelow(0, 500, 500)).toBe(false);
  });
});

describe('ScrollArea', () => {
  it('is a focusable, labelled region with a hidden, motion-safe fade', () => {
    const out = html(<ScrollArea label="Things" testId="s">x</ScrollArea>);
    expect(out).toContain('role="region"');
    expect(out).toContain('aria-label="Things"');
    expect(out).toContain('tabindex="0"');
    expect(out).toContain('overflow-y-auto');
    expect(out).toMatch(/aria-hidden="true"[^>]*motion-reduce:transition-none/);
  });
});

describe('Today main-row cards', () => {
  const google: CalendarAnswer['google'] = { state: 'connected', account: null, lastSyncAt: null, error: null, canConnect: true, sample: true };
  const status = { state: 'ready', enabled: true, claudeSort: false, sample: true, lastSyncAt: null, error: null, canConnect: true, schoolLabel: null } as unknown as EmailAnswer['status'];

  it('gives Agenda and Email the same fixed height', () => {
    expect(MAIN_CARD_HEIGHT).toBe('h-[min(520px,70vh)] lg:h-[520px]');
    const agenda = html(<AgendaCard data={{ timeZone: 'UTC', google, events: [] }} projects={[]} error={null} />);
    const email = html(<EmailCard data={{ status, messages: [] }} projects={[]} error={null} />);
    for (const out of [agenda, email]) expect(out).toContain(MAIN_CARD_HEIGHT);
  });

  it('keeps the header outside the scroll area and the lists inside it', () => {
    const agenda = html(<AgendaCard data={{ timeZone: 'UTC', google, events: [] }} projects={[]} error={null} />);
    expect(agenda.indexOf('id="agenda-h"')).toBeLessThan(agenda.indexOf('data-testid="agenda-scroll"'));
    expect(agenda.indexOf('data-testid="agenda-scroll"')).toBeLessThan(agenda.indexOf('data-testid="agenda-week"'));
    expect(agenda).toContain('aria-label="Agenda, today and the next 7 days"');

    const email = html(<EmailCard data={{ status, messages: [] }} projects={[]} error={null} />);
    expect(email.indexOf('id="email-h"')).toBeLessThan(email.indexOf('data-testid="email-scroll"'));
    expect(email.indexOf('data-testid="email-scroll"')).toBeLessThan(email.indexOf('data-testid="email-none"'));
  });
});
