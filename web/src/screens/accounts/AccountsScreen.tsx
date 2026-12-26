import { jakartaMonth } from '@granary/shared';
import type { AccountGroup } from '@granary/shared';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BarChart3,
  ChevronRight,
  Eye,
  EyeOff,
  GripVertical,
  MoreVertical,
  Plus,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { StatCard } from '../../components/ui/Card';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import { api, errorMessage, isAbortError } from '../../lib/api';
import type {
  AccountWithBalance,
  AccountsListResult,
  FinancialRunwayResult,
  GroupedAccounts,
} from '../../lib/api';
import { cx } from '../../lib/cx';
import { formatRupiah } from '../../lib/format';
import { useIsDesktop } from '../../lib/useIsDesktop';
import { reorderArray, useTouchReorder } from '../../lib/useTouchReorder';
import { AccountDetailView } from './AccountDetailView';
import { AccountFormModal } from './AccountFormModal';
import { AccountTotalStats } from './AccountTotalStats';

export interface AccountsScreenProps {
  readonly onSelectTx?: (id: string) => void;
}

interface AccountsWorkspaceData {
  readonly list: AccountsListResult;
  readonly groups: readonly AccountGroup[];
  readonly runway: FinancialRunwayResult | null;
}

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly data: AccountsWorkspaceData };

type RightPaneState =
  | { readonly mode: 'stats' }
  | { readonly mode: 'account'; readonly accountId: string }
  | null;

interface EditableAccountGroup {
  readonly group: AccountGroup;
  readonly accounts: readonly AccountWithBalance[];
}

