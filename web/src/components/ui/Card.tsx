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
  children?: ReactNode;
}

export function StatCard({ label, amount, tone = 'neutral', signed = false, children, className, ref, ...rest }: StatCardProps) {
  return (
    <div
      ref={ref}
      className={cx('rounded-card border-2 border-line bg-surface px-3.5 py-2.5', className)}
      {...rest}
    >
      <div className="text-[11px] font-bold text-ink-muted">{label}</div>
      <div className="mt-1">
        {children ?? (amount === undefined ? null : <AmountText amount={amount} tone={tone} signed={signed} size="kpi" />)}
      </div>
    </div>
  );
}
