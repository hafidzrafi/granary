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

export interface AppShellProps {
  activeTab: TabId;
  onNavigate: (tab: TabId) => void;
  /** Render prop for the `Trans.` workspace and its right/mobile Entry panel. */
  renderTrans?: () => ReactNode;
  children?: ReactNode;
}

export function AppShell({ activeTab, onNavigate, renderTrans, children }: AppShellProps) {
  const [request, setRequest] = useState<EntryRequest | null>(null);
  const [prevTab, setPrevTab] = useState<TabId>(activeTab);
  const [mutationVersion, setMutationVersion] = useState(0);

  if (prevTab !== activeTab) {
    setPrevTab(activeTab);
    if (request !== null) {
      setRequest(null);
    }
  }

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

  return (
    <EntryContext.Provider value={contextValue}>
      <div className="grid min-h-dvh grid-cols-1 bg-canvas text-ink md:h-dvh md:grid-cols-[212px_minmax(0,1fr)] md:overflow-hidden">
        <NavRail activeTab={activeTab} onNavigate={onNavigate} />
        <div className="flex min-h-0 min-w-0 flex-col pb-[calc(3.5rem+env(safe-area-inset-bottom))] md:pb-0">
          <TopBar />
          <main className="flex min-h-0 flex-1 flex-col overflow-y-auto md:overflow-hidden">
            {activeTab === 'trans' ? (renderTrans ? renderTrans() : null) : children}
          </main>
        </div>
        <BottomNav activeTab={activeTab} onNavigate={onNavigate} />
        <button
          type="button"
          aria-label="New transaction"
          onClick={() => {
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
