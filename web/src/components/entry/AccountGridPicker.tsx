import { ArrowLeftRight, Check } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage, isAbortError, type AccountWithBalance, type GroupedAccounts } from '../../lib/api';
import { cx } from '../../lib/cx';
import { AmountText } from '../ui/AmountText';
import { Button } from '../ui/Button';
import { ModalSheet } from '../ui/ModalSheet';
import { RibbonBadge } from '../ui/RibbonBadge';

export type AccountPickerTarget = 'account' | 'from' | 'to';

export interface AccountGridPickerProps {
  open: boolean;
  onClose: () => void;
  /** `'single'` picks one account; `'transfer'` exposes From/To tabs, Swap, Fees trigger, and Off-Budget rules. */
  mode?: 'single' | 'transfer';
  selectedAccountId: string | null;
  toAccountId?: string | null;
  activeTransferTarget?: 'from' | 'to';
  feeAmount?: number;
  transferCategoryName?: string | null;
  onSelectAccount: (accountId: string, target: AccountPickerTarget) => void;
  onSwapTransfer?: () => void;
  onOpenFeeKeypad?: () => void;
  onOpenTransferCategory?: () => void;
  /** Optional pre-fetched groups to avoid duplicate network calls. */
  groups?: readonly GroupedAccounts[];
  title?: string;
}

export function classifyTransferPair(
  src: AccountWithBalance | undefined,
  dst: AccountWithBalance | undefined,
): 'internal' | 'outflow' | 'inflow' | 'off_budget' | null {
  if (src === undefined || dst === undefined) return null;
  if (src.isOnBudget && dst.isOnBudget) return 'internal';
  if (src.isOnBudget && !dst.isOnBudget) return 'outflow';
  if (!src.isOnBudget && dst.isOnBudget) return 'inflow';
  return 'off_budget';
}

