export interface HistoryWindowLike {
  readonly history: {
    readonly state: unknown;
    pushState: (data: unknown, unused: string, url?: string | URL | null) => void;
    replaceState: (data: unknown, unused: string, url?: string | URL | null) => void;
    back: () => void;
  };
  addEventListener: (type: 'popstate', listener: () => void) => void;
  removeEventListener: (type: 'popstate', listener: () => void) => void;
}

export interface ModalHistoryManager {
  readonly push: (onBack: () => void) => () => void;
  readonly cancelPendingUnwind: () => void;
}

interface ModalStackEntry {
  readonly id: number;
  readonly onBack: () => void;
}

interface ModalStateToken {
  readonly nonce: string;
  readonly id: number;
}

const MODAL_STATE_KEY = '__granaryModal';
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cloneSafeState(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    if (!BLOCKED_KEYS.has(key)) {
      out[key] = raw[key];
    }
  }
  return out;
}

function readModalToken(state: unknown, expectedNonce: string): number | null {
  if (!isPlainObject(state) || !Object.hasOwn(state, MODAL_STATE_KEY)) return null;
  const token = state[MODAL_STATE_KEY];
  if (!isPlainObject(token)) return null;
  const nonce = token['nonce'];
  const id = token['id'];
  if (nonce !== expectedNonce || typeof id !== 'number' || !Number.isSafeInteger(id)) {
    return null;
  }
  return id;
}

function createSessionNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${String(Date.now())}-${String(Math.random()).slice(2)}`;
}

export function createModalHistoryManager(win: HistoryWindowLike): ModalHistoryManager {
  const sessionNonce = createSessionNonce();
  const stack: ModalStackEntry[] = [];
  let nextId = 1;
  let listenerAttached = false;
  let ignorePopCount = 0;
  let pendingUnwindId: number | null = null;
  let pendingUnwindTimer: ReturnType<typeof setTimeout> | null = null;

  const detachIfIdle = (): void => {
    if (
      listenerAttached &&
      stack.length === 0 &&
      ignorePopCount === 0 &&
      pendingUnwindTimer === null
    ) {
      win.removeEventListener('popstate', handlePopState);
      listenerAttached = false;
    }
  };

  const cancelPendingUnwind = (): void => {
    if (pendingUnwindTimer !== null) {
      clearTimeout(pendingUnwindTimer);
      pendingUnwindTimer = null;
    }
    pendingUnwindId = null;
    detachIfIdle();
  };

  const handlePopState = (): void => {
    if (ignorePopCount > 0) {
      ignorePopCount -= 1;
      detachIfIdle();
      return;
    }
    const top = stack.pop();
    if (top !== undefined) {
      try {
        top.onBack();
      } finally {
        detachIfIdle();
      }
      return;
    }
    detachIfIdle();
  };

  const attachListener = (): void => {
    if (!listenerAttached) {
      win.addEventListener('popstate', handlePopState);
      listenerAttached = true;
    }
  };

  const push = (onBack: () => void): (() => void) => {
    const id = nextId;
    nextId += 1;

    const token: ModalStateToken = { nonce: sessionNonce, id };
    const nextState = { ...cloneSafeState(win.history.state), [MODAL_STATE_KEY]: token };

    const coalescing =
      pendingUnwindTimer !== null &&
      pendingUnwindId !== null &&
      readModalToken(win.history.state, sessionNonce) === pendingUnwindId;

    if (coalescing && pendingUnwindTimer !== null) {
      clearTimeout(pendingUnwindTimer);
      pendingUnwindTimer = null;
      pendingUnwindId = null;
    }

    try {
      if (coalescing) {
        win.history.replaceState(nextState, '');
      } else {
        win.history.pushState(nextState, '');
      }
    } catch {
      detachIfIdle();
      return () => {};
    }

    attachListener();
    stack.push({ id, onBack });

    let released = false;
    return () => {
      if (released) return;
      released = true;

      const idx = stack.findIndex((entry) => entry.id === id);
      if (idx !== -1) {
        stack.splice(idx, 1);
        if (readModalToken(win.history.state, sessionNonce) === id) {
          if (pendingUnwindTimer !== null) {
            clearTimeout(pendingUnwindTimer);
          }
          pendingUnwindId = id;
          pendingUnwindTimer = setTimeout(() => {
            const targetId = pendingUnwindId;
            pendingUnwindTimer = null;
            pendingUnwindId = null;
            if (targetId !== null && readModalToken(win.history.state, sessionNonce) === targetId) {
              ignorePopCount += 1;
              win.history.back();
            } else {
              detachIfIdle();
            }
          }, 0);
          return;
        }
      }
      detachIfIdle();
    };
  };

  return { push, cancelPendingUnwind };
}

let defaultManager: ModalHistoryManager | null = null;

function getDefaultManager(): ModalHistoryManager | null {
  if (typeof window === 'undefined') return null;
  if (defaultManager === null) {
    defaultManager = createModalHistoryManager(window);
  }
  return defaultManager;
}

export function pushModalHistory(onBack: () => void): () => void {
  const manager = getDefaultManager();
  if (manager === null) {
    return () => {};
  }
  return manager.push(onBack);
}

export function cancelPendingModalUnwind(): void {
  getDefaultManager()?.cancelPendingUnwind();
}
