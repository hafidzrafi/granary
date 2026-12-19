import { useSyncExternalStore } from 'react';

const DESKTOP_MEDIA_QUERY = '(min-width: 768px)';

function getMediaQueryList(): MediaQueryList | null {
  if (typeof window === 'undefined') return null;
  const matchMedia = (window as { matchMedia?: typeof window.matchMedia }).matchMedia;
  if (typeof matchMedia !== 'function') return null;
  return matchMedia.call(window, DESKTOP_MEDIA_QUERY);
}

function subscribe(onStoreChange: () => void): () => void {
  const mql = getMediaQueryList();
  if (mql === null) return () => {};
  const addListener = (mql as { addEventListener?: MediaQueryList['addEventListener'] }).addEventListener;
  const removeListener = (mql as { removeEventListener?: MediaQueryList['removeEventListener'] }).removeEventListener;
  if (typeof addListener !== 'function' || typeof removeListener !== 'function') {
    return () => {};
  }
  addListener.call(mql, 'change', onStoreChange);
  return () => {
    removeListener.call(mql, 'change', onStoreChange);
  };
}

function getSnapshot(): boolean {
  return getMediaQueryList()?.matches ?? false;
}

function getServerSnapshot(): boolean {
  return false;
}

/**
 * Tracks whether the viewport matches the desktop breakpoint (`min-width: 768px`).
 * Safe in SSR and jsdom where `window.matchMedia` may be unavailable (defaults to `false`).
 */
export function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
