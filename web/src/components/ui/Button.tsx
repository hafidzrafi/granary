import type { ComponentProps } from 'react';
import { cx } from '../../lib/cx';

export type ButtonVariant = 'solid' | 'outline' | 'ghost';
export type ButtonTone = 'available' | 'income' | 'expense' | 'transfer' | 'warning' | 'neutral';
export type ButtonSize = 'md' | 'sm' | 'icon';

const SOLID_TONE: Record<ButtonTone, string> = {
  available: 'bg-fill-available text-ribbon-ink border-keyline',
  income: 'bg-fill-income text-ribbon-ink border-keyline',
  expense: 'bg-fill-expense text-ribbon-ink border-keyline',
  transfer: 'bg-fill-transfer text-ribbon-ink border-keyline',
  warning: 'bg-fill-warning text-ribbon-ink border-keyline',
  neutral: 'bg-elevated text-ink border-line-strong',
};

const OUTLINE_TONE: Record<ButtonTone, string> = {
  available: 'text-available border-line-strong hover:border-available',
  income: 'text-income border-line-strong hover:border-income',
  expense: 'text-expense border-line-strong hover:border-expense',
  transfer: 'text-transfer border-line-strong hover:border-transfer',
  warning: 'text-warning border-line-strong hover:border-warning',
  neutral: 'text-ink border-line-strong hover:border-keyline',
};

const SIZE_CLASS: Record<ButtonSize, string> = {
  md: 'min-h-11 px-4 text-sm',
  sm: 'min-h-11 px-3 text-[13px] md:min-h-9',
  icon: 'size-11 p-0 md:size-9',
};

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: ButtonVariant;
  tone?: ButtonTone;
  size?: ButtonSize;
}

export function Button({
  variant = 'outline',
  tone = 'neutral',
  size = 'md',
  type = 'button',
  className,
  ref,
  ...rest
}: ButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(
        'inline-flex cursor-pointer items-center justify-center gap-2 rounded-control border-[1.5px] font-display font-semibold',
        'transition-[border-color,background-color,transform] duration-120 ease-out active:scale-[0.97]',
        'disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100',
        SIZE_CLASS[size],
        variant === 'solid' && SOLID_TONE[tone],
        variant === 'outline' && cx('bg-transparent', OUTLINE_TONE[tone]),
        variant === 'ghost' && 'border-transparent bg-transparent text-ink-muted hover:bg-elevated hover:text-ink',
        className,
      )}
      {...rest}
    />
  );
}
