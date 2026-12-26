import { AlertTriangle, Plus, RefreshCw, X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { BottomNav } from './BottomNav';
import { NavRail, type TabId } from './NavRail';
import { TopBar } from './TopBar';

export const SESSION_EXPIRED_EVENT = 'granary:session-expired';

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
  readonly fabSuppressed: boolean;
  readonly setFabSuppressed: (suppressed: boolean) => void;
  readonly tabResetVersion: number;
}

const noop = (): void => {};

export const EntryContext = createContext<EntryContextValue>({
  request: null,
  openEntry: noop,
  closeEntry: noop,
  mutationVersion: 0,
  notifyMutation: noop,
  fabSuppressed: false,
  setFabSuppressed: noop,
  tabResetVersion: 0,
});

export function useEntry(): EntryContextValue {
  return useContext(EntryContext);
}

export interface AppShellProps {
  activeTab: TabId;
  onNavigate: (tab: TabId) => void;
  tabResetVersion?: number;
  /** Render prop for the `Trans.` workspace and its right/mobile Entry panel. */
  renderTrans?: () => ReactNode;
  children?: ReactNode;
}

export function AppShell({
  activeTab,
  onNavigate,
  tabResetVersion = 0,
  renderTrans,
  children,
}: AppShellProps) {
  const mainRef = useRef<HTMLElement | null>(null);
  const [request, setRequest] = useState<EntryRequest | null>(null);
  const [prevTab, setPrevTab] = useState<TabId>(activeTab);
  const [mutationVersion, setMutationVersion] = useState(0);
  const [fabSuppressed, setFabSuppressedState] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);

  if (prevTab !== activeTab) {
    setPrevTab(activeTab);
    if (request !== null) {
      setRequest(null);
    }
    if (fabSuppressed) {
      setFabSuppressedState(false);
    }
  }

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0, behavior: 'instant' });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [activeTab, tabResetVersion]);

  useEffect(() => {
    const handleSessionExpired = (): void => {
      setSessionExpired(true);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
    return () => {
      window.removeEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
    };
  }, []);

  const openEntry = useCallback((req: EntryRequest) => {
    setRequest(req);
  }, []);

  const closeEntry = useCallback(() => {
    setRequest(null);
  }, []);

  const notifyMutation = useCallback(() => {
    setMutationVersion((version) => version + 1);
  }, []);

  const setFabSuppressed = useCallback((suppressed: boolean) => {
    setFabSuppressedState(suppressed);
  }, []);

  const contextValue = useMemo<EntryContextValue>(
    () => ({
      request,
      openEntry,
      closeEntry,
      mutationVersion,
      notifyMutation,
      fabSuppressed,
      setFabSuppressed,
      tabResetVersion,
    }),
    [
      request,
      openEntry,
      closeEntry,
      mutationVersion,
      notifyMutation,
      fabSuppressed,
      setFabSuppressed,
      tabResetVersion,
    ],
  );

  return (
    <EntryContext.Provider value={contextValue}>
      <div className="grid min-h-dvh grid-cols-1 bg-canvas text-ink md:h-dvh md:grid-cols-[212px_minmax(0,1fr)] md:overflow-hidden">
        <NavRail activeTab={activeTab} onNavigate={onNavigate} />
        <div className="flex min-h-0 min-w-0 flex-col pb-[calc(3.5rem+env(safe-area-inset-bottom))] md:pb-0">
          {sessionExpired ? (
            <div
              role="alert"
              className="sticky top-0 z-40 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b-2 border-keyline bg-fill-expense px-4 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] text-ribbon-ink md:pt-2"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
                <span className="text-xs font-bold sm:text-[13px]">
                  Session expired. Reload to sign in again.
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    window.location.reload();
                  }}
                  className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-control border-[1.5px] border-keyline bg-surface px-3 text-xs font-bold text-ink transition-[border-color,background-color,transform] duration-120 ease-out hover:bg-elevated active:scale-[0.97] md:min-h-9"
                >
                  <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
                  <span>Reload &amp; Sign In</span>
                </button>
                <button
                  type="button"
                  aria-label="Dismiss session alert"
                  onClick={() => {
                    setSessionExpired(false);
                  }}
                  className="inline-flex size-11 cursor-pointer items-center justify-center rounded-control border-[1.5px] border-transparent text-ribbon-ink transition-colors duration-120 ease-out hover:border-keyline md:size-9"
                >
                  <X size={18} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}
          <TopBar />
          <main ref={mainRef} className="flex min-h-0 flex-1 flex-col overflow-y-auto md:overflow-hidden">
            {activeTab === 'trans' ? (renderTrans ? renderTrans() : null) : children}
          </main>
        </div>
        <BottomNav activeTab={activeTab} onNavigate={onNavigate} />
        {activeTab === 'trans' && !fabSuppressed ? (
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
        ) : null}
      </div>
    </EntryContext.Provider>
  );
}
