import { Calculator, Delete, Divide, Equal, Minus, Plus, X } from 'lucide-react';
import { useState, type ComponentProps } from 'react';
import {
  applyOperator,
  backspace,
  clearCalculator,
  evaluateCalculator,
  inputDigit,
  inputTripleZero,
  type CalculatorDigit,
  type CalculatorOp,
  type CalculatorState,
} from '../../lib/calculator';
import { cx } from '../../lib/cx';
import { formatRupiah } from '../../lib/format';
import { ModalSheet } from '../ui/ModalSheet';

const OP_SYMBOL: Record<CalculatorOp, string> = {
  '+': '+',
  '-': '-',
  '*': 'x',
  '/': '/',
};

export interface AmountKeypadProps extends Omit<ComponentProps<'div'>, 'onChange'> {
  state: CalculatorState;
  onChange: (next: CalculatorState) => void;
  primaryLabel: string;
  onPrimaryAction: (evaluated: CalculatorState) => void;
  primaryDisabled?: boolean;
  defaultFullCalculator?: boolean;
}

const KEY_BASE =
  'flex min-h-11 cursor-pointer items-center justify-center rounded-control border-[1.5px] border-line-strong bg-elevated font-mono text-[15px] font-semibold text-ink tabular-nums transition-[border-color,background-color,transform] duration-120 ease-out hover:border-keyline active:scale-[0.97]';

const OP_KEY =
  'flex min-h-11 cursor-pointer items-center justify-center rounded-control border-[1.5px] border-line-strong bg-surface font-mono text-[15px] font-semibold text-ink-secondary transition-[border-color,background-color,transform] duration-120 ease-out hover:border-keyline hover:text-ink active:scale-[0.97]';

