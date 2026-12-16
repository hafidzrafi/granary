import { ArrowRight, ChevronLeft, ChevronRight, Plus, Repeat, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { addDays } from '@granary/shared';
import {
  api,
  errorMessage,
  isAbortError,
  type AccountWithBalance,
  type CategoryTreeNode,
  type LedgerSummary,
  type TransactionDto,
} from '../../lib/api';
import { cx } from '../../lib/cx';
import { formatDayLabel } from '../../lib/format';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText, type AmountTone } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { RibbonBadge } from '../../components/ui/RibbonBadge';

export interface DaySheetProps {
  readonly date: string | null;
  readonly onClose: () => void;
  readonly onStepDate: (nextDate: string) => void;
  readonly onSelectTx?: (id: string) => void;
}

interface DaySheetData {
  readonly items: readonly TransactionDto[];
  readonly summary: LedgerSummary;
  readonly accounts: readonly AccountWithBalance[];
  readonly categories: readonly CategoryTreeNode[];
}

type DayLoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly data: DaySheetData };

interface CategoryLabelMeta {
  readonly label: string;
  readonly colorKey: string;
  readonly isArchived: boolean;
}

function buildCategoryLabels(tree: readonly CategoryTreeNode[]): Map<string, CategoryLabelMeta> {
  const map = new Map<string, CategoryLabelMeta>();
  for (const parent of tree) {
    map.set(parent.id, {
      label: parent.name,
      colorKey: parent.id,
      isArchived: parent.isArchived,
    });
    for (const child of parent.children) {
      map.set(child.id, {
        label: `${parent.name} · ${child.name}`,
        colorKey: parent.id,
        isArchived: child.isArchived || parent.isArchived,
      });
    }
  }
  return map;
}

function rowTone(tx: TransactionDto): AmountTone {
  if (tx.type === 'income') return 'income';
  if (tx.type === 'expense') return 'expense';
  if (tx.transferKind === 'outflow') return 'expense';
  if (tx.transferKind === 'inflow') return 'income';
  return 'transfer';
}

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return true;
    }
    return window.matchMedia('(min-width: 768px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const query = window.matchMedia('(min-width: 768px)');
    const onChange = (event: MediaQueryListEvent): void => {
      setIsDesktop(event.matches);
    };
    query.addEventListener('change', onChange);
    return () => {
      query.removeEventListener('change', onChange);
    };
  }, []);

  return isDesktop;
}

