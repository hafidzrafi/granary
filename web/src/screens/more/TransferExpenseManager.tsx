import type { AppSettings } from '@granary/shared';
import { ArrowRight } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import { api, errorMessage, isAbortError } from '../../lib/api';
import type { TransferExpenseAccountItem } from '../../lib/api';
import { cx } from '../../lib/cx';

interface TransferRuleRow {
  readonly id: string;
  readonly from: 'On-Budget' | 'Off-Budget';
  readonly to: 'On-Budget' | 'Off-Budget';
  readonly effect: string;
  readonly tone: 'transfer' | 'expense' | 'income' | 'warning';
  readonly label: string;
}

const TRANSFER_RULES: readonly TransferRuleRow[] = [
  {
    id: 'internal',
    from: 'On-Budget',
    to: 'On-Budget',
    label: 'Internal',
    tone: 'transfer',
    effect:
      'Internal cash movement. Excluded from Stats and Budget activity. Any transfer fee counts as an expense under Transfer Fee.',
  },
  {
    id: 'outflow',
    from: 'On-Budget',
    to: 'Off-Budget',
    label: 'Expense',
    tone: 'expense',
    effect:
      'Cash leaves the budget (e.g. Savings, Investments, Loan repayment). Requires an expense category, counts in Stats, and reduces envelope Available.',
  },
  {
    id: 'inflow',
    from: 'Off-Budget',
    to: 'On-Budget',
    label: 'Income',
    tone: 'income',
    effect:
      'Cash enters the budget (e.g. Savings withdrawal). Counts as Income in Trans. and Stats, and increases Ready to Assign.',
  },
  {
    id: 'off-budget',
    from: 'Off-Budget',
    to: 'Off-Budget',
    label: 'Off-Budget',
    tone: 'warning',
    effect:
      'Excluded from Budget and Stats. Updates account balances only.',
  },
];

interface AccountGroupBucket {
  readonly groupId: string;
  readonly groupName: string;
  readonly groupKind: 'asset' | 'liability';
  readonly items: readonly TransferExpenseAccountItem[];
}

