import { useEffect, useState } from 'react';

/**
 * Phase 2 (TW-001 / TW-014) — the value after it has been stable for `delay`
 * ms. Used for free-text list filters so a request is not sent per keystroke.
 */
export function useDebouncedValue<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(id);
  }, [value, delay]);
  return debounced;
}
