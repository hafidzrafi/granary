import { useCallback, useEffect, useRef } from 'react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';

export const DEFAULT_LONG_PRESS_MS = 450;
export const DEFAULT_LONG_PRESS_MOVE_TOLERANCE_PX = 10;
const CLICK_SUPPRESSION_WINDOW_MS = 600;

export interface UseLongPressOptions {
  /** Hold duration before firing in milliseconds (default `450`). */
  readonly delayMs?: number;
  /** Maximum pointer travel before cancelling, e.g. during vertical scroll (default `10`). */
  readonly moveTolerancePx?: number;
  readonly disabled?: boolean;
}

export interface LongPressHandlers {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onClickCapture: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
}

export interface PointerLike {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
}

export interface EventSuppressLike {
  preventDefault: () => void;
  stopPropagation: () => void;
}

export interface LongPressController {
  readonly start: (pointer: PointerLike, onTrigger: () => void) => void;
  readonly move: (pointer: Pick<PointerLike, 'pointerId' | 'clientX' | 'clientY'>) => void;
  readonly end: (pointerId: number) => void;
  readonly cancel: () => void;
  readonly handleClickCapture: (event: EventSuppressLike) => boolean;
  readonly handleContextMenu: (event: Pick<EventSuppressLike, 'preventDefault'>) => boolean;
  readonly updateOptions: (options: UseLongPressOptions) => void;
}

/**
 * Pure state machine behind `useLongPressList`, testable without a DOM.
 */
export function createLongPressController(initialOptions: UseLongPressOptions = {}): LongPressController {
  let delayMs = initialOptions.delayMs ?? DEFAULT_LONG_PRESS_MS;
  let moveTolerancePx = initialOptions.moveTolerancePx ?? DEFAULT_LONG_PRESS_MOVE_TOLERANCE_PX;
  let disabled = initialOptions.disabled ?? false;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let activePointerId: number | null = null;
  let activePointerType: string | null = null;
  let startX = 0;
  let startY = 0;
  let suppressClickUntil = 0;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    activePointerId = null;
    activePointerType = null;
  };

  return {
    updateOptions(next: UseLongPressOptions) {
      delayMs = next.delayMs ?? DEFAULT_LONG_PRESS_MS;
      moveTolerancePx = next.moveTolerancePx ?? DEFAULT_LONG_PRESS_MOVE_TOLERANCE_PX;
      disabled = next.disabled ?? false;
      if (disabled) {
        clearTimer();
      }
    },

    start(pointer: PointerLike, onTrigger: () => void) {
      if (disabled) return;
      if (pointer.pointerType === 'mouse' && pointer.button !== 0) return;

      clearTimer();
      activePointerId = pointer.pointerId;
      activePointerType = pointer.pointerType;
      startX = pointer.clientX;
      startY = pointer.clientY;

      timer = setTimeout(() => {
        timer = null;
        activePointerId = null;
        activePointerType = null;
        suppressClickUntil = Date.now() + CLICK_SUPPRESSION_WINDOW_MS;
        onTrigger();
      }, delayMs);
    },

    move(pointer: Pick<PointerLike, 'pointerId' | 'clientX' | 'clientY'>) {
      if (timer === null || activePointerId !== pointer.pointerId) return;
      const dx = pointer.clientX - startX;
      const dy = pointer.clientY - startY;
      if (dx * dx + dy * dy > moveTolerancePx * moveTolerancePx) {
        clearTimer();
      }
    },

    end(pointerId: number) {
      if (activePointerId !== pointerId) return;
      clearTimer();
    },

    cancel() {
      clearTimer();
      suppressClickUntil = 0;
    },

    handleClickCapture(event: EventSuppressLike): boolean {
      if (suppressClickUntil === 0) return false;
      const shouldSuppress = Date.now() <= suppressClickUntil;
      suppressClickUntil = 0;
      if (!shouldSuppress) return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    },

    handleContextMenu(event: Pick<EventSuppressLike, 'preventDefault'>): boolean {
      const activeTouch = timer !== null && activePointerType === 'touch';
      const justTriggered = suppressClickUntil > 0 && Date.now() <= suppressClickUntil;
      if (!activeTouch && !justTriggered) return false;
      event.preventDefault();
      return true;
    },
  };
}

/**
 * List-friendly pointer/touch long-press hook for binding row handlers inside `.map()` without per-row wrapper components.
 */
export function useLongPressList<T>(
  onLongPress: (item: T) => void,
  options: UseLongPressOptions = {},
): { readonly getLongPressProps: (item: T) => LongPressHandlers } {
  const onLongPressRef = useRef(onLongPress);
  onLongPressRef.current = onLongPress;

  const controllerRef = useRef<LongPressController | null>(null);
  controllerRef.current ??= createLongPressController(options);
  controllerRef.current.updateOptions(options);

  useEffect(() => {
    const controller = controllerRef.current;
    return () => {
      controller?.cancel();
    };
  }, []);

  const getLongPressProps = useCallback(
    (item: T): LongPressHandlers => ({
      onPointerDown: (event) => {
        controllerRef.current?.start(event, () => {
          onLongPressRef.current(item);
        });
      },
      onPointerMove: (event) => {
        controllerRef.current?.move(event);
      },
      onPointerUp: (event) => {
        controllerRef.current?.end(event.pointerId);
      },
      onPointerCancel: (event) => {
        controllerRef.current?.end(event.pointerId);
      },
      onPointerLeave: (event) => {
        controllerRef.current?.end(event.pointerId);
      },
      onClickCapture: (event) => {
        controllerRef.current?.handleClickCapture(event);
      },
      onContextMenu: (event) => {
        controllerRef.current?.handleContextMenu(event);
      },
    }),
    [],
  );

  return { getLongPressProps };
}
