import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  caretPositionForAnchor,
  countCaretAnchor,
  formatRupiahInputValue,
  parseRupiahInput,
} from '../src/components/ui/RupiahInput';
import {
  DEFAULT_LONG_PRESS_MS,
  createLongPressController,
  type EventSuppressLike,
} from '../src/lib/useLongPress';
import { reorderArray, resolveReorderTargetIndex, type ReorderItemRect } from '../src/lib/useTouchReorder';

describe('RupiahInput helpers', () => {
  it('strips non-digits and parses positive integers', () => {
    expect(parseRupiahInput('1.500.000', { allowNegative: false, allowEmpty: true })).toEqual({
      value: 1_500_000,
      pendingMinus: false,
    });
    expect(parseRupiahInput('abc12x345', { allowNegative: false, allowEmpty: true })).toEqual({
      value: 12_345,
      pendingMinus: false,
    });
    expect(parseRupiahInput('-500.000', { allowNegative: false, allowEmpty: true })).toEqual({
      value: 500_000,
      pendingMinus: false,
    });
  });

  it('supports leading minus only when allowNegative is enabled', () => {
    expect(parseRupiahInput('-', { allowNegative: true, allowEmpty: true })).toEqual({
      value: null,
      pendingMinus: true,
    });
    expect(parseRupiahInput('-500.000', { allowNegative: true, allowEmpty: true })).toEqual({
      value: -500_000,
      pendingMinus: false,
    });
    expect(parseRupiahInput('-', { allowNegative: false, allowEmpty: true })).toEqual({
      value: null,
      pendingMinus: false,
    });
  });

  it('respects allowEmpty when cleared and formats display values with dot grouping', () => {
    expect(parseRupiahInput('', { allowNegative: false, allowEmpty: true })).toEqual({
      value: null,
      pendingMinus: false,
    });
    expect(parseRupiahInput('', { allowNegative: false, allowEmpty: false })).toEqual({
      value: 0,
      pendingMinus: false,
    });

    expect(formatRupiahInputValue(null, false)).toBe('');
    expect(formatRupiahInputValue(null, true)).toBe('-');
    expect(formatRupiahInputValue(0, false)).toBe('0');
    expect(formatRupiahInputValue(1_500_000, false)).toBe('1.500.000');
    expect(formatRupiahInputValue(-750_000, false)).toBe('-750.000');
  });

  it('caps digits to safe integer bounds', () => {
    const parsed = parseRupiahInput('99999999999999999999', { allowNegative: false, allowEmpty: true });
    expect(parsed.value).toBe(999_999_999_999_999);
    expect(Number.isSafeInteger(parsed.value)).toBe(true);
  });

  it('preserves caret after typed digits even when parent injects a leading minus sign', () => {
    const simulateArmedNegativeTyping = (digitsToType: string): { value: number | null; display: string } => {
      let value: number | null = null;
      let negativeArmed = true;
      let display = '';
      let caret = 0;

      for (const ch of digitsToType) {
        const raw = `${display.slice(0, caret)}${ch}${display.slice(caret)}`;
        const rawCaret = caret + 1;
        const anchor = countCaretAnchor(raw, rawCaret, true);
        const parsed = parseRupiahInput(raw, { allowNegative: true, allowEmpty: true });
        if (parsed.value !== null && parsed.value > 0 && negativeArmed && (value ?? 0) === 0) {
          value = -parsed.value;
        } else {
          if (parsed.value !== null && parsed.value !== 0) {
            negativeArmed = parsed.value < 0;
          }
          value = parsed.value;
        }
        display = formatRupiahInputValue(value, parsed.pendingMinus && (value === null || value === 0));
        caret = caretPositionForAnchor(display, anchor);
      }
      return { value, display };
    };

    expect(simulateArmedNegativeTyping('1500000')).toEqual({ value: -1_500_000, display: '-1.500.000' });
    expect(simulateArmedNegativeTyping('500')).toEqual({ value: -500, display: '-500' });
    expect(caretPositionForAnchor('-', countCaretAnchor('-', 1, true))).toBe(1);
    expect(caretPositionForAnchor('-1.500', countCaretAnchor('-1.500', 0, true))).toBe(0);
  });
});

