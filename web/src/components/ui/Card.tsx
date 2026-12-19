import type { ComponentProps, ReactNode } from 'react';
import { cx } from '../../lib/cx';
import { AmountText, type AmountTone } from './AmountText';

export interface CardProps extends ComponentProps<'div'> {
  /** Removes the default inner padding for edge-to-edge content such as lists. */
  flush?: boolean;
}

export function Card({ flush = false, className, ref, ...rest }: CardProps) {
  return (
    <div
      ref={ref}
      className={cx('rounded-card border-2 border-line bg-surface text-ink', !flush && 'p-3.5', className)}
      {...rest}
    />
  );
}

export interface StatCardProps extends Omit<ComponentProps<'div'>, 'children'> {
  label: string;
  /** Integer Rupiah shown in the KPI style. Ignored when `children` is given. */
  amount?: number;
  tone?: AmountTone;
  signed?: boolean;
  /** Tighter padding and responsive KPI typography for dense 3-column mobile strips. */
  compact?: boolean;
  children?: ReactNode;
}

export function StatCard({
  label,
  amount,
  tone = 'neutral',
  signed = false,
  compact = false,
  children,
  className,
  ref,
  ...rest
}: StatCardProps) {
  return (
    <div
      ref={ref}
      className={cx(
        'min-w-0 overflow-hidden rounded-card border-2 border-line bg-surface',
        compact ? 'px-2.5 py-2 sm:px-3 sm:py-2.5' : 'px-3.5 py-2.5',
        className,
      )}
      {...rest}
    >
      <div
        className={cx(
          'truncate font-bold text-ink-muted',
          compact ? 'text-[10px] sm:text-[11px]' : 'text-[11px]',
        )}
      >
        {label}
      </div>
      <div className="mt-1 min-w-0">
        {children ??
          (amount === undefined ? null : (
            <AmountText
              amount={amount}
              tone={tone}
              signed={signed}
              size={compact ? 'kpi-compact' : 'kpi'}
              className="block max-w-full truncate"
            />
          ))}
      </div>
    </div>
  );
}
