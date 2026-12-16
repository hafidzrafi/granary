import { useCallback, useEffect, useState } from 'react';
import { AppShell } from './components/layout/AppShell';
import { TABS, type TabId } from './components/layout/NavRail';
import { Button } from './components/ui/Button';
import { Card } from './components/ui/Card';
import { hydrateTheme } from './lib/theme';
import { TransScreen } from './screens/trans/TransScreen';

const PATH_TO_TAB = new Map<string, TabId>(TABS.map((tab) => [tab.path, tab.id]));
const TAB_TO_PATH = new Map<TabId, string>(TABS.map((tab) => [tab.id, tab.path]));

const PLACEHOLDERS: Record<Exclude<TabId, 'trans'>, { readonly title: string; readonly summary: string }> = {
  stats: {
    title: 'Stats',
    summary: 'Cashflow breakdowns, category shares, and 8-month spending trends will appear here.',
  },
  accounts: {
    title: 'Accounts',
    summary: 'Asset and liability balances, net worth totals, and per-account ledgers will appear here.',
  },
  budget: {
    title: 'Budget',
    summary: 'Monthly zero-based envelopes, rollovers, and money moves will appear here.',
  },
  more: {
    title: 'More',
    summary: 'Categories, transfer rules, repeat schedules, bookmarks, and backups will appear here.',
  },
};

function tabFromLocation(): TabId {
  if (typeof window === 'undefined') return 'trans';
  const normalized = window.location.pathname.replace(/\/+$/, '') || '/';
  return PATH_TO_TAB.get(normalized) ?? 'trans';
}

function PlaceholderView({
  tab,
  onOpenTrans,
}: {
  tab: Exclude<TabId, 'trans'>;
  onOpenTrans: () => void;
}) {
  const def = TABS.find((item) => item.id === tab);
  const Icon = def?.icon;
  const copy = PLACEHOLDERS[tab];

  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <Card className="flex w-full max-w-md flex-col items-start gap-3 p-5">
        <div className="flex items-center gap-2.5">
          {Icon ? (
            <span className="grid size-9 place-items-center rounded-control border-[1.5px] border-line-strong bg-elevated text-ink">
              <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
            </span>
          ) : null}
          <h1 className="font-display text-lg font-semibold text-ink">{copy.title}</h1>
        </div>
        <p className="text-sm text-ink-secondary">{copy.summary}</p>
        <Button variant="outline" size="sm" onClick={onOpenTrans}>
          Go to Trans.
        </Button>
      </Card>
    </div>
  );
}

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>(tabFromLocation);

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

  const navigate = useCallback((tab: TabId) => {
    setActiveTab(tab);
    const nextPath = TAB_TO_PATH.get(tab) ?? '/';
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
  }, []);

  return (
    <AppShell
      activeTab={activeTab}
      onNavigate={navigate}
      renderTrans={() => <TransScreen />}
    >
      {activeTab !== 'trans' ? (
        <PlaceholderView
          tab={activeTab}
          onOpenTrans={() => {
            navigate('trans');
          }}
        />
      ) : null}
    </AppShell>
  );
}