describe('useTouchReorder helpers', () => {
  it('reorders arrays immutably and guards out-of-bounds indices', () => {
    const source = ['a', 'b', 'c', 'd'];
    expect(reorderArray(source, 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(reorderArray(source, 3, 1)).toEqual(['a', 'd', 'b', 'c']);
    expect(reorderArray(source, 1, 1)).toEqual(['a', 'b', 'c', 'd']);
    expect(reorderArray(source, -1, 2)).toEqual(['a', 'b', 'c', 'd']);
    expect(reorderArray(source, 0, 99)).toEqual(['a', 'b', 'c', 'd']);
    expect(source).toEqual(['a', 'b', 'c', 'd']);
  });

  it('resolves target index accurately across variable-height items, gaps, and outer bounds', () => {
    const rects: ReorderItemRect[] = [
      { index: 0, top: 0, bottom: 120 },
      { index: 1, top: 128, bottom: 178 },
      { index: 2, top: 186, bottom: 246 },
    ];
    expect(resolveReorderTargetIndex(-20, rects)).toBe(0);
    expect(resolveReorderTargetIndex(100, rects)).toBe(0);
    expect(resolveReorderTargetIndex(122, rects)).toBe(0);
    expect(resolveReorderTargetIndex(126, rects)).toBe(1);
    expect(resolveReorderTargetIndex(150, rects)).toBe(1);
    expect(resolveReorderTargetIndex(210, rects)).toBe(2);
    expect(resolveReorderTargetIndex(400, rects)).toBe(2);
    expect(resolveReorderTargetIndex(50, [])).toBeNull();
  });
});

describe('createLongPressController', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function makeClickEvent(): {
    readonly event: EventSuppressLike;
    readonly prevented: () => boolean;
    readonly stopped: () => boolean;
  } {
    let isPrevented = false;
    let isStopped = false;
    return {
      event: {
        preventDefault: () => {
          isPrevented = true;
        },
        stopPropagation: () => {
          isStopped = true;
        },
      },
      prevented: () => isPrevented,
      stopped: () => isStopped,
    };
  }

  it('fires after threshold and suppresses only the single trailing click', () => {
    vi.useFakeTimers();
    const controller = createLongPressController();
    const onTrigger = vi.fn();

    controller.start({ pointerId: 1, pointerType: 'touch', button: 0, clientX: 50, clientY: 100 }, onTrigger);
    vi.advanceTimersByTime(DEFAULT_LONG_PRESS_MS - 1);
    expect(onTrigger).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    const trailingClick = makeClickEvent();
    expect(controller.handleClickCapture(trailingClick.event)).toBe(true);
    expect(trailingClick.prevented()).toBe(true);
    expect(trailingClick.stopped()).toBe(true);

    const nextClick = makeClickEvent();
    expect(controller.handleClickCapture(nextClick.event)).toBe(false);
    expect(nextClick.prevented()).toBe(false);
  });

  it('cancels when pointer moves more than 10px (vertical scroll) but tolerates small jitter', () => {
    vi.useFakeTimers();
    const controller = createLongPressController();
    const onTrigger = vi.fn();

    controller.start({ pointerId: 2, pointerType: 'touch', button: 0, clientX: 40, clientY: 100 }, onTrigger);
    controller.move({ pointerId: 2, clientX: 46, clientY: 106 }); // ~8.5px <= 10px
    vi.advanceTimersByTime(DEFAULT_LONG_PRESS_MS);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    onTrigger.mockClear();
    controller.start({ pointerId: 3, pointerType: 'touch', button: 0, clientX: 40, clientY: 100 }, onTrigger);
    controller.move({ pointerId: 3, clientX: 40, clientY: 112 }); // 12px > 10px
    vi.advanceTimersByTime(DEFAULT_LONG_PRESS_MS + 100);
    expect(onTrigger).not.toHaveBeenCalled();
  });

  it('cancels on early pointer release and ignores right-clicks or disabled state', () => {
    vi.useFakeTimers();
    const controller = createLongPressController();
    const onTrigger = vi.fn();

    controller.start({ pointerId: 4, pointerType: 'touch', button: 0, clientX: 10, clientY: 10 }, onTrigger);
    vi.advanceTimersByTime(200);
    controller.end(4);
    vi.advanceTimersByTime(DEFAULT_LONG_PRESS_MS);
    expect(onTrigger).not.toHaveBeenCalled();

    controller.start({ pointerId: 5, pointerType: 'mouse', button: 2, clientX: 10, clientY: 10 }, onTrigger);
    vi.advanceTimersByTime(DEFAULT_LONG_PRESS_MS);
    expect(onTrigger).not.toHaveBeenCalled();

    controller.updateOptions({ disabled: true });
    controller.start({ pointerId: 6, pointerType: 'touch', button: 0, clientX: 10, clientY: 10 }, onTrigger);
    vi.advanceTimersByTime(DEFAULT_LONG_PRESS_MS);
    expect(onTrigger).not.toHaveBeenCalled();
  });
});
