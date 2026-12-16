import { addMonths, jakartaMonth } from '@granary/shared';
import { ChevronLeft, ChevronRight, Search, SlidersHorizontal } from 'lucide-react';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { EntryPanel } from '../../components/entry/EntryPanel';
import { useEntry } from '../../components/layout/AppShell';
import { Button } from '../../components/ui/Button';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { cx } from '../../lib/cx';
import { formatMonthLabel } from '../../lib/format';
import { FilterScreen } from '../search/FilterScreen';
import { SearchDrawer } from '../search/SearchDrawer';
import { CalendarView } from './CalendarView';
import { DailyView } from './DailyView';
import { MonthlyView } from './MonthlyView';
import { NoteView } from './NoteView';
import { TotalView } from './TotalView';

export type TransSubTab = 'daily' | 'calendar' | 'monthly' | 'total' | 'note';

const SUB_TABS: readonly { readonly id: TransSubTab; readonly label: string }[] = [
  { id: 'daily', label: 'Daily' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'total', label: 'Total' },
  { id: 'note', label: 'Note' },
];

const DESKTOP_MEDIA = '(min-width: 768px)';

function subscribeDesktop(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const mq = window.matchMedia(DESKTOP_MEDIA);
  mq.addEventListener('change', callback);
  return () => {
    mq.removeEventListener('change', callback);
  };
}

function getDesktopSnapshot(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(DESKTOP_MEDIA).matches;
}

function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribeDesktop, getDesktopSnapshot, () => true);
}

export function TransScreen() {
  const { request, openEntry, closeEntry } = useEntry();
  const isDesktop = useIsDesktop();

  const [month, setMonth] = useState<string>(() => jakartaMonth());
  const [subTab, setSubTab] = useState<TransSubTab>('daily');
  const [searchOpen, setSearchOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);

  const year = Number(month.slice(0, 4));
  const monthPart = month.slice(5, 7);

  const stepPeriod = useCallback(
    (delta: number) => {
      setMonth((current) => addMonths(current, subTab === 'monthly' ? delta * 12 : delta));
    },
    [subTab],
  );

  const handleChangeYear = useCallback(
    (nextYear: number) => {
      setMonth(`${String(nextYear).padStart(4, '0')}-${monthPart}`);
    },
    [monthPart],
  );

  const handleSelectMonth = useCallback((nextMonth: string) => {
    setMonth(nextMonth);
    setSubTab('daily');
  }, []);

  const handleSelectTx = useCallback(
    (transactionId: string) => {
      openEntry({ mode: 'edit', transactionId });
    },
    [openEntry],
  );

  const showInlineInspector = isDesktop && subTab !== 'calendar';
  const showSheetInspector = !showInlineInspector && request !== null;

  return (
    <div
      className={cx(
        'grid min-h-0 flex-1 grid-cols-1',
        showInlineInspector && 'md:grid-cols-[minmax(0,1fr)_364px]',
      )}
    >
      <div
        className={cx(
          'flex min-h-0 min-w-0 flex-col',
          showInlineInspector && 'md:border-r-2 md:border-line',
        )}
      >
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b-2 border-line bg-rail px-4 py-2.5 md:px-5">
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost"
              size="icon"
              aria-label={subTab === 'monthly' ? 'Previous year' : 'Previous month'}
              onClick={() => {
                stepPeriod(-1);
              }}
            >
              <ChevronLeft size={18} strokeWidth={1.75} aria-hidden="true" />
            </Button>
            <h1 className="min-w-[7rem] text-center font-display text-[21px] leading-tight font-semibold text-ink">
              {subTab === 'monthly' ? (
                <span className="font-mono tabular-nums">{String(year)}</span>
              ) : (
                formatMonthLabel(month)
              )}
            </h1>
            <Button
              variant="ghost"
              size="icon"
              aria-label={subTab === 'monthly' ? 'Next year' : 'Next month'}
              onClick={() => {
                stepPeriod(1);
              }}
            >
              <ChevronRight size={18} strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </div>

          <div
            role="tablist"
            aria-label="Transactions views"
            className="order-3 flex w-full items-center gap-1 overflow-x-auto pb-0.5 md:order-2 md:w-auto md:gap-1.5 md:pb-0"
          >
            {SUB_TABS.map((tab) => {
              const active = tab.id === subTab;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setSubTab(tab.id);
                  }}
                  className={cx(
                    'min-h-11 shrink-0 cursor-pointer rounded-full border-[1.5px] px-2.5 text-xs font-bold md:min-h-8 md:px-3',
                    'transition-[border-color,background-color] duration-120 ease-out',
                    active
                      ? 'border-keyline bg-fill-warning text-ribbon-ink'
                      : 'border-line-strong bg-surface text-ink-muted hover:border-keyline hover:text-ink',
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="order-2 flex items-center gap-1.5 md:order-3">
            <button
              type="button"
              aria-label="Search transactions"
              onClick={() => {
                setSearchOpen(true);
              }}
              className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-full border-[1.5px] border-line-strong bg-surface px-2.5 text-xs font-bold text-ink-muted transition-[border-color,color] duration-120 ease-out hover:border-keyline hover:text-ink sm:px-3 md:min-h-8 md:min-w-0"
            >
              <Search size={16} strokeWidth={1.75} aria-hidden="true" />
              <span className="hidden sm:inline">Search</span>
            </button>
            <button
              type="button"
              aria-label="Filter summary"
              onClick={() => {
                setFilterOpen(true);
              }}
              className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-full border-[1.5px] border-line-strong bg-surface px-2.5 text-xs font-bold text-ink-muted transition-[border-color,color] duration-120 ease-out hover:border-keyline hover:text-ink sm:px-3 md:min-h-8 md:min-w-0"
            >
              <SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
              <span className="hidden sm:inline">Filter</span>
            </button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <h2 className="sr-only text-base">
            {SUB_TABS.find((tab) => tab.id === subTab)?.label ?? 'Transactions'} view
          </h2>
          {subTab === 'daily' ? <DailyView month={month} onSelectTx={handleSelectTx} /> : null}
          {subTab === 'calendar' ? <CalendarView month={month} onSelectTx={handleSelectTx} /> : null}
          {subTab === 'monthly' ? (
            <MonthlyView
              year={year}
              onChangeYear={handleChangeYear}
              onSelectMonth={handleSelectMonth}
            />
          ) : null}
          {subTab === 'total' ? <TotalView month={month} /> : null}
          {subTab === 'note' ? <NoteView month={month} /> : null}
        </div>
      </div>

      {showInlineInspector ? (
        <aside
          aria-label="Transaction entry"
          className="hidden min-h-0 flex-col bg-rail p-[18px] md:flex"
        >
          <EntryPanel variant="inline" />
        </aside>
      ) : null}

      <ModalSheet
        open={showSheetInspector}
        onClose={closeEntry}
        title={request?.mode === 'edit' ? 'Edit Entry' : 'New Entry'}
        placement={isDesktop ? 'side' : 'center'}
      >
        {showSheetInspector ? <EntryPanel variant="sheet" /> : null}
      </ModalSheet>

      <SearchDrawer
        open={searchOpen}
        onClose={() => {
          setSearchOpen(false);
        }}
        onSelectTx={(id) => {
          setSearchOpen(false);
          handleSelectTx(id);
        }}
      />

      <FilterScreen
        open={filterOpen}
        month={month}
        onClose={() => {
          setFilterOpen(false);
        }}
      />
    </div>
  );
}
