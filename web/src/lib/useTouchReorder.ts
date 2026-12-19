import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent, RefObject } from 'react';

export interface ReorderItemRect {
  readonly index: number;
  readonly top: number;
  readonly bottom: number;
}

/**
 * Returns a new array with the item at `fromIndex` moved to `toIndex`, or a shallow copy if out of bounds.
 */
export function reorderArray<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  if (moved === undefined) return [...items];
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * Resolves which vertical item index corresponds to `clientY` by minimal distance to each item's `[top, bottom]` interval.
 */
export function resolveReorderTargetIndex(clientY: number, rects: readonly ReorderItemRect[]): number | null {
  if (rects.length === 0) return null;
  let bestIndex: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const rect of rects) {
    const distance =
      clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = rect.index;
      if (distance === 0) break;
    }
  }
  return bestIndex;
}

export interface UseTouchReorderOptions {
  readonly itemCount: number;
  readonly disabled?: boolean;
  readonly onReorder: (fromIndex: number, toIndex: number) => void;
}

export interface TouchReorderHandleProps {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly style: CSSProperties;
}

export interface TouchReorderItemProps {
  readonly 'data-reorder-list': string;
  readonly 'data-reorder-index': number;
  readonly 'data-dragging'?: 'true';
  readonly 'data-drop-target'?: 'true';
}

export interface UseTouchReorderResult<T extends HTMLElement = HTMLElement> {
  readonly containerRef: RefObject<T | null>;
  readonly draggingIndex: number | null;
  readonly overIndex: number | null;
  readonly isDragging: boolean;
  readonly getHandleProps: (index: number) => TouchReorderHandleProps;
  readonly getItemProps: (index: number) => TouchReorderItemProps;
}

interface ActiveDragState {
  pointerId: number;
  fromIndex: number;
  overIndex: number;
}

const HANDLE_STYLE: CSSProperties = { touchAction: 'none' };

function trySetPointerCapture(target: HTMLElement, pointerId: number): boolean {
  const fn = (target as { setPointerCapture?: (id: number) => void }).setPointerCapture;
  if (typeof fn !== 'function') return false;
  try {
    fn.call(target, pointerId);
    return true;
  } catch {
    return false;
  }
}

function tryReleasePointerCapture(target: HTMLElement, pointerId: number): void {
  const hasFn = (target as { hasPointerCapture?: (id: number) => boolean }).hasPointerCapture;
  const releaseFn = (target as { releasePointerCapture?: (id: number) => void }).releasePointerCapture;
  if (typeof releaseFn !== 'function') return;
  try {
    if (typeof hasFn !== 'function' || hasFn.call(target, pointerId)) {
      releaseFn.call(target, pointerId);
    }
  } catch {
    // Ignore already-released capture.
  }
}

/**
 * Pointer-Events drag-reorder hook compatible with Android/iOS touchscreens and desktop mouse.
 * Attach `containerRef` to the list container, `getItemProps(index)` to each item, and `getHandleProps(index)` to each drag handle.
 */
