import { Plus } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { BottomNav } from './BottomNav';
import { NavRail, type TabId } from './NavRail';
import { TopBar } from './TopBar';

export type EntryRequest = {
  mode: 'new' | 'edit';
  transactionId?: string;
};

export interface EntryContextValue {
  readonly request: EntryRequest | null;
  readonly openEntry: (req: EntryRequest) => void;
  readonly closeEntry: () => void;
  readonly mutationVersion: number;
  readonly notifyMutation: () => void;
}

const noop = (): void => {};

export const EntryContext = createContext<EntryContextValue>({
  request: null,
  openEntry: noop,
  closeEntry: noop,
  mutationVersion: 0,
  notifyMutation: noop,
});

export function useEntry(): EntryContextValue {
  return useContext(EntryContext);
}

export interface TransSlotProps {
  readonly request: EntryRequest | null;
  readonly openEntry: (req: EntryRequest) => void;
  readonly closeEntry: () => void;
  readonly mutationVersion: number;
  readonly notifyMutation: () => void;
}

export interface AppShellProps {
  activeTab: TabId;
  onNavigate: (tab: TabId) => void;
  /** Render prop for the `Trans.` workspace and its right/mobile Entry panel. */
  renderTrans?: (slot: TransSlotProps) => ReactNode;
  children?: ReactNode;
}

function TransPlaceholder({ request, openEntry, closeEntry }: TransSlotProps) {
  return (
    <div className="grid h-full min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,1fr)_364px]">
      <section className="flex min-h-0 flex-col items-start justify-center gap-3 p-6 md:border-r-2 md:border-line">
        <h1 className="font-display text-xl font-semibold text-ink">Transactions</h1>
        <p className="max-w-md text-sm text-ink-secondary">
          Daily, calendar, monthly, total, and note views mount here.
        </p>
        <button
          type="button"
          onClick={() => {
            openEntry({ mode: 'new' });
          }}
          className="min-h-11 cursor-pointer rounded-control border-[1.5px] border-keyline bg-fill-available px-4 font-display text-sm font-semibold text-ribbon-ink"
        >
          New Entry
        </button>
      </section>
      <aside className="hidden min-h-0 flex-col gap-3 bg-rail p-4 md:flex">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-ink">
            {request?.mode === 'edit' ? 'Edit Entry' : 'Quick Entry'}
          </h2>
          {request !== null ? (
            <button
              type="button"
              onClick={closeEntry}
              className="min-h-9 cursor-pointer rounded-control border-[1.5px] border-line-strong px-3 text-xs font-bold text-ink-muted hover:text-ink"
            >
              Reset
            </button>
          ) : null}
        </div>
        <p className="text-sm text-ink-muted">
          {request === null
            ? 'Ready for the entry inspector slot.'
            : `Active request: ${request.mode}${request.transactionId ? ` (${request.transactionId})` : ''}`}
        </p>
      </aside>
    </div>
  );
}

export function AppShell({ activeTab, onNavigate, renderTrans, children }: AppShellProps) {
  const [request, setRequest] = useState<EntryRequest | null>(null);
  const [mutationVersion, setMutationVersion] = useState(0);

  const openEntry = useCallback((req: EntryRequest) => {
    setRequest(req);
  }, []);

  const closeEntry = useCallback(() => {
    setRequest(null);
  }, []);

  const notifyMutation = useCallback(() => {
    setMutationVersion((version) => version + 1);
  }, []);

  const contextValue = useMemo<EntryContextValue>(
    () => ({
      request,
      openEntry,
      closeEntry,
      mutationVersion,
      notifyMutation,
    }),
    [request, openEntry, closeEntry, mutationVersion, notifyMutation],
  );

  const slotProps: TransSlotProps = {
    request,
    openEntry,
    closeEntry,
    mutationVersion,
    notifyMutation,
  };

  return (
    <EntryContext.Provider value={contextValue}>
      <div className="grid min-h-dvh grid-cols-1 bg-canvas text-ink md:h-dvh md:grid-cols-[212px_minmax(0,1fr)] md:overflow-hidden">
        <NavRail activeTab={activeTab} onNavigate={onNavigate} />
        <div className="flex min-h-0 min-w-0 flex-col pb-[calc(3.5rem+env(safe-area-inset-bottom))] md:pb-0">
          <TopBar />
          <main className="flex min-h-0 flex-1 flex-col overflow-y-auto md:overflow-hidden">
            {activeTab === 'trans'
              ? (renderTrans ? renderTrans(slotProps) : <TransPlaceholder {...slotProps} />)
              : children}
          </main>
        </div>
        <BottomNav activeTab={activeTab} onNavigate={onNavigate} />
        <button
          type="button"
          aria-label="New transaction"
          onClick={() => {
            if (activeTab !== 'trans') {
              onNavigate('trans');
            }
            openEntry({ mode: 'new' });
          }}
          className="fixed right-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 grid size-14 cursor-pointer place-items-center rounded-full border-2 border-keyline bg-fill-available text-ribbon-ink transition-transform duration-120 ease-out active:scale-95 md:hidden"
        >
          <Plus size={24} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
    </EntryContext.Provider>
  );
}
