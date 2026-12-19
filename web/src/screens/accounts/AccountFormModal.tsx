import { jakartaDate } from '@granary/shared';
import type { AccountGroup } from '@granary/shared';
import { Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { AmountKeypadSheet } from '../../components/entry/AmountKeypad';
import { useEntry } from '../../components/layout/AppShell';
import { Button } from '../../components/ui/Button';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { RupiahInput } from '../../components/ui/RupiahInput';
import { api, errorMessage } from '../../lib/api';
import type { AccountWithBalance } from '../../lib/api';
import { createCalculatorState, type CalculatorState } from '../../lib/calculator';
import { cx } from '../../lib/cx';

export interface AccountFormModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly groups: readonly AccountGroup[];
  readonly account?: AccountWithBalance | null;
  readonly onSaved?: (accountId: string) => void;
  readonly onDeleted?: (accountId: string) => void;
}

const OFF_BUDGET_DEFAULT_GROUPS = new Set([
  'Savings',
  'Investments',
  'Insurance',
  'Loans',
  'Overdraft',
]);

function defaultOnBudgetFor(group: AccountGroup | undefined): boolean {
  if (group === undefined) return true;
  if (group.kind === 'liability') return false;
  return !OFF_BUDGET_DEFAULT_GROUPS.has(group.name);
}

