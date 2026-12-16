import { cx } from '../../lib/cx';
import { TABS, TAB_FILL, followTab, type TabId } from './NavRail';

export interface BottomNavProps {
  activeTab: TabId;
  onNavigate: (tab: TabId) => void;
}

export function BottomNav({ activeTab, onNavigate }: BottomNavProps) {
  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t-2 border-line bg-rail pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      {TABS.map((tab) => {
        const active = tab.id === activeTab;
        const Icon = tab.icon;
        return (
          <a
            key={tab.id}
            href={tab.path}
            aria-current={active ? 'page' : undefined}
            onClick={(event) => {
              followTab(event, tab.id, onNavigate);
            }}
            className={cx(
              'flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-bold',
              active ? 'text-ink' : 'text-ink-muted',
            )}
          >
            <span
              className={cx(
                'grid h-7 w-12 place-items-center rounded-full border-[1.5px]',
                'transition-[border-color,background-color] duration-120 ease-out',
                active ? cx('border-keyline text-ribbon-ink', TAB_FILL[tab.tone]) : 'border-transparent',
              )}
            >
              <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
            </span>
            <span>{tab.label}</span>
          </a>
        );
      })}
    </nav>
  );
}
