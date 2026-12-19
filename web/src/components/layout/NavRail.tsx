import { ChartPie, Ellipsis, ListOrdered, PiggyBank, Wallet, type LucideIcon } from 'lucide-react';
import { useContext, useEffect, useState, type MouseEvent } from 'react';
import { jakartaMonth } from '@granary/shared';
import { api, errorMessage, isAbortError, type BudgetMonthResult } from '../../lib/api';
import { cx } from '../../lib/cx';
import { formatAgeOfMoney } from '../../lib/format';
import { useIsDesktop } from '../../lib/useIsDesktop';
import { AmountText } from '../ui/AmountText';
import type { RibbonTone } from '../ui/RibbonBadge';
import { EntryContext } from './AppShell';
import { ThemeSwitch } from './ThemeSwitch';

export type TabId = 'trans' | 'stats' | 'accounts' | 'budget' | 'more';

export interface TabDef {
  readonly id: TabId;
  readonly label: string;
  readonly path: string;
  readonly tone: RibbonTone;
  readonly icon: LucideIcon;
}

export const TABS: readonly TabDef[] = [
  { id: 'trans', label: 'Trans.', path: '/', tone: 'warning', icon: ListOrdered },
  { id: 'stats', label: 'Stats', path: '/stats', tone: 'expense', icon: ChartPie },
  { id: 'accounts', label: 'Accounts', path: '/accounts', tone: 'income', icon: Wallet },
  { id: 'budget', label: 'Budget', path: '/budget', tone: 'available', icon: PiggyBank },
  { id: 'more', label: 'More', path: '/more', tone: 'transfer', icon: Ellipsis },
];

export const TAB_FILL: Record<RibbonTone, string> = {
  income: 'bg-fill-income',
  expense: 'bg-fill-expense',
  available: 'bg-fill-available',
  warning: 'bg-fill-warning',
  transfer: 'bg-fill-transfer',
};

const TAB_DOT: Record<RibbonTone, string> = {
  income: 'bg-income',
  expense: 'bg-expense',
  available: 'bg-available',
  warning: 'bg-warning',
  transfer: 'bg-transfer',
};

/**
 * Lets modified clicks (new tab, download) fall through to the browser and routes plain clicks in-app.
 */
export function followTab(event: MouseEvent<HTMLAnchorElement>, tab: TabId, onNavigate: (tab: TabId) => void): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  event.preventDefault();
  onNavigate(tab);
}

type MetricsState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly data: BudgetMonthResult };

function useBudgetMetrics(month: string, refreshKey: number): { state: MetricsState; retry: () => void } {
  const [state, setState] = useState<MetricsState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api.budget
      .month(month, { signal: controller.signal })
      .then((data) => {
        setState({ status: 'ready', data });
      })
      .catch((error: unknown) => {
        if (isAbortError(error)) return;
        setState({ status: 'error', message: errorMessage(error) });
      });
    return () => {
      controller.abort();
    };
  }, [month, refreshKey, attempt]);

  return {
    state,
    retry: () => {
      setState({ status: 'loading' });
      setAttempt((value) => value + 1);
    },
  };
}

function formatRunway(months: number | null): string {
  return months === null ? '--' : `${months.toFixed(1)} mo`;
}

function LiveCard() {
  const { mutationVersion } = useContext(EntryContext);
  const month = jakartaMonth();
  const { state, retry } = useBudgetMetrics(month, mutationVersion);

  return (
    <section
      aria-label="Budget status"
      aria-busy={state.status === 'loading'}
      className="rounded-card border-2 border-line bg-surface px-3.5 py-2.5"
    >
      {state.status === 'error' ? (
        <div className="flex flex-col gap-2">
          <p className="text-[11px] font-bold text-ink-muted">Budget status unavailable</p>
          <p className="text-xs text-expense">{state.message}</p>
          <button
            type="button"
            onClick={retry}
            className="min-h-9 cursor-pointer rounded-control border-[1.5px] border-line-strong px-3 text-[13px] font-bold text-ink hover:border-keyline"
          >
            Retry
          </button>
        </div>
      ) : (
        <>
          <div className="text-[11px] font-bold text-ink-muted">Ready to Assign</div>
          <div className="mt-1 h-6">
            {state.status === 'ready' ? (
              <AmountText
                amount={state.data.readyToAssign}
                tone={state.data.readyToAssign < 0 ? 'expense' : 'available'}
                size="kpi"
              />
            ) : (
              <span className="font-mono text-base text-ink-muted">-</span>
            )}
          </div>
          <dl className="mt-2 flex flex-col gap-1 border-t-[1.5px] border-line pt-2 text-[11px] font-bold">
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-ink-muted">Age of Money</dt>
              <dd className="font-mono font-semibold text-ink tabular-nums">
                {state.status === 'ready' ? formatAgeOfMoney(state.data.ageOfMoney, true) : '--'}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-ink-muted">Financial Runway</dt>
              <dd className="font-mono font-semibold text-ink tabular-nums">
                {state.status === 'ready' ? formatRunway(state.data.runway.runwayMonths) : '-'}
              </dd>
            </div>
          </dl>
        </>
      )}
    </section>
  );
}

export interface NavRailProps {
  activeTab: TabId;
  onNavigate: (tab: TabId) => void;
}

export function NavRail({ activeTab, onNavigate }: NavRailProps) {
  const isDesktop = useIsDesktop();
  return (
    <aside className="hidden h-full min-h-0 flex-col gap-3.5 border-r-2 border-line bg-rail px-3.5 py-[18px] md:flex">
      <div className="flex items-center justify-between px-1.5 py-1">
        <span className="font-display text-xl font-medium">Granary</span>
        <span className="rounded-full bg-fill-warning px-2 py-[3px] font-mono text-[11px] font-bold text-ribbon-ink">
          IDR
        </span>
      </div>
      <nav aria-label="Primary" className="flex flex-col gap-1.5">
        {TABS.map((tab) => {
          const active = tab.id === activeTab;
          return (
            <a
              key={tab.id}
              href={tab.path}
              aria-current={active ? 'page' : undefined}
              onClick={(event) => {
                followTab(event, tab.id, onNavigate);
              }}
              className={cx(
                'flex items-center justify-between rounded-control border-2 px-3 py-2.5 text-sm font-bold',
                'transition-[border-color,background-color] duration-120 ease-out',
                active
                  ? 'border-keyline bg-elevated text-ink'
                  : 'border-transparent text-ink-muted hover:bg-elevated hover:text-ink',
              )}
            >
              <span>{tab.label}</span>
              <span
                aria-hidden="true"
                className={cx('size-2.5 rounded-full border-[1.5px] border-keyline', TAB_DOT[tab.tone])}
              />
            </a>
          );
        })}
      </nav>
      <div className="mt-auto flex flex-col gap-3">
        <ThemeSwitch className="self-start" />
        {isDesktop ? <LiveCard /> : null}
      </div>
    </aside>
  );
}