export function useTouchReorder<T extends HTMLElement = HTMLElement>({
  itemCount,
  disabled = false,
  onReorder,
}: UseTouchReorderOptions): UseTouchReorderResult<T> {
  const listId = useId();
  const containerRef = useRef<T | null>(null);
  const activeRef = useRef<ActiveDragState | null>(null);
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  const cleanupWindowRef = useRef<(() => void) | null>(null);

  const detachWindowListeners = useCallback(() => {
    cleanupWindowRef.current?.();
    cleanupWindowRef.current = null;
  }, []);

  const resetDrag = useCallback(() => {
    detachWindowListeners();
    activeRef.current = null;
    setDraggingIndex(null);
    setOverIndex(null);
  }, [detachWindowListeners]);

  useEffect(() => {
    if (disabled && activeRef.current !== null) {
      resetDrag();
    }
  }, [disabled, resetDrag]);

  useEffect(() => {
    return () => {
      detachWindowListeners();
      activeRef.current = null;
    };
  }, [detachWindowListeners]);

  const readItemRects = useCallback((): ReorderItemRect[] => {
    const container = containerRef.current;
    if (container === null) return [];
    const nodes = container.querySelectorAll<HTMLElement>('[data-reorder-index]');
    const rects: ReorderItemRect[] = [];
    for (const node of nodes) {
      if (node.dataset.reorderList !== listId) continue;
      const rawIndex = node.dataset.reorderIndex;
      if (rawIndex === undefined) continue;
      const parsedIndex = Number.parseInt(rawIndex, 10);
      if (!Number.isInteger(parsedIndex) || parsedIndex < 0 || parsedIndex >= itemCount) continue;
      const domRect = node.getBoundingClientRect();
      rects.push({ index: parsedIndex, top: domRect.top, bottom: domRect.bottom });
    }
    return rects;
  }, [itemCount, listId]);

  const getHandleProps = useCallback(
    (index: number): TouchReorderHandleProps => ({
      style: HANDLE_STYLE,
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        if (disabled || itemCount < 2) return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (activeRef.current !== null) return;

        event.preventDefault();
        event.stopPropagation();
        const captured = trySetPointerCapture(event.currentTarget, event.pointerId);

        activeRef.current = {
          pointerId: event.pointerId,
          fromIndex: index,
          overIndex: index,
        };
        setDraggingIndex(index);
        setOverIndex(index);

        if (!captured && typeof window !== 'undefined') {
          const onWinMove = (winEvent: PointerEvent): void => {
            const active = activeRef.current;
            if (active === null || active.pointerId !== winEvent.pointerId) return;
            const rects = readItemRects();
            const targetIndex = resolveReorderTargetIndex(winEvent.clientY, rects);
            if (targetIndex !== null && targetIndex !== active.overIndex) {
              active.overIndex = targetIndex;
              setOverIndex(targetIndex);
            }
          };
          const onWinUp = (winEvent: PointerEvent): void => {
            const active = activeRef.current;
            if (active === null || active.pointerId !== winEvent.pointerId) return;
            const { fromIndex, overIndex: targetIndex } = active;
            resetDrag();
            if (fromIndex !== targetIndex) {
              onReorderRef.current(fromIndex, targetIndex);
            }
          };
          const onWinCancel = (winEvent: PointerEvent): void => {
            const active = activeRef.current;
            if (active === null || active.pointerId !== winEvent.pointerId) return;
            resetDrag();
          };
          window.addEventListener('pointermove', onWinMove);
          window.addEventListener('pointerup', onWinUp);
          window.addEventListener('pointercancel', onWinCancel);
          cleanupWindowRef.current = () => {
            window.removeEventListener('pointermove', onWinMove);
            window.removeEventListener('pointerup', onWinUp);
            window.removeEventListener('pointercancel', onWinCancel);
          };
        }
      },
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
        const active = activeRef.current;
        if (active === null || active.pointerId !== event.pointerId) return;

        event.preventDefault();
        const rects = readItemRects();
        const targetIndex = resolveReorderTargetIndex(event.clientY, rects);
        if (targetIndex !== null && targetIndex !== active.overIndex) {
          active.overIndex = targetIndex;
          setOverIndex(targetIndex);
        }
      },
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
        const active = activeRef.current;
        if (active === null || active.pointerId !== event.pointerId) return;

        const { fromIndex, overIndex: targetIndex } = active;
        resetDrag();
        tryReleasePointerCapture(event.currentTarget, event.pointerId);

        if (fromIndex !== targetIndex) {
          onReorderRef.current(fromIndex, targetIndex);
        }
      },
      onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => {
        const active = activeRef.current;
        if (active === null || active.pointerId !== event.pointerId) return;

        resetDrag();
        tryReleasePointerCapture(event.currentTarget, event.pointerId);
      },
      onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => {
        const active = activeRef.current;
        if (active === null || active.pointerId !== event.pointerId) return;
        resetDrag();
      },
    }),
    [disabled, itemCount, readItemRects, resetDrag],
  );

  const getItemProps = useCallback(
    (index: number): TouchReorderItemProps => ({
      'data-reorder-list': listId,
      'data-reorder-index': index,
      ...(draggingIndex === index ? { 'data-dragging': 'true' as const } : {}),
      ...(draggingIndex !== null && overIndex === index && draggingIndex !== index
        ? { 'data-drop-target': 'true' as const }
        : {}),
    }),
    [draggingIndex, listId, overIndex],
  );

  return {
    containerRef,
    draggingIndex,
    overIndex,
    isDragging: draggingIndex !== null,
    getHandleProps,
    getItemProps,
  };
}
