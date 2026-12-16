import type { ComponentProps, ReactNode } from 'react';
import { cx } from '../../lib/cx';
import { ribbonColorFor, ribbonColorVar } from '../../lib/format';

export type RibbonTone = 'income' | 'expense' | 'available' | 'warning' | 'transfer';

const TONE_FILL: Record<RibbonTone, string> = {
  income: 'bg-fill-income',
  expense: 'bg-fill-expense',
  available: 'bg-fill-available',
  warning: 'bg-fill-warning',
  transfer: 'bg-fill-transfer',
};

export interface RibbonBadgeProps extends Omit<ComponentProps<'span'>, 'children'> {
  children: ReactNode;
  /** Semantic fill for Split, Transfer, Off-Budget and Repeat style badges. Wins over the other color props. */
  tone?: RibbonTone;
  /** Stable key (category id) that hashes to a palette slot. */
  colorKey?: string;
  /** User-assigned ribbon name such as `mint`; unknown names fall back to the hashed color. */
  colorName?: string | null;
  /** 0-based palette slot, for callers that already resolved a color. */
  ribbonSlot?: number;
  /** Archived categories and hidden accounts print in grayscale. */
  archived?: boolean;
}

export function RibbonBadge({
  children,
  tone,
  colorKey,
  colorName,
  ribbonSlot,
  archived = false,
  className,
  style,
  ref,
  ...rest
}: RibbonBadgeProps) {
  let background: string | undefined;
  if (tone === undefined) {
    if (ribbonSlot !== undefined) {
      background = ribbonColorVar(ribbonSlot);
    } else {
      background = ribbonColorFor(colorKey ?? (typeof children === 'string' ? children : ''), colorName);
    }
  }
  return (
    <span
      ref={ref}
      className={cx(
        'inline-flex w-fit max-w-full items-center gap-1.5 rounded-full border-[1.5px] border-keyline px-2.5 py-[3px]',
        'text-[11px] leading-4 font-bold whitespace-nowrap text-ribbon-ink',
        tone !== undefined && TONE_FILL[tone],
        archived && 'opacity-65 grayscale',
        className,
      )}
      style={background === undefined ? style : { background, ...style }}
      {...rest}
    >
      <span className="truncate">{children}</span>
    </span>
  );
}
