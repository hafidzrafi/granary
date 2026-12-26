import { Calculator } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ChangeEvent, FocusEventHandler, KeyboardEventHandler, Ref } from 'react';
import { cx } from '../../lib/cx';
import { formatRupiah } from '../../lib/format';

const MAX_RUPIAH_DIGITS = 15;

export interface ParseRupiahInputOptions {
  readonly allowNegative: boolean;
  readonly allowEmpty: boolean;
}

export interface ParsedRupiahInput {
  readonly value: number | null;
  readonly pendingMinus: boolean;
}

/**
 * Strips non-digit characters (preserving a leading `-` only when `allowNegative` is true)
 * and converts the input into a safe integer Rupiah value.
 */
export function parseRupiahInput(raw: string, options: ParseRupiahInputOptions): ParsedRupiahInput {
  const trimmed = raw.trim();
  const hasLeadingMinus = options.allowNegative && trimmed.startsWith('-');
  const digits = raw.replace(/\D+/g, '').slice(0, MAX_RUPIAH_DIGITS);

  if (digits.length === 0) {
    return {
      value: options.allowEmpty ? null : 0,
      pendingMinus: hasLeadingMinus,
    };
  }

  const magnitude = Number(digits);
  if (!Number.isSafeInteger(magnitude)) {
    return {
      value: options.allowEmpty ? null : 0,
      pendingMinus: false,
    };
  }

  if (magnitude === 0) {
    return {
      value: 0,
      pendingMinus: hasLeadingMinus,
    };
  }

  return {
    value: hasLeadingMinus ? -magnitude : magnitude,
    pendingMinus: false,
  };
}

/**
 * Formats a controlled Rupiah numeric value for display inside `RupiahInput` (without `Rp` prefix).
 */
export function formatRupiahInputValue(value: number | null, pendingMinus: boolean): string {
  if (pendingMinus && (value === null || value === 0)) {
    return '-';
  }
  if (value === null) {
    return '';
  }
  return formatRupiah(value, { withPrefix: false });
}

export interface RupiahCaretAnchor {
  readonly digits: number;
  readonly hadLeadingMinus: boolean;
}

export function countCaretAnchor(text: string, caret: number, allowNegative: boolean): RupiahCaretAnchor {
  const prefix = text.slice(0, Math.max(0, caret));
  let digits = 0;
  let hadLeadingMinus = false;
  for (let i = 0; i < prefix.length; i += 1) {
    const ch = prefix[i];
    if (ch === undefined) continue;
    if (ch >= '0' && ch <= '9') {
      digits += 1;
    } else if (allowNegative && ch === '-' && digits === 0 && !hadLeadingMinus) {
      hadLeadingMinus = true;
    }
  }
  return { digits, hadLeadingMinus };
}

export function caretPositionForAnchor(formatted: string, anchor: RupiahCaretAnchor): number {
  if (anchor.digits <= 0) {
    return formatted.startsWith('-') && anchor.hadLeadingMinus ? 1 : 0;
  }
  let seen = 0;
  for (let i = 0; i < formatted.length; i += 1) {
    const ch = formatted[i];
    if (ch === undefined) continue;
    if (ch >= '0' && ch <= '9') {
      seen += 1;
      if (seen === anchor.digits) {
        return i + 1;
      }
    }
  }
  return formatted.length;
}

export interface RupiahInputProps {
  readonly value: number | null;
  readonly onChange: (value: number | null) => void;
  readonly allowNegative?: boolean;
  readonly allowEmpty?: boolean;
  readonly onOpenKeypad?: () => void;
  readonly placeholder?: string;
  readonly id?: string;
  readonly name?: string;
  readonly 'aria-label'?: string;
  readonly 'aria-describedby'?: string;
  readonly 'aria-invalid'?: boolean | 'true' | 'false';
  readonly disabled?: boolean;
  readonly compact?: boolean;
  readonly autoFocus?: boolean;
  readonly onBlur?: FocusEventHandler<HTMLInputElement>;
  readonly onFocus?: FocusEventHandler<HTMLInputElement>;
  readonly onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  readonly className?: string;
  readonly inputClassName?: string;
  readonly ref?: Ref<HTMLInputElement>;
}

/**
 * Controlled Rupiah numeric field using `type="text" inputMode="numeric"`, live dot grouping (`1.500.000`),
 * `Rp` prefix, `tabular-nums`, and an optional keypad trigger button.
 */