export function DaySheet({ date, onClose, onStepDate, onSelectTx }: DaySheetProps) {
  const { openEntry, mutationVersion } = useEntry();
  const isDesktop = useIsDesktop();
  const [state, setState] = useState<DayLoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (date === null) return;
    const controller = new AbortController();
    Promise.all([
      api.transactions.list({ from: date, to: date, limit: 200 }, { signal: controller.signal }),
      api.accounts.list({ includeHidden: true }, { signal: controller.signal }),
      api.categories.list({ includeArchived: true }, { signal: controller.signal }),
    ])
      .then(([txList, accountList, categories]) => {
        setState({
          status: 'ready',
          data: {
            items: txList.items,
            summary: txList.summary,
            accounts: accountList.accounts,
            categories,
          },
        });
      })
      .catch((error: unknown) => {
        if (isAbortError(error)) return;
        setState({ status: 'error', message: errorMessage(error) });
      });

    return () => {
      controller.abort();
    };
  }, [date, mutationVersion, attempt]);

  const activeData = state.status === 'ready' ? state.data : null;

  const accountMap = useMemo(() => {
    const map = new Map<string, AccountWithBalance>();
    if (activeData !== null) {
      for (const account of activeData.accounts) {
        map.set(account.id, account);
      }
    }
    return map;
  }, [activeData]);

  const categoryMap = useMemo(
    () => (activeData === null ? new Map<string, CategoryLabelMeta>() : buildCategoryLabels(activeData.categories)),
    [activeData],
  );

  if (date === null) {
    return null;
  }

  const dayLabel = formatDayLabel(date);

  const handleOpenTx = (id: string): void => {
    if (onSelectTx !== undefined) {
      onSelectTx(id);
    } else {
      openEntry({ mode: 'edit', transactionId: id });
    }
  };

  const retry = (): void => {
    setState({ status: 'loading' });
    setAttempt((value) => value + 1);
  };

  const stepControls = (
    <div className="flex items-center gap-1">
      <Button
        variant="outline"
        size="icon"
        aria-label="Previous day"
        onClick={() => {
          onStepDate(addDays(date, -1));
        }}
      >
        <ChevronLeft size={18} strokeWidth={1.75} aria-hidden="true" />
      </Button>
      <Button
        variant="outline"
        size="icon"
        aria-label="Next day"
        onClick={() => {
          onStepDate(addDays(date, 1));
        }}
      >
        <ChevronRight size={18} strokeWidth={1.75} aria-hidden="true" />
      </Button>
    </div>
  );

  const body = (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between text-xs font-mono text-ink-muted tabular-nums">
        <span>{date}</span>
        {activeData !== null ? (
          <span>
            {String(activeData.items.length)}{' '}
            {activeData.items.length === 1 ? 'entry' : 'entries'}
          </span>
        ) : null}
      </div>

      {activeData !== null ? (
        <dl className="grid grid-cols-3 gap-2 rounded-control border-[1.5px] border-line bg-surface p-2.5">
          <div>
            <dt className="text-[11px] font-bold text-ink-muted">Income</dt>
            <dd className="mt-0.5">
              <AmountText
                amount={activeData.summary.income}
                tone="income"
                size="row"
                className="text-xs"
              />
            </dd>
          </div>
          <div>
            <dt className="text-[11px] font-bold text-ink-muted">Expenses</dt>
            <dd className="mt-0.5">
              <AmountText
                amount={activeData.summary.expenses}
                tone="expense"
                size="row"
                className="text-xs"
              />
            </dd>
          </div>
          <div>
            <dt className="text-[11px] font-bold text-ink-muted">Total</dt>
            <dd className="mt-0.5">
              <AmountText
                amount={activeData.summary.total}
                tone={activeData.summary.total === 0 ? 'neutral' : 'auto'}
                signed={activeData.summary.total !== 0}
                size="row"
                className="text-xs"
              />
            </dd>
          </div>
        </dl>
      ) : null}

      {state.status === 'loading' ? (
        <p className="py-4 text-sm text-ink-muted" aria-live="polite">
          Loading entries for {dayLabel}...
        </p>
      ) : state.status === 'error' ? (
        <div
          role="alert"
          className="flex flex-col items-start gap-2 rounded-control border-[1.5px] border-line bg-surface p-3"
        >
          <p className="text-xs font-bold text-expense">{state.message}</p>
          <Button variant="outline" size="sm" onClick={retry}>
            Retry
          </Button>
        </div>
      ) : state.data.items.length === 0 ? (
        <div className="flex flex-col items-start gap-3 rounded-control border-[1.5px] border-line bg-surface p-4">
          <p className="text-sm font-semibold text-ink-secondary">
            No transactions recorded on {dayLabel}.
          </p>
          <Button
            variant="solid"
            tone="available"
            size="sm"
            onClick={() => {
              openEntry({ mode: 'new' });
            }}
          >
            <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
            <span>New Entry</span>
          </Button>
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-elevated p-0">
          {state.data.items.map((tx) => {
            const srcAccount = accountMap.get(tx.accountId);
            const dstAccount =
              tx.toAccountId !== null ? accountMap.get(tx.toAccountId) : undefined;
            const category = tx.categoryId !== null ? categoryMap.get(tx.categoryId) : undefined;
            const isOffBudget =
              tx.type === 'transfer' &&
              tx.transferKind !== null &&
              tx.transferKind !== 'internal';
            const title =
              tx.note.trim() !== ''
                ? tx.note.trim()
                : tx.type === 'transfer'
                  ? `${srcAccount?.name ?? 'Account'} to ${dstAccount?.name ?? 'Account'}`
                  : tx.isSplitParent
                    ? `Split (${String(tx.splits.length)} items)`
                    : (category?.label ?? 'Uncategorized');

            return (
              <li key={tx.id}>
                <button
                  type="button"
                  onClick={() => {
                    handleOpenTx(tx.id);
                  }}
                  className="flex min-h-11 w-full cursor-pointer flex-col gap-1.5 px-1 py-2.5 text-left transition-colors duration-120 ease-out hover:bg-elevated/70"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {tx.isSplitParent ? (
                        <RibbonBadge tone="transfer">
                          Split · {String(tx.splits.length)} cats
                        </RibbonBadge>
                      ) : isOffBudget ? (
                        <RibbonBadge tone="available">Off-Budget</RibbonBadge>
                      ) : tx.type === 'transfer' ? (
                        <RibbonBadge tone="transfer">Transfer</RibbonBadge>
                      ) : (
                        <RibbonBadge
                          colorKey={category?.colorKey ?? tx.type}
                          archived={category?.isArchived ?? false}
                        >
                          {category?.label ?? 'Uncategorized'}
                        </RibbonBadge>
                      )}
                      {tx.scheduleId !== null ? (
                        <RibbonBadge tone="warning" className="px-2 py-0 text-[10px]">
                          <span className="inline-flex items-center gap-1">
                            <Repeat size={10} strokeWidth={1.75} aria-hidden="true" />
                            Repeat
                          </span>
                        </RibbonBadge>
                      ) : null}
                    </div>
                    <AmountText amount={tx.amount} tone={rowTone(tx)} size="row" />
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-bold text-ink">{title}</span>
                    <span
                      className={cx(
                        'inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-ink-muted',
                        srcAccount?.isHidden && 'opacity-65 grayscale',
                      )}
                    >
                      {tx.type === 'transfer' && dstAccount !== undefined ? (
                        <>
                          <span>{srcAccount?.name ?? 'Account'}</span>
                          <ArrowRight size={11} strokeWidth={1.75} aria-hidden="true" />
                          <span>{dstAccount.name}</span>
                        </>
                      ) : (
                        (srcAccount?.name ?? 'Account')
                      )}
                    </span>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  if (!isDesktop) {
    return (
      <ModalSheet
        open
        onClose={onClose}
        title={dayLabel}
        headerActions={stepControls}
      >
        {body}
      </ModalSheet>
    );
  }

  return (
    <aside
      aria-label={`Transactions for ${dayLabel}`}
      className="flex min-h-0 w-[300px] shrink-0 flex-col border-l-2 border-line bg-rail"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b-2 border-line px-3.5 py-2.5">
        <h3 className="truncate font-display text-base font-semibold text-ink">{dayLabel}</h3>
        <div className="flex items-center gap-1">
          {stepControls}
          <Button variant="ghost" size="icon" aria-label="Close day sheet" onClick={onClose}>
            <X size={18} strokeWidth={1.75} aria-hidden="true" />
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-3.5">{body}</div>
    </aside>
  );
}