export function TransferExpenseManager() {
  const { mutationVersion, notifyMutation } = useEntry();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [accounts, setAccounts] = useState<readonly TransferExpenseAccountItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    Promise.all([
      api.settings.get({ signal: controller.signal }),
      api.settings.transferExpenseAccounts({ signal: controller.signal }),
    ])
      .then(([loadedSettings, loadedAccounts]) => {
        setSettings(loadedSettings);
        setAccounts(loadedAccounts);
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
  }, [mutationVersion, refreshTick]);

  const groupedAccounts = useMemo<readonly AccountGroupBucket[]>(() => {
    const buckets: {
      groupId: string;
      groupName: string;
      groupKind: 'asset' | 'liability';
      items: TransferExpenseAccountItem[];
    }[] = [];
    const byGroup = new Map<string, (typeof buckets)[number]>();

    for (const account of accounts) {
      let bucket = byGroup.get(account.groupId);
      if (bucket === undefined) {
        bucket = {
          groupId: account.groupId,
          groupName: account.groupName,
          groupKind: account.groupKind,
          items: [],
        };
        byGroup.set(account.groupId, bucket);
        buckets.push(bucket);
      }
      bucket.items.push(account);
    }
    return buckets;
  }, [accounts]);

  const counts = useMemo(() => {
    let onBudget = 0;
    let offBudget = 0;
    for (const acc of accounts) {
      if (acc.isOnBudget) {
        onBudget += 1;
      } else {
        offBudget += 1;
      }
    }
    return { onBudget, offBudget };
  }, [accounts]);

  const handleToggleGlobal = async (): Promise<void> => {
    if (settings === null) return;
    setSavingGlobal(true);
    setError(null);
    try {
      const updated = await api.settings.update({
        transferExpenseEnabled: !settings.transferExpenseEnabled,
      });
      setSettings(updated);
      notifyMutation();
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setSavingGlobal(false);
    }
  };

  const handleSetAccountScope = async (account: TransferExpenseAccountItem, nextOnBudget: boolean): Promise<void> => {
    if (account.isOnBudget === nextOnBudget) return;
    setBusyAccountId(account.id);
    setError(null);
    try {
      const updated = await api.settings.setAccountOnBudget(account.id, nextOnBudget);
      setAccounts((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      notifyMutation();
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setBusyAccountId(null);
    }
  };

  const transferExpenseEnabled = settings?.transferExpenseEnabled ?? true;

  return (
    <div className="flex flex-col gap-4">
      <div className="hidden md:block">
        <h2 className="font-display text-lg font-semibold text-ink">Transfer-Expense Rules</h2>
        <p className="text-xs text-ink-muted">
          Control how transfers between On-Budget and Off-Budget accounts flow through Trans., Stats, and Budget.
        </p>
      </div>

      {error !== null ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-control border-[1.5px] border-expense bg-surface px-3 py-2 text-xs font-bold text-expense"
        >
          <span>{error}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setRefreshTick((tick) => tick + 1);
            }}
          >
            Retry
          </Button>
        </div>
      ) : null}

      <Card className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display text-base font-semibold text-ink">Transfer-Expense Unification</h3>
            <RibbonBadge tone={transferExpenseEnabled ? 'available' : 'warning'}>
              {transferExpenseEnabled ? 'Enabled' : 'Disabled'}
            </RibbonBadge>
          </div>
          <p className="mt-1 text-xs text-ink-secondary">
            When enabled, transfers crossing between On-Budget and Off-Budget accounts are classified as Budget/Stats expenses or income automatically.
          </p>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={transferExpenseEnabled}
          disabled={loading || savingGlobal || settings === null}
          onClick={() => {
            void handleToggleGlobal();
          }}
          className={cx(
            'inline-flex min-h-11 min-w-28 cursor-pointer items-center justify-center rounded-control border-[1.5px] px-4 font-display text-sm font-semibold transition-colors duration-120 ease-out disabled:cursor-not-allowed disabled:opacity-50',
            transferExpenseEnabled
              ? 'border-keyline bg-fill-available text-ribbon-ink'
              : 'border-line-strong bg-elevated text-ink',
          )}
        >
          {savingGlobal ? 'Saving...' : transferExpenseEnabled ? 'On' : 'Off'}
        </button>
      </Card>

      <Card flush>
        <div className="border-b-2 border-line px-3.5 py-2.5">
          <h3 className="font-display text-sm font-semibold text-ink">How Transfer Direction Maps to Cashflow</h3>
        </div>
        <div className="divide-y divide-line">
          {TRANSFER_RULES.map((rule) => (
            <div key={rule.id} className="flex flex-col gap-1.5 px-3.5 py-3 sm:flex-row sm:items-start sm:gap-4">
              <div className="flex shrink-0 items-center gap-1.5 sm:w-52">
                <span className="font-mono text-xs font-semibold text-ink">{rule.from}</span>
                <ArrowRight size={13} strokeWidth={1.75} className="text-ink-muted" aria-hidden="true" />
                <span className="font-mono text-xs font-semibold text-ink">{rule.to}</span>
              </div>
              <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                <RibbonBadge tone={rule.tone}>{rule.label}</RibbonBadge>
                <p className="text-xs text-ink-secondary">{rule.effect}</p>
              </div>
            </div>
          ))}
        </div>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <h3 className="font-display text-base font-semibold text-ink">Account Budget Scope</h3>
        <div className="flex items-center gap-3 font-mono text-xs text-ink-muted tabular-nums">
          <span>On-Budget: {String(counts.onBudget)}</span>
          <span>Off-Budget: {String(counts.offBudget)}</span>
        </div>
      </div>

      {loading && accounts.length === 0 ? (
        <div className="flex flex-col gap-2" role="status" aria-live="polite">
          <div className="h-20 rounded-card border-2 border-line bg-surface" />
          <div className="h-20 rounded-card border-2 border-line bg-surface" />
        </div>
      ) : accounts.length === 0 ? (
        <Card className="py-6">
          <p className="text-sm text-ink-secondary">
            No accounts exist yet. Create accounts from the Accounts tab to configure On-Budget and Off-Budget transfer rules.
          </p>
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {groupedAccounts.map((bucket) => (
            <Card key={bucket.groupId} flush>
              <div className="flex items-center justify-between border-b-2 border-line bg-canvas/50 px-3.5 py-2">
                <span className="font-display text-sm font-semibold text-ink">{bucket.groupName}</span>
                <span className="text-[11px] font-bold uppercase text-ink-muted">{bucket.groupKind}</span>
              </div>

              <ul className="divide-y divide-line">
                {bucket.items.map((account) => {
                  const isBusy = busyAccountId === account.id;
                  return (
                    <li
                      key={account.id}
                      className={cx(
                        'flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5',
                        account.isHidden && 'opacity-65 grayscale',
                      )}
                    >
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-bold text-ink">{account.name}</span>
                        {account.isHidden ? (
                          <span className="rounded-full border border-line-strong bg-canvas px-2 py-0.5 text-[11px] font-bold text-ink-muted">
                            Hidden
                          </span>
                        ) : null}
                      </div>

                      <div
                        role="group"
                        aria-label={`Budget scope for ${account.name}`}
                        className="inline-flex rounded-control border-[1.5px] border-line-strong bg-canvas p-0.5"
                      >
                        <button
                          type="button"
                          disabled={isBusy}
                          aria-pressed={account.isOnBudget}
                          onClick={() => {
                            void handleSetAccountScope(account, true);
                          }}
                          className={cx(
                            'min-h-11 cursor-pointer rounded-control border-[1.5px] px-3 text-xs font-bold transition-colors duration-120 ease-out disabled:cursor-not-allowed disabled:opacity-50 md:min-h-9',
                            account.isOnBudget
                              ? 'border-keyline bg-fill-available text-ribbon-ink'
                              : 'border-transparent text-ink-muted hover:text-ink',
                          )}
                        >
                          On-Budget
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          aria-pressed={!account.isOnBudget}
                          onClick={() => {
                            void handleSetAccountScope(account, false);
                          }}
                          className={cx(
                            'min-h-11 cursor-pointer rounded-control border-[1.5px] px-3 text-xs font-bold transition-colors duration-120 ease-out disabled:cursor-not-allowed disabled:opacity-50 md:min-h-9',
                            !account.isOnBudget
                              ? 'border-keyline bg-fill-warning text-ribbon-ink'
                              : 'border-transparent text-ink-muted hover:text-ink',
                          )}
                        >
                          Off-Budget
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
