import type { EnvelopeTarget } from '@granary/shared';
import { ArrowLeftRight, ArrowRight } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { AmountKeypadSheet } from '../../components/entry/AmountKeypad';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import type { AmountTone } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import { RupiahInput } from '../../components/ui/RupiahInput';
import { api, errorMessage } from '../../lib/api';
import type { BudgetEnvelopeItem, BudgetSummary } from '../../lib/api';
import { createCalculatorState, type CalculatorState } from '../../lib/calculator';
import { formatMonthLabel, formatRupiah } from '../../lib/format';

const READY_TO_ASSIGN: EnvelopeTarget = 'READY_TO_ASSIGN';

export interface MoveMoneyModalProps {
  open: boolean;
  onClose: () => void;
  month: string;
  readyToAssign: number;
  envelopes: readonly BudgetEnvelopeItem[];
  initialFromId?: EnvelopeTarget | null;
  initialToId?: EnvelopeTarget | null;
  initialAmount?: number | null;
  onMoved?: (summary: BudgetSummary) => void;
}

function balanceTone(amount: number): AmountTone {
  if (amount > 0) return 'available';
  if (amount < 0) return 'expense';
  return 'neutral';
}

function isValidTarget(
  candidate: EnvelopeTarget | null | undefined,
  envelopes: readonly BudgetEnvelopeItem[],
): candidate is EnvelopeTarget {
  if (candidate === undefined || candidate === null) return false;
  if (candidate === READY_TO_ASSIGN) return true;
  return envelopes.some((env) => env.categoryId === candidate);
}

function resolveInitialPair(
  readyToAssign: number,
  envelopes: readonly BudgetEnvelopeItem[],
  initialFromId: EnvelopeTarget | null | undefined,
  initialToId: EnvelopeTarget | null | undefined,
): { from: EnvelopeTarget; to: EnvelopeTarget } {
  const validFrom = isValidTarget(initialFromId, envelopes) ? initialFromId : null;
  const validTo = isValidTarget(initialToId, envelopes) ? initialToId : null;

  let from: EnvelopeTarget;
  if (validFrom !== null) {
    from = validFrom;
  } else if (readyToAssign > 0 && validTo !== READY_TO_ASSIGN) {
    from = READY_TO_ASSIGN;
  } else {
    const funded = envelopes.find((env) => env.available > 0 && env.categoryId !== validTo);
    if (funded !== undefined) {
      from = funded.categoryId;
    } else if (validTo !== READY_TO_ASSIGN) {
      from = READY_TO_ASSIGN;
    } else {
      from = envelopes[0]?.categoryId ?? READY_TO_ASSIGN;
    }
  }

  let to: EnvelopeTarget;
  if (validTo !== null && validTo !== from) {
    to = validTo;
  } else {
    const overspent = envelopes.find((env) => env.available < 0 && env.categoryId !== from);
    if (overspent !== undefined) {
      to = overspent.categoryId;
    } else {
      const otherEnvelope = envelopes.find((env) => env.categoryId !== from);
      to = otherEnvelope?.categoryId ?? READY_TO_ASSIGN;
    }
  }

  return { from, to };
}