function ReorderableAccountsWithinGroup({
  groupId,
  accounts,
  disabled,
  onReorderAccounts,
}: {
  readonly groupId: string;
  readonly accounts: readonly AccountWithBalance[];
  readonly disabled: boolean;
  readonly onReorderAccounts: (groupId: string, fromIndex: number, toIndex: number) => void;
}) {
  const { containerRef, getHandleProps, getItemProps } = useTouchReorder<HTMLUListElement>({
    itemCount: accounts.length,
    disabled,
    onReorder: (fromIndex, toIndex) => {
      onReorderAccounts(groupId, fromIndex, toIndex);
    },
  });

  return (
    <ul ref={containerRef} className="divide-y divide-line bg-canvas">
      {accounts.map((account, idx) => (
        <li
          key={account.id}
          {...getItemProps(idx)}
          className={cx(
            'flex items-center justify-between gap-2 px-2 py-1.5 transition-colors duration-120',
            'data-[dragging=true]:bg-elevated data-[dragging=true]:opacity-75',
            'data-[drop-target=true]:bg-elevated/70 data-[drop-target=true]:ring-2 data-[drop-target=true]:ring-inset data-[drop-target=true]:ring-keyline',
            account.isHidden && 'opacity-65 grayscale',
          )}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              disabled={disabled || accounts.length < 2}
              aria-label={`Drag to reorder ${account.name}`}
              {...getHandleProps(idx)}
              className="inline-flex min-h-11 min-w-11 shrink-0 cursor-grab items-center justify-center rounded-control text-ink-muted hover:bg-elevated hover:text-ink active:cursor-grabbing disabled:cursor-default disabled:opacity-35 md:min-h-9 md:min-w-9"
            >
              <GripVertical size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-xs text-ink-muted tabular-nums">
                  {String(idx + 1).padStart(2, '0')}
                </span>
                <span className="truncate text-[13px] font-bold text-ink">{account.name}</span>
              </div>
              {account.isHidden ? (
                <div className="text-[11px] font-semibold text-ink-muted">Hidden</div>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="outline"
              size="icon"
              disabled={idx === 0 || disabled}
              aria-label={`Move ${account.name} up`}
              onClick={() => {
                onReorderAccounts(groupId, idx, idx - 1);
              }}
            >
              <ArrowUp size={15} strokeWidth={1.75} aria-hidden="true" />
            </Button>
            <Button
              variant="outline"
              size="icon"
              disabled={idx === accounts.length - 1 || disabled}
              aria-label={`Move ${account.name} down`}
              onClick={() => {
                onReorderAccounts(groupId, idx, idx + 1);
              }}
            >
              <ArrowDown size={15} strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function ReorderableGroupKindSection({
  heading,
  groups,
  disabled,
  onReorderGroup,
  onReorderAccounts,
}: {
  readonly heading: string;
  readonly groups: readonly EditableAccountGroup[];
  readonly disabled: boolean;
  readonly onReorderGroup: (fromIndex: number, toIndex: number) => void;
  readonly onReorderAccounts: (groupId: string, fromIndex: number, toIndex: number) => void;
}) {
  const { containerRef, getHandleProps, getItemProps } = useTouchReorder<HTMLDivElement>({
    itemCount: groups.length,
    disabled,
    onReorder: onReorderGroup,
  });

  if (groups.length === 0) return null;

  return (
    <section aria-label={`${heading} groups`} className="flex flex-col gap-2">
      <div className="flex items-center justify-between px-0.5">
        <h3 className="font-display text-xs font-semibold tracking-wide text-ink-muted uppercase">
          {heading}
        </h3>
        <span className="font-mono text-[11px] text-ink-muted tabular-nums">
          {String(groups.length)} {groups.length === 1 ? 'group' : 'groups'}
        </span>
      </div>

      <div ref={containerRef} className="flex flex-col gap-2.5">
        {groups.map((entry, groupIdx) => (
          <div
            key={entry.group.id}
            {...getItemProps(groupIdx)}
            className={cx(
              'overflow-hidden rounded-card border-2 border-line bg-surface transition-colors duration-120',
              'data-[dragging=true]:border-keyline data-[dragging=true]:opacity-75',
              'data-[drop-target=true]:border-keyline data-[drop-target=true]:ring-2 data-[drop-target=true]:ring-keyline',
            )}
          >
            <div className="flex items-center justify-between gap-2 border-b-2 border-line bg-rail px-2 py-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={disabled || groups.length < 2}
                  aria-label={`Drag to reorder ${entry.group.name} group`}
                  {...getHandleProps(groupIdx)}
                  className="inline-flex min-h-11 min-w-11 shrink-0 cursor-grab items-center justify-center rounded-control text-ink-muted hover:bg-elevated hover:text-ink active:cursor-grabbing disabled:cursor-default disabled:opacity-35 md:min-h-9 md:min-w-9"
                >
                  <GripVertical size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
                <div className="min-w-0">
                  <div className="truncate text-xs font-bold text-ink">{entry.group.name}</div>
                  <div className="font-mono text-[11px] text-ink-muted tabular-nums">
                    {String(entry.accounts.length)}{' '}
                    {entry.accounts.length === 1 ? 'account' : 'accounts'}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="outline"
                  size="icon"
                  disabled={groupIdx === 0 || disabled}
                  aria-label={`Move ${entry.group.name} group up`}
                  onClick={() => {
                    onReorderGroup(groupIdx, groupIdx - 1);
                  }}
                >
                  <ArrowUp size={15} strokeWidth={1.75} aria-hidden="true" />
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  disabled={groupIdx === groups.length - 1 || disabled}
                  aria-label={`Move ${entry.group.name} group down`}
                  onClick={() => {
                    onReorderGroup(groupIdx, groupIdx + 1);
                  }}
                >
                  <ArrowDown size={15} strokeWidth={1.75} aria-hidden="true" />
                </Button>
              </div>
            </div>

            <ReorderableAccountsWithinGroup
              groupId={entry.group.id}
              accounts={entry.accounts}
              disabled={disabled}
              onReorderAccounts={onReorderAccounts}
            />
          </div>
        ))}
      </div>
    </section>
  );
}

function ReorderAccountsModal({
  open,
  onClose,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const { notifyMutation } = useEntry();
  const [assetGroups, setAssetGroups] = useState<EditableAccountGroup[]>([]);
  const [liabilityGroups, setLiabilityGroups] = useState<EditableAccountGroup[]>([]);
  const [emptyGroupIds, setEmptyGroupIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setSaving(false);

    api.accounts
      .list({ includeHidden: true }, { signal: controller.signal })
      .then((res) => {
        const nextAssets: EditableAccountGroup[] = [];
        const nextLiabilities: EditableAccountGroup[] = [];
        const nextEmptyIds: string[] = [];

        for (const item of res.groups) {
          if (item.accounts.length === 0) {
            nextEmptyIds.push(item.group.id);
            continue;
          }
          const entry: EditableAccountGroup = {
            group: item.group,
            accounts: [...item.accounts],
          };
          if (item.group.kind === 'asset') {
            nextAssets.push(entry);
          } else {
            nextLiabilities.push(entry);
          }
        }

        setAssetGroups(nextAssets);
        setLiabilityGroups(nextLiabilities);
        setEmptyGroupIds(nextEmptyIds);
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
  }, [open]);

  const reorderAccountsInList = (
    setter: typeof setAssetGroups,
    groupId: string,
    fromIndex: number,
    toIndex: number,
  ): void => {
    setter((current) =>
      current.map((entry) =>
        entry.group.id === groupId
          ? { ...entry, accounts: reorderArray(entry.accounts, fromIndex, toIndex) }
          : entry,
      ),
    );
  };

  const totalAccounts =
    assetGroups.reduce((sum, entry) => sum + entry.accounts.length, 0) +
    liabilityGroups.reduce((sum, entry) => sum + entry.accounts.length, 0);

  const handleSave = (): void => {
    if (saving || totalAccounts === 0) return;
    setSaving(true);
    setError(null);

    const orderedGroupIds = [
      ...assetGroups.map((entry) => entry.group.id),
      ...liabilityGroups.map((entry) => entry.group.id),
      ...emptyGroupIds,
    ];
    const orderedAccountIds = [
      ...assetGroups.flatMap((entry) => entry.accounts.map((acc) => acc.id)),
      ...liabilityGroups.flatMap((entry) => entry.accounts.map((acc) => acc.id)),
    ];

    const calls: Promise<unknown>[] = [];
    if (orderedGroupIds.length > 0) {
      calls.push(api.accounts.reorderGroups(orderedGroupIds));
    }
    if (orderedAccountIds.length > 0) {
      calls.push(api.accounts.reorder(orderedAccountIds));
    }

    Promise.all(calls)
      .then(() => {
        notifyMutation();
        onClose();
      })
      .catch((err: unknown) => {
        setError(errorMessage(err));
        setSaving(false);
      });
  };

  return (
    <ModalSheet open={open} onClose={onClose} title="Modify Account Orders" placement="center">
      <div className="flex flex-col gap-3">
        <p className="text-xs text-ink-muted">
          Drag handles or use the arrow buttons to reorder account groups and accounts within each group.
        </p>

        {error !== null ? (
          <div
            role="alert"
            className="rounded-control border-[1.5px] border-expense bg-elevated px-3 py-2 text-xs font-semibold text-expense"
          >
            {error}
          </div>
        ) : null}

        {loading ? (
          <p className="text-sm text-ink-muted">Loading accounts...</p>
        ) : totalAccounts === 0 ? (
          <p className="text-sm text-ink-muted">No accounts to reorder.</p>
        ) : (
          <div className="flex flex-col gap-4">
            <ReorderableGroupKindSection
              heading="Assets"
              groups={assetGroups}
              disabled={saving}
              onReorderGroup={(fromIndex, toIndex) => {
                setAssetGroups((current) => reorderArray(current, fromIndex, toIndex));
              }}
              onReorderAccounts={(groupId, fromIndex, toIndex) => {
                reorderAccountsInList(setAssetGroups, groupId, fromIndex, toIndex);
              }}
            />

            <ReorderableGroupKindSection
              heading="Liabilities"
              groups={liabilityGroups}
              disabled={saving}
              onReorderGroup={(fromIndex, toIndex) => {
                setLiabilityGroups((current) => reorderArray(current, fromIndex, toIndex));
              }}
              onReorderAccounts={(groupId, fromIndex, toIndex) => {
                reorderAccountsInList(setLiabilityGroups, groupId, fromIndex, toIndex);
              }}
            />
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t-2 border-line pt-3">
          <Button variant="outline" size="sm" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="solid"
            tone="available"
            size="sm"
            disabled={loading || saving || totalAccounts === 0}
            onClick={handleSave}
          >
            {saving ? 'Saving...' : 'Save Order'}
          </Button>
        </div>
      </div>
    </ModalSheet>
  );
}

function DeleteAccountModal({
  open,
  onClose,
  accounts,
  initialAccountId,
  onDeleted,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly accounts: readonly AccountWithBalance[];
  readonly initialAccountId: string | null;
  readonly onDeleted: (deletedId: string) => void;
}) {
  const { notifyMutation } = useEntry();
  const [selectedId, setSelectedId] = useState<string>('');
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const initial =
      accounts.find((acc) => acc.id === initialAccountId)?.id ?? accounts[0]?.id ?? '';
    setSelectedId(initial);
    setConfirming(false);
    setWorking(false);
    setError(null);
  }, [open, accounts, initialAccountId]);

  useEffect(() => {
    if (error !== null) {
      errorRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [error]);

  const target = useMemo(
    () => accounts.find((acc) => acc.id === selectedId) ?? null,
    [accounts, selectedId],
  );

  const handleDelete = (): void => {
    if (target === null || working) return;
    setWorking(true);
    setError(null);
    api.accounts
      .remove(target.id)
      .then(() => {
        notifyMutation();
        onDeleted(target.id);
        onClose();
      })
      .catch((err: unknown) => {
        setError(errorMessage(err));
        setWorking(false);
        setConfirming(false);
      });
  };

  const handleHideInstead = (): void => {
    if (target === null || working) return;
    setWorking(true);
    setError(null);
    api.accounts
      .update(target.id, { isHidden: true })
      .then(() => {
        notifyMutation();
        onClose();
      })
      .catch((err: unknown) => {
        setError(errorMessage(err));
        setWorking(false);
      });
  };

  return (
    <ModalSheet open={open} onClose={onClose} title="Delete Account" placement="center">
      <div className="flex flex-col gap-3.5">
        {accounts.length === 0 ? (
          <p className="text-sm text-ink-muted">There are no accounts available to delete.</p>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="delete-account-select" className="text-xs font-bold text-ink-secondary">
                Choose Account
              </label>
              <select
                id="delete-account-select"
                value={selectedId}
                onChange={(event) => {
                  setSelectedId(event.target.value);
                  setConfirming(false);
                  setError(null);
                }}
                className="min-h-11 w-full rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink focus:border-keyline"
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({acc.groupName})
                  </option>
                ))}
              </select>
            </div>

            {target !== null ? (
              <div className="flex items-center justify-between gap-2 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 py-2.5 text-xs">
                <span className="font-bold text-ink">{target.name}</span>
                <AmountText
                  amount={target.balance}
                  tone={target.balance < 0 ? 'expense' : 'neutral'}
                />
              </div>
            ) : null}

            <p className="text-xs text-ink-muted">
              Only unused accounts can be deleted. Accounts referenced by transactions, schedules,
              or bookmarks should be hidden instead so historical balances remain accurate.
            </p>
          </>
        )}

        {error !== null ? (
          <div
            ref={errorRef}
            role="alert"
            className="flex flex-col gap-2 rounded-control border-[1.5px] border-expense bg-elevated px-3 py-2.5 text-xs font-semibold text-expense"
          >
            <span>{error}</span>
            {target !== null && !target.isHidden ? (
              <div>
                <Button
                  variant="outline"
                  tone="warning"
                  size="sm"
                  disabled={working}
                  onClick={handleHideInstead}
                >
                  Hide {target.name} Instead
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2 border-t-2 border-line pt-3">
          <Button variant="outline" size="sm" disabled={working} onClick={onClose}>
            Cancel
          </Button>
          {target !== null ? (
            confirming ? (
              <Button
                variant="solid"
                tone="expense"
                size="sm"
                disabled={working}
                onClick={handleDelete}
              >
                {working ? 'Deleting...' : `Confirm Delete ${target.name}`}
              </Button>
            ) : (
              <Button
                variant="outline"
                tone="expense"
                size="sm"
                disabled={working}
                onClick={() => {
                  setConfirming(true);
                }}
              >
                <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                Delete Account
              </Button>
            )
          ) : null}
        </div>
      </div>
    </ModalSheet>
  );
}

export function AccountsScreen({ onSelectTx }: AccountsScreenProps) {
  const { mutationVersion, tabResetVersion } = useEntry();
  const isDesktop = useIsDesktop();
  const currentMonth = useMemo(() => jakartaMonth(), []);

  const [showHidden, setShowHidden] = useState(false);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [rightPane, setRightPane] = useState<RightPaneState>(null);

  useEffect(() => {
    if (tabResetVersion === 0) return;
    setRightPane(null);
  }, [tabResetVersion]);

  const [menuOpen, setMenuOpen] = useState(false);
  const [formState, setFormState] = useState<{
    readonly open: boolean;
    readonly account: AccountWithBalance | null;
  }>({ open: false, account: null });
  const [reorderOpen, setReorderOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (event: MouseEvent): void => {
      const container = menuContainerRef.current;
      if (container !== null && !container.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      api.accounts.list({ includeHidden: showHidden }, { signal: controller.signal }),
      api.accounts.groups({ signal: controller.signal }),
      api.budget
        .month(currentMonth, { signal: controller.signal })
        .then((res) => res.runway)
        .catch((err: unknown) => {
          if (isAbortError(err)) throw err;
          return null;
        }),
    ])
      .then(([list, groups, runway]) => {
        setState({ status: 'ready', data: { list, groups, runway } });
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        setState({ status: 'error', message: errorMessage(err) });
      });

    return () => {
      controller.abort();
    };
  }, [showHidden, currentMonth, mutationVersion, attempt]);

  const accounts = useMemo(
    () => (state.status === 'ready' ? state.data.list.accounts : []),
    [state],
  );
  const groups = useMemo(
    () => (state.status === 'ready' ? state.data.groups : []),
    [state],
  );

  const accountById = useMemo(
    () => new Map(accounts.map((acc) => [acc.id, acc])),
    [accounts],
  );

  const assetGroups = useMemo<readonly GroupedAccounts[]>(
    () =>
      state.status === 'ready'
        ? state.data.list.groups.filter((g) => g.group.kind === 'asset' && g.accounts.length > 0)
        : [],
    [state],
  );

  const liabilityGroups = useMemo<readonly GroupedAccounts[]>(
    () =>
      state.status === 'ready'
        ? state.data.list.groups.filter((g) => g.group.kind === 'liability' && g.accounts.length > 0)
        : [],
    [state],
  );

  const effectiveRightPane: RightPaneState = useMemo(() => {
    if (rightPane?.mode === 'stats') {
      return rightPane;
    }
    if (rightPane?.mode === 'account') {
      if (accountById.has(rightPane.accountId)) {
        return rightPane;
      }
      if (isDesktop && accounts[0] !== undefined) {
        return { mode: 'account', accountId: accounts[0].id };
      }
      return null;
    }
    if (isDesktop && accounts[0] !== undefined) {
      return { mode: 'account', accountId: accounts[0].id };
    }
    return null;
  }, [rightPane, accountById, isDesktop, accounts]);

  const activeAccount =
    effectiveRightPane?.mode === 'account'
      ? (accountById.get(effectiveRightPane.accountId) ?? null)
      : null;

  const isStatsActive = effectiveRightPane?.mode === 'stats';

  const handleOpenCreate = useCallback(() => {
    setMenuOpen(false);
    setFormState({ open: true, account: null });
  }, []);

  const handleOpenEdit = useCallback((target: AccountWithBalance) => {
    setFormState({ open: true, account: target });
  }, []);

  const handleToggleStats = useCallback(() => {
    setMenuOpen(false);
    setRightPane((current) => {
      if (current?.mode === 'stats') {
        return isDesktop && accounts[0] !== undefined
          ? { mode: 'account', accountId: accounts[0].id }
          : null;
      }
      return { mode: 'stats' };
    });
  }, [isDesktop, accounts]);

  const handleAccountDeleted = useCallback((deletedId: string) => {
    setRightPane((current) =>
      current?.mode === 'account' && current.accountId === deletedId ? null : current,
    );
  }, []);

  const renderGroupSection = (
    heading: string,
    sectionGroups: readonly GroupedAccounts[],
    emptyHint: string,
  ) => (
    <section aria-label={heading} className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between px-0.5">
        <h2 className="font-display text-sm font-semibold text-ink-secondary">{heading}</h2>
        <span className="font-mono text-xs text-ink-muted tabular-nums">
          {String(sectionGroups.reduce((sum, item) => sum + item.accounts.length, 0))}
        </span>
      </div>

      {sectionGroups.length === 0 ? (
        <p className="rounded-card border-2 border-line bg-surface px-3.5 py-3 text-xs text-ink-muted">
          {emptyHint}
        </p>
      ) : (
        <div className="flex flex-col gap-2.5">
          {sectionGroups.map(({ group, accounts: groupAccounts, subtotal }) => (
            <div
              key={group.id}
              className="overflow-hidden rounded-card border-2 border-line bg-surface"
            >
              <div className="flex items-center justify-between gap-2 border-b-2 border-line bg-rail px-3.5 py-2">
                <h3 className="text-xs font-bold text-ink-secondary">{group.name}</h3>
                <AmountText
                  amount={subtotal}
                  tone={subtotal < 0 ? 'expense' : group.kind === 'asset' ? 'income' : 'neutral'}
                />
              </div>

              <ul className="divide-y divide-line">
                {groupAccounts.map((account) => {
                  const selected =
                    isDesktop &&
                    effectiveRightPane?.mode === 'account' &&
                    effectiveRightPane.accountId === account.id;
                  return (
                    <li key={account.id}>
                      <button
                        type="button"
                        aria-current={selected ? 'true' : undefined}
                        onClick={() => {
                          setRightPane({ mode: 'account', accountId: account.id });
                        }}
                        className={cx(
                          'flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left',
                          'transition-colors duration-120 ease-out',
                          selected ? 'bg-elevated' : 'hover:bg-elevated/70',
                          account.isHidden && 'opacity-65 grayscale',
                        )}
                      >
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={cx(
                                'truncate text-[13px] font-bold',
                                selected ? 'text-ink underline decoration-2 underline-offset-4' : 'text-ink',
                              )}
                            >
                              {account.name}
                            </span>
                            {!account.isOnBudget ? (
                              <RibbonBadge tone="available">Off-Budget</RibbonBadge>
                            ) : null}
                            {account.isHidden ? (
                              <RibbonBadge tone="warning" archived>
                                Hidden
                              </RibbonBadge>
                            ) : null}
                          </div>
                          {account.note.trim().length > 0 ? (
                            <span className="truncate text-[11px] font-semibold text-ink-muted">
                              {account.note}
                            </span>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <AmountText
                            amount={account.balance}
                            tone={account.balance < 0 ? 'expense' : 'neutral'}
                          />
                          <ChevronRight
                            size={15}
                            strokeWidth={1.75}
                            className="text-ink-muted md:hidden"
                            aria-hidden="true"
                          />
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );

  const mobileShowingDetail = !isDesktop && effectiveRightPane !== null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas">
      {!mobileShowingDetail ? (
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b-2 border-line bg-rail px-4 py-2.5 md:px-5">
          <h1 className="font-display text-[21px] leading-tight font-semibold text-ink">
            Accounts
          </h1>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-pressed={isStatsActive}
              onClick={handleToggleStats}
              className={cx(
                'inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-control border-[1.5px] px-3 text-xs font-bold md:min-h-9',
                'transition-[border-color,background-color] duration-120 ease-out',
                isStatsActive
                  ? 'border-keyline bg-fill-warning text-ribbon-ink'
                  : 'border-line-strong bg-surface text-ink hover:border-keyline',
              )}
            >
              <BarChart3 size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>Total Stats</span>
            </button>

            <Button variant="solid" tone="available" size="sm" onClick={handleOpenCreate}>
              <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
              Add
            </Button>

            <div ref={menuContainerRef} className="relative">
              <Button
                variant="outline"
                size="icon"
                aria-label="Account actions"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => {
                  setMenuOpen((current) => !current);
                }}
              >
                <MoreVertical size={17} strokeWidth={1.75} aria-hidden="true" />
              </Button>

              {menuOpen ? (
                <div
                  role="menu"
                  aria-label="Account management actions"
                  className="absolute top-full right-0 z-30 mt-1.5 flex w-52 flex-col overflow-hidden rounded-card border-2 border-keyline bg-surface p-1"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setShowHidden((current) => !current);
                      setMenuOpen(false);
                    }}
                    className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-control px-3 text-left text-xs font-bold text-ink transition-colors duration-120 hover:bg-elevated md:min-h-9"
                  >
                    {showHidden ? (
                      <EyeOff size={15} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Eye size={15} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>{showHidden ? 'Hide Hidden Accounts' : 'Show Hidden Accounts'}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      setReorderOpen(true);
                    }}
                    className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-control px-3 text-left text-xs font-bold text-ink transition-colors duration-120 hover:bg-elevated md:min-h-9"
                  >
                    <ArrowUpDown size={15} strokeWidth={1.75} aria-hidden="true" />
                    <span>Modify Orders</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      setDeleteOpen(true);
                    }}
                    className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-control px-3 text-left text-xs font-bold text-expense transition-colors duration-120 hover:bg-elevated md:min-h-9"
                  >
                    <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                    <span>Delete Account</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </header>
      ) : null}

      {mobileShowingDetail ? (
        effectiveRightPane.mode === 'stats' ? (
          <AccountTotalStats
            onBack={() => {
              setRightPane(null);
            }}
          />
        ) : activeAccount !== null ? (
          <AccountDetailView
            account={activeAccount}
            onEditAccount={handleOpenEdit}
            onBack={() => {
              setRightPane(null);
            }}
            onSelectTx={onSelectTx}
          />
        ) : null
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {state.status === 'ready' ? (
            <div className="grid shrink-0 grid-cols-2 gap-2.5 border-b-2 border-line bg-canvas px-4 py-3 md:grid-cols-4 md:px-5">
              <StatCard label="Assets" amount={state.data.list.summary.assets} tone="income" />
              <StatCard
                label="Liabilities"
                amount={state.data.list.summary.liabilities}
                tone={state.data.list.summary.liabilities > 0 ? 'expense' : 'neutral'}
              />
              <StatCard
                label="Total Net Worth"
                amount={state.data.list.summary.total}
                tone={state.data.list.summary.total < 0 ? 'expense' : 'available'}
              />
              <StatCard label="Financial Runway">
                {state.data.runway !== null && state.data.runway.runwayMonths !== null ? (
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="font-mono text-base font-semibold text-available tabular-nums">
                      {state.data.runway.runwayMonths.toFixed(1)} mo
                    </span>
                    {state.data.runway.runwayDays !== null ? (
                      <span className="font-mono text-xs font-semibold text-ink-muted tabular-nums">
                        ({String(state.data.runway.runwayDays)} d)
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-mono text-base font-semibold text-ink-muted tabular-nums">
                      —
                    </span>
                    {state.data.runway !== null ? (
                      <span className="font-mono text-[11px] font-semibold text-ink-muted tabular-nums">
                        {formatRupiah(state.data.runway.liquidCash)} liquid
                      </span>
                    ) : null}
                  </div>
                )}
              </StatCard>
            </div>
          ) : null}

          <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]">
            <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4 pb-24 md:border-r-2 md:border-line md:p-5 md:pb-6">
              {showHidden ? (
                <div className="flex items-center justify-between gap-2 rounded-control border-[1.5px] border-line-strong bg-surface px-3 py-2 text-xs">
                  <span className="font-bold text-ink-secondary">Showing hidden accounts</span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowHidden(false);
                    }}
                    className="min-h-11 cursor-pointer px-2 font-bold text-ink underline underline-offset-2 md:min-h-8"
                  >
                    Hide
                  </button>
                </div>
              ) : null}

              {state.status === 'error' ? (
                <div className="flex flex-col items-start gap-3 rounded-card border-2 border-line bg-surface p-4">
                  <p className="text-sm font-bold text-expense">{state.message}</p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setState({ status: 'loading' });
                      setAttempt((value) => value + 1);
                    }}
                  >
                    Retry
                  </Button>
                </div>
              ) : state.status === 'loading' ? (
                <div className="flex flex-col gap-3" aria-busy="true">
                  <div className="h-28 rounded-card border-2 border-line bg-surface" />
                  <div className="h-28 rounded-card border-2 border-line bg-surface" />
                </div>
              ) : accounts.length === 0 ? (
                <div className="flex flex-col items-start gap-3 rounded-card border-2 border-line bg-surface p-5">
                  <p className="text-sm font-bold text-ink">No visible accounts yet</p>
                  <p className="text-xs text-ink-muted">
                    Add a cash, bank, savings, investment, or loan account to track balances and Net Worth.
                  </p>
                  <Button variant="solid" tone="available" size="sm" onClick={handleOpenCreate}>
                    <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
                    Add Account
                  </Button>
                </div>
              ) : (
                <>
                  {renderGroupSection(
                    'Assets',
                    assetGroups,
                    'No asset accounts visible.',
                  )}
                  {renderGroupSection(
                    'Liabilities',
                    liabilityGroups,
                    'No liability accounts visible.',
                  )}
                </>
              )}
            </div>

            {isDesktop ? (
              <div className="hidden min-h-0 flex-col md:flex">
                {effectiveRightPane?.mode === 'stats' ? (
                  <AccountTotalStats />
                ) : activeAccount !== null ? (
                  <AccountDetailView
                    account={activeAccount}
                    onEditAccount={handleOpenEdit}
                    onSelectTx={onSelectTx}
                  />
                ) : (
                  <AccountTotalStats />
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}

      <AccountFormModal
        open={formState.open}
        onClose={() => {
          setFormState({ open: false, account: null });
        }}
        groups={groups}
        account={formState.account}
        onSaved={(savedId) => {
          if (isDesktop) {
            setRightPane({ mode: 'account', accountId: savedId });
          }
        }}
        onDeleted={handleAccountDeleted}
      />

      <ReorderAccountsModal
        open={reorderOpen}
        onClose={() => {
          setReorderOpen(false);
        }}
      />

      <DeleteAccountModal
        open={deleteOpen}
        onClose={() => {
          setDeleteOpen(false);
        }}
        accounts={accounts}
        initialAccountId={activeAccount?.id ?? null}
        onDeleted={handleAccountDeleted}
      />
    </div>
  );
}