export function RupiahInput({
  value,
  onChange,
  allowNegative = false,
  allowEmpty = true,
  onOpenKeypad,
  placeholder = '0',
  id,
  name,
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  disabled = false,
  compact = false,
  autoFocus,
  onBlur,
  onFocus,
  onKeyDown,
  className,
  inputClassName,
  ref,
}: RupiahInputProps) {
  const innerRef = useRef<HTMLInputElement | null>(null);
  const pendingCaretAnchorRef = useRef<RupiahCaretAnchor | null>(null);
  const [pendingMinus, setPendingMinus] = useState(false);
  const [, setCaretSyncTick] = useState(0);

  const effectivePendingMinus = allowNegative && pendingMinus && (value === null || value === 0);
  const displayValue = formatRupiahInputValue(value, effectivePendingMinus);

  useLayoutEffect(() => {
    const anchor = pendingCaretAnchorRef.current;
    if (anchor === null) return;
    pendingCaretAnchorRef.current = null;
    const input = innerRef.current;
    if (input === null || document.activeElement !== input) return;
    const pos = caretPositionForAnchor(displayValue, anchor);
    input.setSelectionRange(pos, pos);
  });

  const setRefs = (node: HTMLInputElement | null): void => {
    innerRef.current = node;
    if (typeof ref === 'function') {
      ref(node);
    } else if (ref) {
      ref.current = node;
    }
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const raw = event.target.value;
    const caret = event.target.selectionStart ?? raw.length;
    pendingCaretAnchorRef.current = countCaretAnchor(raw, caret, allowNegative);

    const parsed = parseRupiahInput(raw, { allowNegative, allowEmpty });
    const nextPendingMinus = allowNegative && parsed.pendingMinus && (parsed.value === null || parsed.value === 0);
    const nextDisplay = formatRupiahInputValue(parsed.value, nextPendingMinus);
    setPendingMinus(parsed.pendingMinus);
    onChange(parsed.value);
    if (nextDisplay === displayValue) {
      setCaretSyncTick((tick) => tick + 1);
    }
  };

  const handleBlur: FocusEventHandler<HTMLInputElement> = (event) => {
    if (pendingMinus) {
      setPendingMinus(false);
      if (value === null && !allowEmpty) {
        onChange(0);
      }
    }
    onBlur?.(event);
  };

  return (
    <div className={cx('flex min-w-0 items-center gap-1.5', className)}>
      <div
        className={cx(
          'flex min-w-0 flex-1 items-center rounded-control border-[1.5px] border-line-strong bg-canvas text-ink',
          'transition-colors duration-120 ease-out focus-within:border-keyline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-keyline',
          compact ? 'min-h-11 md:min-h-9' : 'min-h-11',
          disabled && 'cursor-not-allowed opacity-60',
        )}
      >
        <span
          aria-hidden="true"
          className={cx(
            'shrink-0 select-none font-mono font-semibold text-ink-muted',
            compact ? 'pl-2.5 pr-1 text-[11px]' : 'pl-3 pr-1.5 text-xs',
          )}
        >
          Rp
        </span>
        <input
          ref={setRefs}
          id={id}
          name={name}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          value={displayValue}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          aria-label={ariaLabel}
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
          onChange={handleChange}
          onBlur={handleBlur}
          onFocus={onFocus}
          onKeyDown={onKeyDown}
          className={cx(
            'min-w-0 flex-1 bg-transparent font-mono font-semibold text-ink tabular-nums placeholder:text-ink-muted focus:outline-none focus-visible:outline-none',
            compact ? 'min-h-11 py-1.5 pr-2.5 text-[13px] md:min-h-9' : 'min-h-11 py-2 pr-3 text-sm',
            disabled && 'cursor-not-allowed',
            inputClassName,
          )}
        />
      </div>
      {onOpenKeypad !== undefined ? (
        <button
          type="button"
          aria-label="Open amount keypad"
          disabled={disabled}
          onClick={onOpenKeypad}
          className={cx(
            'inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-control border-[1.5px] border-line-strong bg-elevated text-ink',
            'transition-[border-color,background-color,transform] duration-120 ease-out hover:border-keyline active:scale-[0.97]',
            'disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100 md:size-9',
          )}
        >
          <Calculator size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