export function MoveMoneyModal({
  open,
  onClose,
  month,
  readyToAssign,
  envelopes,
  initialFromId = null,
  initialToId = null,
  initialAmount = null,
  onMoved,
}: MoveMoneyModalProps) {
  const { notifyMutation } = useEntry();
  const fromSelectId = useId();
  const toSelectId = useId();
  const amountInputId = useId();

  const [fromId, setFromId] = useState<EnvelopeTarget>(READY_TO_ASSIGN);
  const [toId, setToId] = useState<EnvelopeTarget>(READY_TO_ASSIGN);
  const [amountValue, setAmountValue] = useState<number | null>(null);
  const [keypadOpen, setKeypadOpen] = useState(false);
  const [keypadState, setKeypadState] = useState<CalculatorState>(() => createCalculatorState(0));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;

    const pair = resolveInitialPair(readyToAssign, envelopes, initialFromId, initialToId);
    setFromId(pair.from);
    setToId(pair.to);
    setAmountValue(
      initialAmount !== null && Number.isSafeInteger(initialAmount) && initialAmount > 0
        ? initialAmount
        : null,
    );
    setKeypadOpen(false);
    setError(null);
    setSubmitting(false);
  }, [open, readyToAssign, envelopes, initialFromId, initialToId, initialAmount]);

  const envelopeMap = useMemo(() => {
    const map = new Map<string, BudgetEnvelopeItem>();
    for (const env of envelopes) {
      map.set(env.categoryId, env);
    }
    return map;
  }, [envelopes]);

  const fromEnvelope = fromId === READY_TO_ASSIGN ? null : (envelopeMap.get(fromId) ?? null);
  const toEnvelope = toId === READY_TO_ASSIGN ? null : (envelopeMap.get(toId) ?? null);

  const fromCurrent = fromId === READY_TO_ASSIGN ? readyToAssign : (fromEnvelope?.available ?? 0);
  const toCurrent = toId === READY_TO_ASSIGN ? readyToAssign : (toEnvelope?.available ?? 0);
  const fromLabel = fromId === READY_TO_ASSIGN ? 'Ready to Assign' : (fromEnvelope?.name ?? 'Category');
  const toLabel = toId === READY_TO_ASSIGN ? 'Ready to Assign' : (toEnvelope?.name ?? 'Category');

  const previewAmount = amountValue !== null && amountValue > 0 ? amountValue : 0;
  const fromAfter = fromCurrent - previewAmount;
  const toAfter = toCurrent + previewAmount;

  const sameEndpoint = fromId === toId;
  const exceedsSource = previewAmount > 0 && previewAmount > fromCurrent;
  const shortageToCover = toCurrent < 0 ? Math.abs(toCurrent) : 0;

  const validationIssue = useMemo((): string | null => {
    if (sameEndpoint) {
      return 'Source and destination envelopes must differ.';
    }
    if (amountValue !== null && amountValue <= 0) {
      return 'Enter a positive whole Rupiah amount greater than Rp 0.';
    }
    if (previewAmount > 0 && previewAmount > fromCurrent) {
      if (fromCurrent <= 0) {
        return `${fromLabel} has no available funds to move (${formatRupiah(fromCurrent)}).`;
      }
      return `Amount exceeds available funds in ${fromLabel} (${formatRupiah(fromCurrent)}).`;
    }
    return null;
  }, [sameEndpoint, amountValue, previewAmount, fromCurrent, fromLabel]);

  const canSubmit = !submitting && previewAmount > 0 && validationIssue === null;

  const handleSwap = (): void => {
    setFromId(toId);
    setToId(fromId);
    setError(null);
  };

  const submitMove = async (): Promise<void> => {
    if (sameEndpoint) {
      setError('Source and destination envelopes must differ.');
      return;
    }
    if (amountValue === null) {
      setError('Enter a Rupiah amount to move.');
      return;
    }
    if (amountValue <= 0) {
      setError('Enter a positive whole Rupiah amount greater than Rp 0.');
      return;
    }
    if (amountValue > fromCurrent) {
      setError(
        fromCurrent <= 0
          ? `${fromLabel} has no available funds to move (${formatRupiah(fromCurrent)}).`
          : `Amount exceeds available funds in ${fromLabel} (${formatRupiah(fromCurrent)}).`,
      );
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const summary = await api.budget.moveMoney(month, {
        fromCategoryId: fromId,
        toCategoryId: toId,
        amount: amountValue,
      });
      notifyMutation();
      onMoved?.(summary);
      onClose();
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleFormSubmit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void submitMove();
  };

  return (
    <>
      <ModalSheet open={open} onClose={onClose} title="Move Money" placement="center">
      {envelopes.length === 0 ? (
        <p className="py-6 text-center text-sm text-ink-muted">
          Add at least one expense category before moving budget funds.
        </p>
      ) : (
        <form onSubmit={handleFormSubmit} className="flex flex-col gap-4">
          <p className="text-xs text-ink-muted">
            Reallocate funds for{' '}
            <span className="font-mono font-semibold text-ink tabular-nums">{formatMonthLabel(month)}</span> between
            Ready to Assign and expense envelopes.
          </p>

          <div className="grid grid-cols-1 items-end gap-2.5 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={fromSelectId} className="text-xs font-bold text-ink-muted">
                From
              </label>
              <select
                id={fromSelectId}
                value={fromId}
                onChange={(event) => {
                  setFromId(event.target.value);
                  setError(null);
                }}
                className="min-h-11 w-full rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
              >
                <option value={READY_TO_ASSIGN}>
                  Ready to Assign ({formatRupiah(readyToAssign)})
                </option>
                {envelopes.map((env) => (
                  <option key={env.categoryId} value={env.categoryId}>
                    {env.name}
                    {env.isArchived ? ' (Archived)' : ''} ({formatRupiah(env.available)})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex justify-center">
              <Button
                variant="outline"
                size="icon"
                aria-label="Swap source and destination"
                onClick={handleSwap}
              >
                <ArrowLeftRight size={17} strokeWidth={1.75} aria-hidden="true" />
              </Button>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={toSelectId} className="text-xs font-bold text-ink-muted">
                To
              </label>
              <select
                id={toSelectId}
                value={toId}
                onChange={(event) => {
                  setToId(event.target.value);
                  setError(null);
                }}
                className="min-h-11 w-full rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
              >
                <option value={READY_TO_ASSIGN}>
                  Ready to Assign ({formatRupiah(readyToAssign)})
                </option>
                {envelopes.map((env) => (
                  <option key={env.categoryId} value={env.categoryId}>
                    {env.name}
                    {env.isArchived ? ' (Archived)' : ''} ({formatRupiah(env.available)})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={amountInputId} className="text-xs font-bold text-ink-muted">
              Amount (IDR)
            </label>
            <RupiahInput
              id={amountInputId}
              value={amountValue}
              allowEmpty
              placeholder="0"
              disabled={submitting}
              onChange={(nextValue) => {
                setAmountValue(nextValue);
                setError(null);
              }}
              onOpenKeypad={() => {
                setKeypadState(createCalculatorState(amountValue ?? 0));
                setKeypadOpen(true);
              }}
              inputClassName="text-base"
            />

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs">
              <span className="text-ink-muted">
                Source available:{' '}
                <AmountText amount={fromCurrent} tone={balanceTone(fromCurrent)} size="row" />
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {shortageToCover > 0 && fromCurrent > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setAmountValue(Math.min(shortageToCover, fromCurrent));
                      setError(null);
                    }}
                    className="min-h-11 cursor-pointer rounded-control border-[1.5px] border-line-strong bg-canvas px-2.5 font-mono text-xs font-semibold text-ink tabular-nums transition-colors duration-120 ease-out hover:border-keyline md:min-h-8"
                  >
                    Cover {formatRupiah(Math.min(shortageToCover, fromCurrent))}
                  </button>
                ) : null}
                {fromCurrent > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setAmountValue(fromCurrent);
                      setError(null);
                    }}
                    className="min-h-11 cursor-pointer rounded-control border-[1.5px] border-line-strong bg-canvas px-2.5 font-mono text-xs font-semibold text-ink tabular-nums transition-colors duration-120 ease-out hover:border-keyline md:min-h-8"
                  >
                    Max
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          <section
            aria-label="Before and after balance preview"
            className="grid grid-cols-1 gap-2.5 rounded-card border-2 border-line bg-canvas p-3 sm:grid-cols-2"
          >
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-ink-muted">From</span>
                {fromId === READY_TO_ASSIGN ? (
                  <RibbonBadge tone={fromCurrent < 0 ? 'expense' : 'available'}>Ready to Assign</RibbonBadge>
                ) : (
                  <RibbonBadge
                    colorKey={fromId}
                    colorName={fromEnvelope?.icon || null}
                    archived={fromEnvelope?.isArchived === true}
                  >
                    {fromLabel}
                  </RibbonBadge>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs tabular-nums">
                <AmountText amount={fromCurrent} tone="muted" size="row" />
                <ArrowRight size={14} strokeWidth={1.75} className="shrink-0 text-ink-muted" aria-hidden="true" />
                <AmountText
                  amount={fromAfter}
                  tone={exceedsSource ? 'expense' : balanceTone(fromAfter)}
                  size="row"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5 border-t border-line pt-2.5 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-ink-muted">To</span>
                {toId === READY_TO_ASSIGN ? (
                  <RibbonBadge tone={toAfter < 0 ? 'expense' : 'available'}>Ready to Assign</RibbonBadge>
                ) : (
                  <RibbonBadge
                    colorKey={toId}
                    colorName={toEnvelope?.icon || null}
                    archived={toEnvelope?.isArchived === true}
                  >
                    {toLabel}
                  </RibbonBadge>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs tabular-nums">
                <AmountText amount={toCurrent} tone="muted" size="row" />
                <ArrowRight size={14} strokeWidth={1.75} className="shrink-0 text-ink-muted" aria-hidden="true" />
                <AmountText amount={toAfter} tone={balanceTone(toAfter)} size="row" />
              </div>
            </div>
          </section>

          {error !== null || validationIssue !== null ? (
            <p
              role="alert"
              className="rounded-control border-[1.5px] border-expense bg-canvas px-3 py-2 text-xs font-bold text-expense"
            >
              {error ?? validationIssue}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t-2 border-line pt-3">
            <Button variant="outline" size="md" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" variant="solid" tone="available" size="md" disabled={!canSubmit}>
              {submitting ? 'Moving...' : 'Move Money'}
            </Button>
          </div>
        </form>
      )}
      </ModalSheet>

      <AmountKeypadSheet
        open={keypadOpen}
        onClose={() => {
          setKeypadOpen(false);
        }}
        title="Move Amount"
        state={keypadState}
        onChange={setKeypadState}
        onApply={(evaluated) => {
          const val = Number.isSafeInteger(Number(evaluated.display))
            ? Math.max(0, Number(evaluated.display))
            : 0;
          setAmountValue(val > 0 ? val : null);
          setError(null);
        }}
      />
    </>
  );
}