export function AccountGridPicker({
  open,
  onClose,
  mode = 'single',
  selectedAccountId,
  toAccountId = null,
  activeTransferTarget = 'from',
  feeAmount = 0,
  transferCategoryName = null,
  onSelectAccount,
  onSwapTransfer,
  onOpenFeeKeypad,
  onOpenTransferCategory,
  groups: providedGroups,
  title,
}: AccountGridPickerProps) {
  const [fetchedGroups, setFetchedGroups] = useState<readonly GroupedAccounts[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transferSlot, setTransferSlot] = useState<'from' | 'to'>(activeTransferTarget);

  useEffect(() => {
    if (open) {
      setTransferSlot(activeTransferTarget);
    }
  }, [open, activeTransferTarget]);

  useEffect(() => {
    if (!open || providedGroups !== undefined) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api.accounts
      .list({ includeHidden: false }, { signal: controller.signal })
      .then((res) => {
        setFetchedGroups(res.groups);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        setError(errorMessage(err));
        setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [open, providedGroups]);

  const groups = providedGroups ?? fetchedGroups;

  const allAccounts = useMemo(() => groups.flatMap((item) => item.accounts), [groups]);
  const accountById = useMemo(() => new Map(allAccounts.map((acc) => [acc.id, acc])), [allAccounts]);

  const assetGroups = useMemo(
    () => groups.filter((item) => item.group.kind === 'asset' && item.accounts.length > 0),
    [groups],
  );
  const liabilityGroups = useMemo(
    () => groups.filter((item) => item.group.kind === 'liability' && item.accounts.length > 0),
    [groups],
  );

  const srcAcc = selectedAccountId !== null ? accountById.get(selectedAccountId) : undefined;
  const dstAcc = toAccountId !== null ? accountById.get(toAccountId) : undefined;
  const transferKind = mode === 'transfer' ? classifyTransferPair(srcAcc, dstAcc) : null;

  const activeSelectionId = mode === 'transfer' ? (transferSlot === 'from' ? selectedAccountId : toAccountId) : selectedAccountId;

  const handleTileClick = (account: AccountWithBalance): void => {
    if (mode === 'single') {
      onSelectAccount(account.id, 'account');
      onClose();
      return;
    }

    onSelectAccount(account.id, transferSlot);
    if (transferSlot === 'from') {
      setTransferSlot('to');
    } else if (srcAcc !== undefined) {
      const nextKind = classifyTransferPair(srcAcc, account);
      if (nextKind === 'outflow' && transferCategoryName === null && onOpenTransferCategory !== undefined) {
        onClose();
        onOpenTransferCategory();
      }
    }
  };

  const renderSection = (heading: string, sectionGroups: readonly GroupedAccounts[]) => {
    if (sectionGroups.length === 0) return null;
    return (
      <section className="flex flex-col gap-2">
        <h3 className="font-display text-xs font-semibold tracking-wide text-ink-muted uppercase">{heading}</h3>
        {sectionGroups.map(({ group, accounts }) => (
          <div key={group.id} className="flex flex-col gap-1.5">
            <div className="text-[11px] font-bold text-ink-secondary">{group.name}</div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {accounts.map((account) => {
                const isSelected = account.id === activeSelectionId;
                const isOtherTransferEnd =
                  mode === 'transfer' &&
                  ((transferSlot === 'from' && account.id === toAccountId) ||
                    (transferSlot === 'to' && account.id === selectedAccountId));
                return (
                  <button
                    key={account.id}
                    type="button"
                    disabled={isOtherTransferEnd}
                    aria-pressed={isSelected}
                    onClick={() => {
                      handleTileClick(account);
                    }}
                    className={cx(
                      'flex min-h-[68px] cursor-pointer flex-col items-start justify-between gap-1 rounded-control border-[1.5px] p-2.5 text-left',
                      'transition-[border-color,background-color] duration-120 ease-out',
                      isSelected
                        ? 'border-keyline bg-elevated text-ink'
                        : 'border-line-strong bg-canvas text-ink hover:border-keyline',
                      isOtherTransferEnd && 'cursor-not-allowed opacity-45',
                      account.isHidden && 'opacity-65 grayscale',
                    )}
                  >
                    <div className="flex w-full items-start justify-between gap-1">
                      <span className="line-clamp-2 text-xs leading-tight font-bold text-ink">{account.name}</span>
                      {isSelected ? (
                        <Check size={14} strokeWidth={1.75} className="shrink-0 text-available" aria-hidden="true" />
                      ) : null}
                    </div>
                    <div className="flex w-full flex-wrap items-center justify-between gap-1">
                      <AmountText
                        amount={account.balance}
                        tone={account.balance < 0 ? 'expense' : 'muted'}
                        className="text-[11px]"
                      />
                      {!account.isOnBudget ? (
                        <RibbonBadge tone="available" className="px-1.5 py-0 text-[10px]">
                          Off-Budget
                        </RibbonBadge>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </section>
    );
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={title ?? (mode === 'transfer' ? 'Transfer Accounts' : 'Select Account')}
      placement="center"
    >
      <div className="flex flex-col gap-3">
        {mode === 'transfer' ? (
          <div className="flex flex-col gap-2 rounded-card border-2 border-line bg-canvas p-3">
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
              <button
                type="button"
                aria-pressed={transferSlot === 'from'}
                onClick={() => {
                  setTransferSlot('from');
                }}
                className={cx(
                  'flex min-h-11 cursor-pointer flex-col items-start justify-center rounded-control border-[1.5px] px-2.5 py-1.5 text-left',
                  transferSlot === 'from' ? 'border-keyline bg-elevated' : 'border-line-strong bg-surface',
                )}
              >
                <span className="text-[10px] font-bold text-ink-muted">From</span>
                <span className="w-full truncate text-xs font-bold text-ink">{srcAcc?.name ?? 'Select source'}</span>
              </button>

              <Button
                variant="outline"
                size="icon"
                aria-label="Swap source and destination accounts"
                disabled={onSwapTransfer === undefined}
                onClick={onSwapTransfer}
              >
                <ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden="true" />
              </Button>

              <button
                type="button"
                aria-pressed={transferSlot === 'to'}
                onClick={() => {
                  setTransferSlot('to');
                }}
                className={cx(
                  'flex min-h-11 cursor-pointer flex-col items-start justify-center rounded-control border-[1.5px] px-2.5 py-1.5 text-left',
                  transferSlot === 'to' ? 'border-keyline bg-elevated' : 'border-line-strong bg-surface',
                )}
              >
                <span className="text-[10px] font-bold text-ink-muted">To</span>
                <span className="w-full truncate text-xs font-bold text-ink">{dstAcc?.name ?? 'Select destination'}</span>
              </button>
            </div>

            {onOpenFeeKeypad !== undefined ? (
              <button
                type="button"
                onClick={onOpenFeeKeypad}
                className="flex min-h-11 w-full cursor-pointer items-center justify-between rounded-control border-[1.5px] border-line-strong bg-surface px-3 py-2 text-xs hover:border-keyline"
              >
                <span className="font-bold text-ink-muted">Transfer Fees (optional)</span>
                <AmountText amount={feeAmount} tone={feeAmount > 0 ? 'expense' : 'muted'} />
              </button>
            ) : null}

            {transferKind === 'outflow' ? (
              <div className="flex items-center justify-between gap-2 rounded-control border-[1.5px] border-expense bg-surface px-3 py-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-bold text-expense">On-Budget to Off-Budget Outflow</div>
                  <div className="truncate text-xs text-ink-secondary">
                    {transferCategoryName !== null
                      ? `Expense category: ${transferCategoryName}`
                      : 'Expense category required'}
                  </div>
                </div>
                {onOpenTransferCategory !== undefined ? (
                  <Button
                    variant="solid"
                    tone="warning"
                    size="sm"
                    onClick={() => {
                      onClose();
                      onOpenTransferCategory();
                    }}
                  >
                    {transferCategoryName !== null ? 'Change' : 'Pick Category'}
                  </Button>
                ) : null}
              </div>
            ) : transferKind === 'inflow' ? (
              <div className="flex items-center justify-between gap-2 rounded-control border-[1.5px] border-income bg-surface px-3 py-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-bold text-income">Off-Budget to On-Budget Inflow</div>
                  <div className="truncate text-xs text-ink-secondary">
                    {transferCategoryName !== null
                      ? `Income category: ${transferCategoryName}`
                      : 'Optional income category'}
                  </div>
                </div>
                {onOpenTransferCategory !== undefined ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      onClose();
                      onOpenTransferCategory();
                    }}
                  >
                    {transferCategoryName !== null ? 'Change' : 'Pick Category'}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {error !== null ? (
          <p className="text-sm text-expense">{error}</p>
        ) : loading ? (
          <p className="py-6 text-center text-sm text-ink-muted">Loading accounts...</p>
        ) : allAccounts.length === 0 ? (
          <p className="py-6 text-center text-sm text-ink-muted">No accounts yet. Add an account first.</p>
        ) : (
          <div className="flex max-h-[52dvh] flex-col gap-4 overflow-y-auto pr-1">
            {renderSection('Assets', assetGroups)}
            {renderSection('Liabilities', liabilityGroups)}
          </div>
        )}

        {mode === 'transfer' ? (
          <div className="flex justify-end border-t-2 border-line pt-3">
            <Button variant="solid" tone="available" onClick={onClose}>
              Done
            </Button>
          </div>
        ) : null}
      </div>
    </ModalSheet>
  );
}
