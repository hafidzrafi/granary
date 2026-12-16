import { parseIdr } from '@granary/shared';
import type { AccountGroup } from '@granary/shared';
import { Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { Button } from '../../components/ui/Button';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { api, errorMessage } from '../../lib/api';
import type { AccountWithBalance } from '../../lib/api';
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
  const noteFieldId = useId();

  const [groupId, setGroupId] = useState('');
  const [name, setName] = useState('');
  const [initialBalanceText, setInitialBalanceText] = useState('0');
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
      setInitialBalanceText(String(account.initialBalance));
      setIsOnBudget(account.isOnBudget);
      setBudgetTouched(true);
      setIsHidden(account.isHidden);
      setNote(account.note);
    } else {
      const firstGroup = groups[0];
      setGroupId(firstGroup?.id ?? '');
      setName('');
      setInitialBalanceText('0');
      setIsOnBudget(defaultOnBudgetFor(firstGroup));
      setBudgetTouched(false);
      setIsHidden(false);
      setNote('');
    }
    setSubmitting(false);
    setConfirmDelete(false);
    setDeleting(false);
    setError(null);
  }, [open, account, groups]);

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

    let initialBalance = 0;
    const rawBalance = initialBalanceText.trim();
    if (rawBalance.length > 0) {
      try {
        initialBalance = parseIdr(rawBalance);
      } catch {
        setError('Initial balance must be an integer Rupiah amount (for example 1.500.000 or -500.000).');
        return;
      }
    }

    setSubmitting(true);
    setError(null);

    const request =
      account !== null
        ? api.accounts.update(account.id, {
            groupId,
            name: trimmedName,
            initialBalance,
            isOnBudget,
            isHidden,
            note,
          })
        : api.accounts.create({
            groupId,
            name: trimmedName,
            initialBalance,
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

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={isEditing ? 'Edit Account' : 'Add Account'}
      placement="center"
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
        {error !== null ? (
          <div
            role="alert"
            className="rounded-control border-[1.5px] border-expense bg-elevated px-3 py-2 text-xs font-semibold text-expense"
          >
            {error}
          </div>
        ) : null}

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
          <input
            id={balanceFieldId}
            type="text"
            inputMode="text"
            value={initialBalanceText}
            placeholder="0"
            onChange={(event) => {
              setInitialBalanceText(event.target.value);
            }}
            className="min-h-11 w-full rounded-control border-[1.5px] border-line-strong bg-canvas px-3 font-mono text-sm font-semibold text-ink tabular-nums placeholder:text-ink-muted focus:border-keyline"
          />
          <p className="text-xs text-ink-muted">
            {isLiability
              ? 'Liability balances are signed: enter a negative integer such as -2.500.000 when debt is owed.'
              : 'Enter whole Rupiah without decimals (e.g. 1.500.000).'}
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
  );
}
