import { themeSchema, type ThemeMode } from '@granary/shared';
import { useSyncExternalStore } from 'react';
import { api, errorMessage, isAbortError } from './api';

export type ResolvedTheme = 'dark' | 'light';

export interface ThemeState {
  readonly mode: ThemeMode;
  readonly resolved: ResolvedTheme;
  readonly syncError: string | null;
}

const STORAGE_KEY = 'granary.theme';
const DEFAULT_MODE: ThemeMode = 'dark';

export function resolveTheme(mode: ThemeMode, systemPrefersDark: boolean): ResolvedTheme {
  if (mode === 'system') {
    return systemPrefersDark ? 'dark' : 'light';
  }
  return mode;
}

function systemQuery(): MediaQueryList | null {
  return typeof window === 'undefined' ? null : window.matchMedia('(prefers-color-scheme: dark)');
}

function readStoredMode(): ThemeMode {
  try {
    const parsed = themeSchema.safeParse(window.localStorage.getItem(STORAGE_KEY));
    return parsed.success ? parsed.data : DEFAULT_MODE;
  } catch {
    return DEFAULT_MODE;
  }
}

function writeStoredMode(mode: ThemeMode): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Storage can be unavailable (private mode); the server setting remains the source of truth.
  }
}

function paint(resolved: ResolvedTheme): void {
  document.documentElement.setAttribute('data-theme', resolved);
}

function initialState(): ThemeState {
  if (typeof window === 'undefined') {
    return { mode: DEFAULT_MODE, resolved: 'dark', syncError: null };
  }
  const mode = readStoredMode();
  const resolved = resolveTheme(mode, systemQuery()?.matches ?? true);
  paint(resolved);
  return { mode, resolved, syncError: null };
}

let state: ThemeState = initialState();
let localRevision = 0;
const listeners = new Set<() => void>();

function commit(next: ThemeState): void {
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

function applyMode(mode: ThemeMode): ThemeState {
  const resolved = resolveTheme(mode, systemQuery()?.matches ?? true);
  paint(resolved);
  writeStoredMode(mode);
  return { mode, resolved, syncError: state.syncError };
}

systemQuery()?.addEventListener('change', () => {
  if (state.mode === 'system') {
    commit(applyMode('system'));
  }
});

export function getThemeState(): ThemeState {
  return state;
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Applies the mode immediately, then persists it through PATCH /api/v1/settings.
 * A failed save keeps the local choice and records `syncError`; it never rejects.
 */
export async function setThemeMode(mode: ThemeMode): Promise<void> {
  localRevision += 1;
  const revision = localRevision;
  commit(applyMode(mode));
  try {
    await api.settings.update({ theme: mode });
    if (revision === localRevision) {
      commit({ ...state, syncError: null });
    }
  } catch (error: unknown) {
    if (revision === localRevision) {
      commit({ ...state, syncError: errorMessage(error) });
    }
  }
}

/**
 * Adopts the server-side theme once at startup unless the user already changed it locally.
 */
export async function hydrateTheme(signal?: AbortSignal): Promise<void> {
  const revision = localRevision;
  try {
    const settings = await api.settings.get({ signal });
    if (revision !== localRevision) return;
    commit({ ...applyMode(settings.theme), syncError: null });
  } catch (error: unknown) {
    if (isAbortError(error) || revision !== localRevision) return;
    commit({ ...state, syncError: errorMessage(error) });
  }
}

export function useTheme(): ThemeState & { readonly setMode: (mode: ThemeMode) => Promise<void> } {
  const snapshot = useSyncExternalStore(subscribeTheme, getThemeState, getThemeState);
  return { ...snapshot, setMode: setThemeMode };
}
