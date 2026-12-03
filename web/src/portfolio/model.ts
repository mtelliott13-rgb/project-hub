// Portfolio display rules for the page (pure; tested in test/portfolio-ui.test.ts).

const time = (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** "9:41 AM" today, "yesterday 4:05 PM", "Mon 4:05 PM" this week, else "Nov 3, 4:05 PM". */
export function whenLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  if (days === 0) return time(d);
  if (days === 1) return `yesterday ${time(d)}`;
  if (days > 1 && days < 7) return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${time(d)}`;
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time(d)}`;
}

/** "Fidelity data as of 9:41 AM": SnapTrade's own time for the data, said honestly. */
export function asOfLabel(asOf: string | null, broker: string | null, now: Date = new Date()): string {
  const who = broker ? `${broker} data` : 'Data';
  return asOf ? `${who} as of ${whenLabel(asOf, now)}` : `${who}: time not reported`;
}
