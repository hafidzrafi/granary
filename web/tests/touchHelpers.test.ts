import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLongPressController } from '../src/lib/useLongPress';
import { reorderArray, resolveReorderTargetIndex } from '../src/lib/useTouchReorder';

describe('useLongPress & useTouchReorder pure controllers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('triggers long-press after delay and cancels if pointer moves beyond tolerance', () => {
    const controller = createLongPressController({ delayMs: 450, moveTolerancePx: 10 });
    const onTrigger = vi.fn();

    controller.start(
      { pointerId: 1, pointerType: 'touch', button: 0, clientX: 100, clientY: 100 },
      onTrigger,
    );
    vi.advanceTimersByTime(449);
    expect(onTrigger).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // Move beyond tolerance cancels pending trigger
    const onTrigger2 = vi.fn();
    controller.start(
      { pointerId: 2, pointerType: 'touch', button: 0, clientX: 100, clientY: 100 },
      onTrigger2,
    );
    controller.move({ pointerId: 2, clientX: 100, clientY: 115 });
    vi.advanceTimersByTime(500);
    expect(onTrigger2).not.toHaveBeenCalled();
  });

  it('reorders arrays immutably and resolves nearest vertical target index', () => {
    expect(reorderArray(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(reorderArray(['a', 'b'], -1, 1)).toEqual(['a', 'b']);

    const rects = [
      { index: 0, top: 0, bottom: 48 },
      { index: 1, top: 56, bottom: 104 },
      { index: 2, top: 112, bottom: 160 },
    ];
    expect(resolveReorderTargetIndex(70, rects)).toBe(1);
    expect(resolveReorderTargetIndex(200, rects)).toBe(2);
    expect(resolveReorderTargetIndex(10, [])).toBeNull();
  });
});