export function AccountFormModal({
  open,
  onClose,
  groups,
  account = null,
  onSaved,
  onDeleted,
}: AccountFormModalProps) {
  const { notifyMutation } = useEntry();
  const isEditing = account !== null;

  const groupFieldId = useId();
  const nameFieldId = useId();
  const balanceFieldId = useId();
  const openingDateFieldId = useId();
  const noteFieldId = useId();
  const errorRef = useRef<HTMLDivElement | null>(null);

  const [groupId, setGroupId] = useState('');
  const [name, setName] = useState('');
  const [initialBalance, setInitialBalance] = useState<number | null>(0);
  const [negativeArmed, setNegativeArmed] = useState(false);
  const [initialBalanceDate, setInitialBalanceDate] = useState<string>(() => jakartaDate());
  const [keypadOpen, setKeypadOpen] = useState(false);
  const [keypadState, setKeypadState] = useState<CalculatorState>(() => createCalculatorState(0));
  const [isOnBudget, setIsOnBudget] = useState(true);
  const [budgetTouched, setBudgetTouched] = useState(false);
  const [isHidden, setIsHidden] = useState(false);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const assetGroups = useMemo(
    () => groups.filter((group) => group.kind === 'asset'),
    [groups],
  );
  const liabilityGroups = useMemo(
    () => groups.filter((group) => group.kind === 'liability'),
    [groups],
  );
  const groupById = useMemo(
    () => new Map(groups.map((group) => [group.id, group])),
    [groups],
  );

  useEffect(() => {
    if (!open) return;
    if (account !== null) {
      setGroupId(account.groupId);
      setName(account.name);
      setInitialBalance(account.initialBalance);
      setNegativeArmed(account.initialBalance < 0);
      setInitialBalanceDate(account.initialBalanceDate ?? '');
      setIsOnBudget(account.isOnBudget);
      setBudgetTouched(true);
      setIsHidden(account.isHidden);
      setNote(account.note);
    } else {
      const firstGroup = groups[0];
      setGroupId(firstGroup?.id ?? '');
      setName('');
      setInitialBalance(0);
      setNegativeArmed(firstGroup?.kind === 'liability');
      setInitialBalanceDate(jakartaDate());
      setIsOnBudget(defaultOnBudgetFor(firstGroup));
      setBudgetTouched(false);
      setIsHidden(false);
      setNote('');
    }
    setKeypadOpen(false);
    setSubmitting(false);
    setConfirmDelete(false);
    setDeleting(false);
    setError(null);
  }, [open, account, groups]);

  useEffect(() => {
    if (error !== null) {
      errorRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [error]);

  const selectedGroup = groupById.get(groupId);
  const isLiability = selectedGroup?.kind === 'liability';

  const handleGroupChange = (nextGroupId: string): void => {
    setGroupId(nextGroupId);
    if (!isEditing && !budgetTouched) {
      setIsOnBudget(defaultOnBudgetFor(groupById.get(nextGroupId)));
    }
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (submitting || deleting) return;

    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setError('Account name is required.');
      return;
    }
    if (groupId.length === 0) {
      setError('Select an account group.');
      return;
    }

    const numericBalance = initialBalance ?? 0;
    const normalizedDate = initialBalanceDate.trim() === '' ? null : initialBalanceDate.trim();

    setSubmitting(true);
    setError(null);

    const request =
      account !== null
        ? api.accounts.update(account.id, {
            groupId,
            name: trimmedName,
            initialBalance: numericBalance,
            initialBalanceDate: normalizedDate,
            isOnBudget,
            isHidden,
            note,
          })
        : api.accounts.create({
            groupId,
            name: trimmedName,
            initialBalance: numericBalance,
            initialBalanceDate: normalizedDate,
            isOnBudget,
            isHidden,
            note,
          });

    request
      .then((saved) => {
        notifyMutation();
        onSaved?.(saved.id);
        onClose();
      })
      .catch((err: unknown) => {
        setError(errorMessage(err));
        setSubmitting(false);
      });
  };

  const handleDelete = (): void => {
    if (account === null || deleting || submitting) return;
    setDeleting(true);
    setError(null);
    api.accounts
      .remove(account.id)
      .then(() => {
        notifyMutation();
        onDeleted?.(account.id);
        onClose();
      })
      .catch((err: unknown) => {
        setError(errorMessage(err));
        setDeleting(false);
        setConfirmDelete(false);
      });
  };

  const isNegative = (initialBalance ?? 0) < 0 || ((initialBalance ?? 0) === 0 && negativeArmed);

  const handleBalanceChange = (next: number | null): void => {
    if (next === null) {
      if (initialBalance !== null && initialBalance < 0) {
        setNegativeArmed(false);
      }
      setInitialBalance(null);
      return;
    }
    if (next === 0) {
      setInitialBalance(0);
      return;
    }
    if (next > 0 && negativeArmed && (initialBalance ?? 0) === 0) {
      setInitialBalance(-next);
      return;
    }
    setNegativeArmed(next < 0);
    setInitialBalance(next);
  };

  const openBalanceKeypad = (): void => {
    setKeypadState(createCalculatorState(Math.abs(initialBalance ?? 0)));
    setKeypadOpen(true);
  };

  return (
    <>
      <ModalSheet
        open={open}
        onClose={onClose}
        title={isEditing ? 'Edit Account' : 'Add Account'}
        placement="center"
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          <div className="flex flex-col gap-1.5">
          <label htmlFor={groupFieldId} className="text-xs font-bold text-ink-secondary">
            Account Group
          </label>
          <select
            id={groupFieldId}
            value={groupId}
            onChange={(event) => {
              handleGroupChange(event.target.value);
            }}
            className="min-h-11 w-full rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink focus:border-keyline"
          >
            {assetGroups.length > 0 ? (
              <optgroup label="Assets">
                {assetGroups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {liabilityGroups.length > 0 ? (
              <optgroup label="Liabilities">
                {liabilityGroups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameFieldId} className="text-xs font-bold text-ink-secondary">
            Account Name
          </label>
          <input
            id={nameFieldId}
            type="text"
            value={name}
            maxLength={80}
            required
            placeholder="e.g. BCA Checking, Cash Wallet"
            onChange={(event) => {
              setName(event.target.value);
            }}
            className="min-h-11 w-full rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink placeholder:text-ink-muted focus:border-keyline"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={balanceFieldId} className="text-xs font-bold text-ink-secondary">
            Initial Balance (IDR)
          </label>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label={isNegative ? 'Switch balance to positive' : 'Switch balance to negative'}
              aria-pressed={isNegative}
              disabled={submitting || deleting}
              onClick={() => {
                const nextNeg = !isNegative;
                setNegativeArmed(nextNeg);
                setInitialBalance((current) => {
                  const mag = Math.abs(current ?? 0);
                  if (mag === 0) return current;
                  return nextNeg ? -mag : mag;
                });
              }}
              className={cx(
                'inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-control border-[1.5px] px-2 font-mono text-sm font-bold',
                'transition-[border-color,background-color] duration-120 ease-out md:min-h-9 md:min-w-9',
                isNegative
                  ? 'border-keyline bg-fill-expense text-ribbon-ink'
                  : 'border-line-strong bg-elevated text-ink hover:border-keyline',
              )}
            >
              {isNegative ? '−' : '+'}
            </button>
            <RupiahInput
              id={balanceFieldId}
              value={initialBalance}
              onChange={handleBalanceChange}
              allowNegative
              allowEmpty
              placeholder="0"
              disabled={submitting || deleting}
              onOpenKeypad={openBalanceKeypad}
              className="flex-1"
            />
          </div>
          <p className="text-xs text-ink-muted">
            {isLiability
              ? 'Liability balances are signed: use the − toggle or leading minus (e.g. -2.500.000) when debt is owed.'
              : 'Enter whole Rupiah without decimals (e.g. 1.500.000).'}
          </p>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={openingDateFieldId} className="text-xs font-bold text-ink-secondary">
              Opening Date
            </label>
            {initialBalanceDate !== '' ? (
              <button
                type="button"
                disabled={submitting || deleting}
                onClick={() => {
                  setInitialBalanceDate('');
                }}
                className="cursor-pointer text-[11px] font-bold text-ink-muted underline underline-offset-2 hover:text-ink"
              >
                Clear date
              </button>
            ) : null}
          </div>
          <input
            id={openingDateFieldId}
            type="date"
            value={initialBalanceDate}
            disabled={submitting || deleting}
            onChange={(event) => {
              setInitialBalanceDate(event.target.value);
            }}
            className="min-h-11 w-full rounded-control border-[1.5px] border-line-strong bg-canvas px-3 font-mono text-sm font-semibold text-ink tabular-nums focus:border-keyline"
          />
          <p className="text-xs text-ink-muted">
            Balances before this date start at Rp 0.
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={isOnBudget}
            onClick={() => {
              setBudgetTouched(true);
              setIsOnBudget((current) => !current);
            }}
            className={cx(
              'flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-control border-[1.5px] px-3 py-2.5 text-left',
              'transition-[border-color,background-color] duration-120 ease-out',
              isOnBudget ? 'border-keyline bg-elevated' : 'border-line-strong bg-canvas hover:border-keyline',
            )}
          >
            <div className="flex flex-col">
              <span className="text-[13px] font-bold text-ink">On-Budget Account</span>
              <span className="text-xs text-ink-muted">
                {isOnBudget
                  ? 'Included in Ready to Assign and monthly envelopes.'
                  : 'Off-Budget tracking account; transfers in/out impact budget cashflow.'}
              </span>
            </div>
            <span
              aria-hidden="true"
              className={cx(
                'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-[1.5px] border-keyline p-0.5 transition-colors duration-120 ease-out',
                isOnBudget ? 'bg-fill-available' : 'bg-surface',
              )}
            >
              <span
                className={cx(
                  'size-4 rounded-full border-[1.5px] border-keyline bg-canvas transition-transform duration-120 ease-out',
                  isOnBudget ? 'translate-x-5' : 'translate-x-0',
                )}
              />
            </span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={isHidden}
            onClick={() => {
              setIsHidden((current) => !current);
            }}
            className={cx(
              'flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-control border-[1.5px] px-3 py-2.5 text-left',
              'transition-[border-color,background-color] duration-120 ease-out',
              isHidden ? 'border-keyline bg-elevated' : 'border-line-strong bg-canvas hover:border-keyline',
            )}
          >
            <div className="flex flex-col">
              <span className="text-[13px] font-bold text-ink">Hide Account</span>
              <span className="text-xs text-ink-muted">
                Hidden accounts stay in Net Worth totals and appear muted when Show Hidden is enabled.
              </span>
            </div>
            <span
              aria-hidden="true"
              className={cx(
                'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-[1.5px] border-keyline p-0.5 transition-colors duration-120 ease-out',
                isHidden ? 'bg-fill-warning' : 'bg-surface',
              )}
            >
              <span
                className={cx(
                  'size-4 rounded-full border-[1.5px] border-keyline bg-canvas transition-transform duration-120 ease-out',
                  isHidden ? 'translate-x-5' : 'translate-x-0',
                )}
              />
            </span>
          </button>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={noteFieldId} className="text-xs font-bold text-ink-secondary">
            Note
          </label>
          <textarea
            id={noteFieldId}
            rows={2}
            maxLength={500}
            value={note}
            placeholder="Optional details (branch, purpose, account reference)"
            onChange={(event) => {
              setNote(event.target.value);
            }}
            className="w-full rounded-control border-[1.5px] border-line-strong bg-canvas px-3 py-2 text-sm font-semibold text-ink placeholder:text-ink-muted focus:border-keyline"
          />
        </div>

        {error !== null ? (
          <div
            ref={errorRef}
            role="alert"
            className="rounded-control border-[1.5px] border-expense bg-elevated px-3 py-2 text-xs font-semibold text-expense"
          >
            {error}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t-2 border-line pt-3">
          {isEditing ? (
            confirmDelete ? (
              <div className="flex items-center gap-2">
                <Button
                  variant="solid"
                  tone="expense"
                  size="sm"
                  disabled={deleting}
                  onClick={handleDelete}
                >
                  {deleting ? 'Deleting...' : 'Confirm Delete'}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={deleting}
                  onClick={() => {
                    setConfirmDelete(false);
                  }}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <Button
                variant="outline"
                tone="expense"
                size="sm"
                disabled={submitting}
                onClick={() => {
                  setConfirmDelete(true);
                }}
              >
                <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                Delete
              </Button>
            )
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={submitting || deleting} onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="solid"
              tone="available"
              size="sm"
              disabled={submitting || deleting}
            >
              {submitting ? 'Saving...' : isEditing ? 'Save Changes' : 'Create Account'}
            </Button>
          </div>
        </div>
      </form>
    </ModalSheet>

    <AmountKeypadSheet
      open={keypadOpen}
      onClose={() => {
        setKeypadOpen(false);
      }}
      title="Initial Balance"
      state={keypadState}
      onChange={setKeypadState}
      onApply={(evaluated) => {
        const mag = Number.isSafeInteger(Number(evaluated.display))
          ? Math.max(0, Number(evaluated.display))
          : 0;
        const keepNegative = isNegative && mag > 0;
        setNegativeArmed(keepNegative || (mag === 0 && isNegative));
        setInitialBalance(keepNegative ? -mag : mag);
      }}
    />
  </>
  );
}
