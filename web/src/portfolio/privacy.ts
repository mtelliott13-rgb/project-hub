// Privacy mode: whether dollar amounts are shown. Shared by the Today card and
// the Portfolio page and kept in memory only, so revealing lasts until the eye
// button hides them again or the page reloads. The default comes from Settings
// ("Hide dollar amounts by default", on). While hidden, the page asks the
// server for the answer without dollar amounts, and any revealed answer is
// dropped from the query cache.
import { useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

let choice: boolean | null = null;
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

/** [shown, toggle]. `hideByDefault` is the Settings preference; until it's known, amounts stay hidden. */
export function useDollars(hideByDefault: boolean | undefined): [boolean, () => void] {
  const queryClient = useQueryClient();
  const picked = useSyncExternalStore(subscribe, () => choice);
  const shown = picked ?? hideByDefault === false;
  const toggle = () => {
    choice = !shown;
    if (!choice) queryClient.removeQueries({ queryKey: ['portfolio'], predicate: (q) => q.queryKey[1] === true });
    for (const l of listeners) l();
  };
  return [shown, toggle];
}