export function AmountKeypad({
  state,
  onChange,
  primaryLabel,
  onPrimaryAction,
  primaryDisabled = false,
  defaultFullCalculator = false,
  className,
  ref,
  ...rest
}: AmountKeypadProps) {
  const [fullMode, setFullMode] = useState(defaultFullCalculator);

  const pressDigit = (digit: CalculatorDigit): void => {
    onChange(inputDigit(state, digit));
  };

  const pressOp = (op: CalculatorOp): void => {
    onChange(applyOperator(state, op));
  };

  const handlePrimary = (): void => {
    const resolved = state.pendingOp !== null ? evaluateCalculator(state) : state;
    if (resolved !== state) {
      onChange(resolved);
    }
    if (resolved.error === null) {
      onPrimaryAction(resolved);
    }
  };

  const expression =
    state.accumulator !== null && state.pendingOp !== null
      ? `${formatRupiah(state.accumulator, { withPrefix: false })} ${OP_SYMBOL[state.pendingOp]}`
      : null;

  return (
    <div ref={ref} className={cx('flex flex-col gap-2', className)} {...rest}>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 truncate font-mono text-xs font-medium text-ink-muted tabular-nums">
          {state.error !== null ? (
            <span className="text-expense">{state.error}</span>
          ) : expression !== null ? (
            <span>{expression}</span>
          ) : (
            <span>{fullMode ? '5x4 Calculator' : '4x4 Keypad'}</span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {!fullMode ? (
            <button
              type="button"
              aria-label="Clear amount"
              onClick={() => {
                onChange(clearCalculator());
              }}
              className="flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-control border-[1.5px] border-line-strong bg-surface px-2.5 font-mono text-xs font-semibold text-ink-muted hover:border-keyline hover:text-ink md:min-h-8 md:min-w-8"
            >
              C
            </button>
          ) : null}
          <button
            type="button"
            aria-pressed={fullMode}
            onClick={() => {
              setFullMode((prev) => !prev);
            }}
            className={cx(
              'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-control border-[1.5px] px-2.5 text-xs font-bold md:min-h-8',
              fullMode
                ? 'border-keyline bg-fill-warning text-ribbon-ink'
                : 'border-line-strong bg-surface text-ink-secondary hover:border-keyline hover:text-ink',
            )}
          >
            <Calculator size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{fullMode ? '4x4' : 'Full Calc'}</span>
          </button>
        </div>
      </div>

      {fullMode ? (
        <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Full calculator keypad">
          <button
            type="button"
            aria-label="Clear all"
            onClick={() => {
              onChange(clearCalculator());
            }}
            className={OP_KEY}
          >
            C
          </button>
          <button
            type="button"
            aria-label="Backspace"
            onClick={() => {
              onChange(backspace(state));
            }}
            className={OP_KEY}
          >
            <Delete size={17} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Divide"
            aria-pressed={state.pendingOp === '/'}
            onClick={() => {
              pressOp('/');
            }}
            className={cx(OP_KEY, state.pendingOp === '/' && 'border-keyline text-ink')}
          >
            <Divide size={17} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Multiply"
            aria-pressed={state.pendingOp === '*'}
            onClick={() => {
              pressOp('*');
            }}
            className={cx(OP_KEY, state.pendingOp === '*' && 'border-keyline text-ink')}
          >
            <X size={17} strokeWidth={1.75} aria-hidden="true" />
          </button>

          {(['7', '8', '9'] as const).map((digit) => (
            <button key={digit} type="button" onClick={() => { pressDigit(digit); }} className={KEY_BASE}>
              {digit}
            </button>
          ))}
          <button
            type="button"
            aria-label="Subtract"
            aria-pressed={state.pendingOp === '-'}
            onClick={() => {
              pressOp('-');
            }}
            className={cx(OP_KEY, state.pendingOp === '-' && 'border-keyline text-ink')}
          >
            <Minus size={17} strokeWidth={1.75} aria-hidden="true" />
          </button>

          {(['4', '5', '6'] as const).map((digit) => (
            <button key={digit} type="button" onClick={() => { pressDigit(digit); }} className={KEY_BASE}>
              {digit}
            </button>
          ))}
          <button
            type="button"
            aria-label="Add"
            aria-pressed={state.pendingOp === '+'}
            onClick={() => {
              pressOp('+');
            }}
            className={cx(OP_KEY, state.pendingOp === '+' && 'border-keyline text-ink')}
          >
            <Plus size={17} strokeWidth={1.75} aria-hidden="true" />
          </button>

          {(['1', '2', '3'] as const).map((digit) => (
            <button key={digit} type="button" onClick={() => { pressDigit(digit); }} className={KEY_BASE}>
              {digit}
            </button>
          ))}
          <button
            type="button"
            aria-label="Equals"
            onClick={() => {
              onChange(evaluateCalculator(state));
            }}
            className={cx(OP_KEY, 'border-keyline text-ink')}
          >
            <Equal size={17} strokeWidth={1.75} aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => {
              onChange(inputTripleZero(state));
            }}
            className={KEY_BASE}
          >
            000
          </button>
          <button
            type="button"
            onClick={() => {
              pressDigit('0');
            }}
            className={KEY_BASE}
          >
            0
          </button>
          <button
            type="button"
            disabled={primaryDisabled}
            onClick={handlePrimary}
            className="col-span-2 flex min-h-11 cursor-pointer items-center justify-center rounded-control border-[1.5px] border-keyline bg-fill-available px-3 font-display text-sm font-semibold text-ribbon-ink transition-transform duration-120 ease-out active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {primaryLabel}
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Numeric keypad">
          {(['7', '8', '9'] as const).map((digit) => (
            <button key={digit} type="button" onClick={() => { pressDigit(digit); }} className={KEY_BASE}>
              {digit}
            </button>
          ))}
          <button
            type="button"
            aria-label="Backspace"
            onClick={() => {
              onChange(backspace(state));
            }}
            className={OP_KEY}
          >
            <Delete size={17} strokeWidth={1.75} aria-hidden="true" />
          </button>

          {(['4', '5', '6'] as const).map((digit) => (
            <button key={digit} type="button" onClick={() => { pressDigit(digit); }} className={KEY_BASE}>
              {digit}
            </button>
          ))}
          <button
            type="button"
            aria-label="Add"
            aria-pressed={state.pendingOp === '+'}
            onClick={() => {
              pressOp('+');
            }}
            className={cx(OP_KEY, state.pendingOp === '+' && 'border-keyline text-ink')}
          >
            <Plus size={17} strokeWidth={1.75} aria-hidden="true" />
          </button>

          {(['1', '2', '3'] as const).map((digit) => (
            <button key={digit} type="button" onClick={() => { pressDigit(digit); }} className={KEY_BASE}>
              {digit}
            </button>
          ))}
          <button
            type="button"
            aria-label="Subtract"
            aria-pressed={state.pendingOp === '-'}
            onClick={() => {
              pressOp('-');
            }}
            className={cx(OP_KEY, state.pendingOp === '-' && 'border-keyline text-ink')}
          >
            <Minus size={17} strokeWidth={1.75} aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => {
              onChange(inputTripleZero(state));
            }}
            className={KEY_BASE}
          >
            000
          </button>
          <button
            type="button"
            onClick={() => {
              pressDigit('0');
            }}
            className={KEY_BASE}
          >
            0
          </button>
          <button
            type="button"
            disabled={primaryDisabled}
            onClick={handlePrimary}
            className="col-span-2 flex min-h-11 cursor-pointer items-center justify-center rounded-control border-[1.5px] border-keyline bg-fill-available px-3 font-display text-sm font-semibold text-ribbon-ink transition-transform duration-120 ease-out active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {primaryLabel}
          </button>
        </div>
      )}
    </div>
  );
}

export interface AmountKeypadSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  state: CalculatorState;
  onChange: (next: CalculatorState) => void;
  onApply: (evaluated: CalculatorState) => void;
  primaryLabel?: string;
}

export function AmountKeypadSheet({
  open,
  onClose,
  title,
  state,
  onChange,
  onApply,
  primaryLabel = 'Apply',
}: AmountKeypadSheetProps) {
  const numericValue = Number.isSafeInteger(Number(state.display)) ? Math.max(0, Number(state.display)) : 0;

  return (
    <ModalSheet open={open} onClose={onClose} title={title} placement="center">
      <div className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between rounded-card border-2 border-keyline bg-canvas px-3.5 py-3">
          <span className="text-xs font-bold text-ink-muted">Amount</span>
          <span className="font-mono text-[22px] font-semibold text-ink tabular-nums">
            {formatRupiah(numericValue)}
          </span>
        </div>
        <AmountKeypad
          state={state}
          onChange={onChange}
          primaryLabel={primaryLabel}
          onPrimaryAction={(evaluated) => {
            onApply(evaluated);
            onClose();
          }}
        />
      </div>
    </ModalSheet>
  );
}
