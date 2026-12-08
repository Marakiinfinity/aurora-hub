/**
 * Reordering a list by dragging its rows' grips: the row follows the pointer and the list reorders as it
 * passes another row's middle, so the order is seen while dragging. Pointer events, so a mouse, a pen and a
 * finger all work; the rows' up and down buttons stay, for the keyboard.
 */
import { IconGripVertical } from '@tabler/icons-react';
import { type PointerEvent, useRef, useState } from 'react';

/** `items` moved from one place to another: what a list's onMove gives back. */
export function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [x] = next.splice(from, 1);
  next.splice(to, 0, x as T);
  return next;
}

/**
 * The props of a list's rows and grips. `count`: the rows; `onMove`: one row moved, from and to its index.
 * The rows must be keyed by their item, not their index, so the grip held stays the same element.
 */
export function useDragOrder(count: number, onMove: (from: number, to: number) => void) {
  const rows = useRef<(HTMLElement | null)[]>([]);
  // The index held, in a ref too: two moves can come before the next render.
  const held = useRef<number | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const hold = (i: number | null) => {
    held.current = i;
    setDragging(i);
  };
  const row = (i: number) => ({
    ref: (el: HTMLElement | null) => {
      rows.current[i] = el;
    },
    'data-dragging': dragging === i ? '' : undefined,
  });
  const grip = (i: number) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      hold(i);
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const from = held.current;
      if (from === null) return;
      let to = from;
      for (let j = 0; j < count; j++) {
        const r = rows.current[j]?.getBoundingClientRect();
        if (!r) continue;
        const mid = r.top + r.height / 2;
        if (j < from && e.clientY < mid) to = Math.min(to, j);
        if (j > from && e.clientY > mid) to = Math.max(to, j);
      }
      if (to !== from) {
        onMove(from, to);
        hold(to);
      }
    },
    onPointerUp: () => hold(null),
    onPointerCancel: () => hold(null),
  });
  return { row, grip, dragging };
}

/** A row's grip. Hidden from screen readers: the row's up and down buttons do the same. */
export function Grip(props: ReturnType<ReturnType<typeof useDragOrder>['grip']>) {
  return (
    <span className="drag-grip" title="Drag to reorder" aria-hidden {...props}>
      <IconGripVertical size={15} />
    </span>
  );
}
