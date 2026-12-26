import { useCallback, useEffect, useState } from 'react';
import { EntryPanel } from './components/entry/EntryPanel';
import { AppShell, useEntry } from './components/layout/AppShell';
import { TABS, type TabId } from './components/layout/NavRail';
import { ModalSheet } from './components/ui/ModalSheet';
import { cancelPendingModalUnwind } from './lib/modalHistory';
import { hydrateTheme } from './lib/theme';
import { AccountsScreen } from './screens/accounts/AccountsScreen';
import { BudgetScreen } from './screens/budget/BudgetScreen';
import { MoreScreen } from './screens/more/MoreScreen';
import { StatsScreen } from './screens/stats/StatsScreen';
import { TransScreen } from './screens/trans/TransScreen';

const PATH_TO_TAB = new Map<string, TabId>(TABS.map((tab) => [tab.path, tab.id]));
const TAB_TO_PATH = new Map<TabId, string>(TABS.map((tab) => [tab.id, tab.path]));

function tabFromLocation(): TabId {
  if (typeof window === 'undefined') return 'trans';
  const normalized = window.location.pathname.replace(/\/+$/, '') || '/';
  return PATH_TO_TAB.get(normalized) ?? 'trans';
}

function ActiveWorkspace({ activeTab }: { activeTab: Exclude<TabId, 'trans'> }) {
  const { request, openEntry, closeEntry } = useEntry();

  const handleSelectTx = useCallback(
    (transactionId: string) => {
      openEntry({ mode: 'edit', transactionId });
    },
    [openEntry],
  );

  return (
    <>
      {activeTab === 'stats' ? <StatsScreen onSelectTx={handleSelectTx} /> : null}
      {activeTab === 'accounts' ? <AccountsScreen onSelectTx={handleSelectTx} /> : null}
      {activeTab === 'budget' ? <BudgetScreen /> : null}
      {activeTab === 'more' ? <MoreScreen /> : null}

      <ModalSheet
        open={request !== null}
        onClose={closeEntry}
        title={request?.mode === 'edit' ? 'Edit Entry' : 'New Entry'}
        placement="side"
        mobilePresentation="fullscreen"
      >
        {request !== null ? <EntryPanel variant="sheet" /> : null}
      </ModalSheet>
    </>
  );
}

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>(tabFromLocation);
  const [tabResetVersion, setTabResetVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void hydrateTheme(controller.signal);
    return () => {
      controller.abort();
    };
  }, []);

  useEffect(() => {
    const onPopState = (): void => {
      setActiveTab(tabFromLocation());
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
    };
  }, []);

  const navigate = useCallback(
    (tab: TabId) => {
      if (tab === activeTab) {
        setTabResetVersion((version) => version + 1);
        return;
      }
      cancelPendingModalUnwind();
      setActiveTab(tab);
      const nextPath = TAB_TO_PATH.get(tab) ?? '/';
      if (window.location.pathname !== nextPath) {
        window.history.pushState(null, '', nextPath);
      }
    },
    [activeTab],
  );

  return (
    <AppShell
      activeTab={activeTab}
      onNavigate={navigate}
      tabResetVersion={tabResetVersion}
      renderTrans={() => <TransScreen />}
    >
      {activeTab !== 'trans' ? <ActiveWorkspace activeTab={activeTab} /> : null}
    </AppShell>
  );
}
