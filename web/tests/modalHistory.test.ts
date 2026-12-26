import { describe, expect, it, vi } from 'vitest';
import { createModalHistoryManager, type HistoryWindowLike } from '../src/lib/modalHistory';

function createAsyncFakeWindow(): {
  readonly win: HistoryWindowLike;
  readonly triggerBrowserBack: () => Promise<void>;
  readonly flushTimers: () => Promise<void>;
  readonly historyLength: () => number;
  readonly listenerCount: () => number;
  readonly currentState: () => unknown;
} {
  const stack: unknown[] = [null];
  let index = 0;
  const listeners = new Set<() => void>();
  const pendingBackTasks: (() => void)[] = [];

  const dispatchPopState = (): void => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const win: HistoryWindowLike = {
    history: {
      get state(): unknown {
        return stack[index] ?? null;
      },
      pushState(data: unknown): void {
        stack.splice(index + 1);
        stack.push(data);
        index = stack.length - 1;
      },
      replaceState(data: unknown): void {
        stack[index] = data;
      },
      back(): void {
        // Simulate real browser asynchronous history.back() task dispatch
        pendingBackTasks.push(() => {
          if (index <= 0) return;
          index -= 1;
          dispatchPopState();
        });
      },
    },
    addEventListener(_type, listener): void {
      listeners.add(listener);
    },
    removeEventListener(_type, listener): void {
      listeners.delete(listener);
    },
  };

  const flushTimers = async (): Promise<void> => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    while (pendingBackTasks.length > 0) {
      const task = pendingBackTasks.shift();
      task?.();
    }
  };

  const triggerBrowserBack = async (): Promise<void> => {
    win.history.back();
    await flushTimers();
  };

  return {
    win,
    triggerBrowserBack,
    flushTimers,
    historyLength: () => index + 1,
    listenerCount: () => listeners.size,
    currentState: () => stack[index] ?? null,
  };
}

describe('createModalHistoryManager', () => {
  it('closes a single open modal when popstate fires and detaches listener', async () => {
    const fake = createAsyncFakeWindow();
    const manager = createModalHistoryManager(fake.win);
    const onBack = vi.fn();

    const release = manager.push(onBack);
    expect(fake.historyLength()).toBe(2);
    expect(fake.listenerCount()).toBe(1);

    await fake.triggerBrowserBack();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(fake.historyLength()).toBe(1);
    expect(fake.listenerCount()).toBe(0);

    release();
    release(); // idempotent
    await fake.flushTimers();
    expect(fake.historyLength()).toBe(1);
    expect(fake.listenerCount()).toBe(0);
  });

  it('closes only the topmost modal in LIFO order when nested modals are open', async () => {
    const fake = createAsyncFakeWindow();
    const manager = createModalHistoryManager(fake.win);
    const onBackOuter = vi.fn();
    const onBackInner = vi.fn();

    const releaseOuter = manager.push(onBackOuter);
    const releaseInner = manager.push(onBackInner);
    expect(fake.historyLength()).toBe(3);

    await fake.triggerBrowserBack();
    expect(onBackInner).toHaveBeenCalledTimes(1);
    expect(onBackOuter).not.toHaveBeenCalled();
    releaseInner();
    await fake.flushTimers();
    expect(fake.historyLength()).toBe(2);

    await fake.triggerBrowserBack();
    expect(onBackOuter).toHaveBeenCalledTimes(1);
    releaseOuter();
    await fake.flushTimers();
    expect(fake.historyLength()).toBe(1);
    expect(fake.listenerCount()).toBe(0);
  });

  it('coalesces close + immediate reopen (EntryPanel auto-advance / StrictMode) via replaceState without desync', async () => {
    const fake = createAsyncFakeWindow();
    const manager = createModalHistoryManager(fake.win);
    const onBackOuter = vi.fn();
    const onBackKeypad = vi.fn();
    const onBackCategory = vi.fn();

    const releaseOuter = manager.push(onBackOuter);
    const releaseKeypad = manager.push(onBackKeypad);
    expect(fake.historyLength()).toBe(3);

    // Same-tick swap: AmountKeypadSheet closes and CategoryPicker opens immediately
    releaseKeypad();
    const releaseCategory = manager.push(onBackCategory);
    await fake.flushTimers();

    // History length stays 3 (coalesced in-place via replaceState, no leaked entries)
    expect(fake.historyLength()).toBe(3);
    expect(onBackKeypad).not.toHaveBeenCalled();
    expect(onBackCategory).not.toHaveBeenCalled();

    // Programmatic close of CategoryPicker then Outer unwinds cleanly back to 1
    releaseCategory();
    await fake.flushTimers();
    expect(fake.historyLength()).toBe(2);

    releaseOuter();
    await fake.flushTimers();
    expect(fake.historyLength()).toBe(1);
    expect(fake.listenerCount()).toBe(0);
  });

  it('cancels pending unwind when tab navigation occurs immediately after programmatic close', async () => {
    const fake = createAsyncFakeWindow();
    const manager = createModalHistoryManager(fake.win);
    const onBack = vi.fn();

    const release = manager.push(onBack);
    release();
    // Simulate App.tsx navigating to another tab in the same tick
    manager.cancelPendingUnwind();
    fake.win.history.pushState(null, '', '/budget');
    await fake.flushTimers();

    expect(fake.historyLength()).toBe(3);
    expect(onBack).not.toHaveBeenCalled();
    expect(fake.listenerCount()).toBe(0);
  });

  it('detaches listener even if onBack throws', async () => {
    const fake = createAsyncFakeWindow();
    const manager = createModalHistoryManager(fake.win);

    manager.push(() => {
      throw new Error('boom');
    });

    await expect(fake.triggerBrowserBack()).rejects.toThrow('boom');
    expect(fake.listenerCount()).toBe(0);
  });
});
