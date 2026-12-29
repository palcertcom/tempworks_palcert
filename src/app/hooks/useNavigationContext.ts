import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import {
  NAV_CONTEXT_PARAM, createNavContext, isNavToken, navContextQuery, pathnameOf,
  readNavContext, writeNavContext,
} from '../utils/navigationContext';

/**
 * Phase 2 (TW-003, BD-18) — React side of the navigation context.
 * See `utils/navigationContext.ts` for the storage and validation rules.
 */

/**
 * Origin side (a list or a profile that links to documents). Keeps one
 * context per page visit up to date with the current route and `view`, and
 * returns the query suffix to append to document links.
 */
export function useNavigationOrigin(view?: Record<string, unknown>): { suffix: string; token: string | null } {
  const location = useLocation();
  const navigate = useNavigate();
  const tokenRef = useRef<string | null>(null);
  const path = location.pathname + location.search;
  const viewJson = view ? JSON.stringify(view) : '';
  if (tokenRef.current === null) tokenRef.current = createNavContext(path, view) ?? '';
  useEffect(() => {
    if (tokenRef.current) writeNavContext(tokenRef.current, path, viewJson ? JSON.parse(viewJson) : undefined);
  }, [path, viewJson]);
  // Phase 3 (TW-003, REV-052): a page with a restorable view also names its
  // context in its own history entry, so the browser's Back / Forward (and a
  // refresh) restore the view exactly like the in-app Back link does. Only
  // the opaque token goes into history state; the view stays in session
  // storage, bound to the authenticated context.
  const hasView = !!view;
  useEffect(() => {
    const token = tokenRef.current;
    if (!hasView || !token) return;
    const state = (location.state ?? {}) as Record<string, unknown>;
    if (state.navRestore === token) return;
    navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { replace: true, state: { ...state, navRestore: token } });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasView, location.key]);
  const token = tokenRef.current || null;
  return { suffix: navContextQuery(token), token };
}

/**
 * Destination side (document preview / edit). Resolves the validated return
 * route (or `fallback`), the router state that lets the origin restore its
 * view, and the suffix that carries the context to the next document page.
 */
export function useReturnContext(fallback: string): {
  returnTo: string;
  returnState: { navRestore: string } | undefined;
  suffix: string;
  hasContext: boolean;
} {
  const [searchParams] = useSearchParams();
  const raw = searchParams.get(NAV_CONTEXT_PARAM);
  return useMemo(() => {
    const entry = isNavToken(raw) ? readNavContext(raw) : null;
    if (!entry) return { returnTo: fallback, returnState: undefined, suffix: '', hasContext: false };
    return { returnTo: entry.path, returnState: { navRestore: raw! }, suffix: navContextQuery(raw), hasContext: true };
  }, [raw, fallback]);
}

/**
 * Origin side, on return: the view state saved when the user left this page
 * (only when the router state names a context of this very page). Read once
 * per mount, so later filter changes are the user's own.
 */
export function useRestoredView<T extends Record<string, unknown>>(): T | null {
  const location = useLocation();
  const [view] = useState<T | null>(() => {
    const token = (location.state as any)?.navRestore;
    const entry = readNavContext(token);
    if (!entry || pathnameOf(entry.path) !== location.pathname) return null;
    return (entry.view as T) ?? null;
  });
  return view;
}

/**
 * Phase 2 (TW-003, BD-18): a profile tab that lives in the URL (`?tab=`) so
 * a return link — and a refresh — reopens it. Only whitelisted values are
 * honoured (tabs that need no extra click-time loading and are shown to
 * every reader of the profile); anything else reads as `fallback`. The
 * default tab is not written to the URL. History is replaced, not pushed.
 */
export function useUrlTab(allowed: readonly string[], fallback: string): [string, (tab: string) => void] {
  const [searchParams, setSearchParams] = useSearchParams();
  const raw = searchParams.get('tab');
  const [local, setLocal] = useState<string>(raw && allowed.includes(raw) ? raw : fallback);
  const setTab = useCallback((next: string) => {
    setLocal(next);
    setSearchParams((prev) => {
      const n = new URLSearchParams(prev);
      if (next !== fallback && allowed.includes(next)) n.set('tab', next); else n.delete('tab');
      return n;
    }, { replace: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setSearchParams, fallback, allowed.join('|')]);
  return [local, setTab];
}
