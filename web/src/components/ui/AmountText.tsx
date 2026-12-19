import type { ComponentProps } from 'react';
import { cx } from '../../lib/cx';
import { deltaTone, formatDelta, formatRupiah } from '../../lib/format';

export type AmountTone = 'auto' | 'income' | 'expense' | 'available' | 'warning' | 'transfer' | 'neutral' | 'muted';
export type AmountSize = 'row' | 'kpi' | 'kpi-compact' | 'display';

const TONE_CLASS: Record<Exclude<AmountTone, 'auto'>, string> = {
  income: 'text-income',
  expense: 'text-expense',
  available: 'text-available',
  warning: 'text-warning',
  transfer: 'text-transfer',
  neutral: 'text-ink',
  muted: 'text-ink-muted',
};

const SIZE_CLASS: Record<AmountSize, string> = {
  row: 'text-[13px] font-medium',
  kpi: 'text-[14px] font-semibold sm:text-base',
  'kpi-compact': 'text-[12px] font-semibold tracking-[-0.04em] sm:text-sm sm:tracking-normal md:text-base',
  display: 'text-[22px] font-semibold',
};

export interface AmountTextProps extends Omit<ComponentProps<'span'>, 'children'> {
  /** Integer Rupiah. */
  amount: number;
  /** `auto` colors by sign: positive income, negative expense, zero neutral. */
  tone?: AmountTone;
  /** Prefix `+` or `-` instead of showing only negatives. */
  signed?: boolean;
  /** Drop the `Rp` prefix. */
  bare?: boolean;
  size?: AmountSize;
}

export function AmountText({
  amount,
  tone = 'neutral',
  signed = false,
  bare = false,
  size = 'row',
  className,
  ref,
  ...rest
}: AmountTextProps) {
  const resolvedTone = tone === 'auto' ? deltaTone(amount) : tone;
  const text = signed ? formatDelta(amount, { withPrefix: !bare }) : formatRupiah(amount, { withPrefix: !bare });
  return (
    <span
      ref={ref}
      className={cx('font-mono tabular-nums whitespace-nowrap', SIZE_CLASS[size], TONE_CLASS[resolvedTone], className)}
      {...rest}
    >
      {text}
    </span>
  );
}
