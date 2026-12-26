import {
  ArrowLeft,
  ArrowLeftRight,
  Bookmark,
  ChevronRight,
  Repeat,
  SlidersHorizontal,
  Tags,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { cx } from '../../lib/cx';
import { BookmarksManager } from './BookmarksManager';
import { CategoriesManager } from './CategoriesManager';
import { DataAndSettingsPanel } from './DataAndSettingsPanel';
import { SchedulesManager } from './SchedulesManager';
import { TransferExpenseManager } from './TransferExpenseManager';

export type MoreSectionId =
  | 'categories'
  | 'transfer-expense'
  | 'schedules'
  | 'bookmarks'
  | 'settings';

interface MoreSectionItem {
  readonly id: MoreSectionId;
  readonly label: string;
  readonly description: string;
  readonly icon: LucideIcon;
  readonly dotClass: string;
}

interface MoreSectionGroup {
  readonly id: string;
  readonly label: string;
  readonly items: readonly MoreSectionItem[];
}

const SECTION_GROUPS: readonly MoreSectionGroup[] = [
  {
    id: 'ledger',
    label: 'Ledger Structure',
    items: [
      {
        id: 'categories',
        label: 'Categories',
        description: 'Two-level income & expense categories and archive state',
        icon: Tags,
        dotClass: 'bg-fill-expense',
      },
      {
        id: 'transfer-expense',
        label: 'Transfer-Expense',
        description: 'On-budget and off-budget account transfer rules',
        icon: ArrowLeftRight,
        dotClass: 'bg-fill-transfer',
      },
      {
        id: 'schedules',
        label: 'Repeat Schedules',
        description: 'Recurring transactions across 14 repeat cadences',
        icon: Repeat,
        dotClass: 'bg-fill-warning',
      },
      {
        id: 'bookmarks',
        label: 'Bookmarks',
        description: 'Saved transaction templates and display order',
        icon: Bookmark,
        dotClass: 'bg-fill-income',
      },
    ],
  },
  {
    id: 'preferences',
    label: 'Preferences & Data',
    items: [
      {
        id: 'settings',
        label: 'Settings & Data',
        description: 'Theme, month start day, runway burn, Excel & SQLite backup',
        icon: SlidersHorizontal,
        dotClass: 'bg-fill-available',
      },
    ],
  },
];

const ALL_SECTIONS: readonly MoreSectionItem[] = SECTION_GROUPS.flatMap((group) => group.items);

function renderSection(section: MoreSectionId) {
  switch (section) {
    case 'categories':
      return <CategoriesManager />;
    case 'transfer-expense':
      return <TransferExpenseManager />;
    case 'schedules':
      return <SchedulesManager />;
    case 'bookmarks':
      return <BookmarksManager />;
    case 'settings':
      return <DataAndSettingsPanel />;
  }
}

export function MoreScreen() {
  const { tabResetVersion } = useEntry();
  const [activeSection, setActiveSection] = useState<MoreSectionId>('categories');
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  useEffect(() => {
    if (tabResetVersion === 0) return;
    setMobileDetailOpen(false);
  }, [tabResetVersion]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [mobileDetailOpen, activeSection]);

  const activeMeta = ALL_SECTIONS.find((item) => item.id === activeSection) ?? ALL_SECTIONS[0];

  const handleSelectSection = (id: MoreSectionId): void => {
    setActiveSection(id);
    setMobileDetailOpen(true);
  };

  return (
    <div className="grid h-full min-h-0 flex-1 grid-cols-1 md:grid-cols-[260px_minmax(0,1fr)]">
      <aside
        aria-label="More sections"
        className={cx(
          'min-h-0 flex-col gap-4 overflow-y-auto bg-canvas p-4 pb-24 md:flex md:border-r-2 md:border-line md:bg-rail md:pb-4',
          mobileDetailOpen ? 'hidden md:flex' : 'flex',
        )}
      >
        <div className="px-1">
          <h1 className="font-display text-[21px] leading-tight font-semibold text-ink">More</h1>
          <p className="text-xs text-ink-muted">
            Configure categories, transfer rules, repeat schedules, bookmarks, and backups.
          </p>
        </div>

        <nav className="flex flex-col gap-4" aria-label="More workspace navigation">
          {SECTION_GROUPS.map((group) => (
            <div key={group.id} className="flex flex-col gap-2">
              <span className="px-1 text-[11px] font-bold uppercase tracking-wide text-ink-muted">
                {group.label}
              </span>

              <Card flush className="md:border-0 md:bg-transparent">
                <ul className="divide-y divide-line md:space-y-1 md:divide-y-0">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const selected = activeSection === item.id;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          aria-current={selected ? 'page' : undefined}
                          onClick={() => {
                            handleSelectSection(item.id);
                          }}
                          className={cx(
                            'flex min-h-14 w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors duration-120 ease-out md:min-h-11 md:rounded-control md:border-[1.5px] md:px-3 md:py-2',
                            selected
                              ? 'bg-elevated text-ink md:border-keyline md:bg-elevated'
                              : 'bg-surface text-ink hover:bg-elevated/60 md:border-transparent md:bg-transparent md:text-ink-secondary md:hover:bg-elevated/70 md:hover:text-ink',
                          )}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-3">
                            <span
                              className={cx(
                                'grid size-9 shrink-0 place-items-center rounded-control border-[1.5px]',
                                selected
                                  ? 'border-keyline bg-canvas text-ink'
                                  : 'border-line-strong bg-canvas text-ink-muted',
                              )}
                            >
                              <Icon size={17} strokeWidth={1.75} aria-hidden="true" />
                            </span>

                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate font-display text-sm font-semibold">
                                  {item.label}
                                </span>
                                <span
                                  aria-hidden="true"
                                  className={cx('size-2 shrink-0 rounded-full border border-keyline', item.dotClass)}
                                />
                              </div>
                              <p className="line-clamp-2 text-xs text-ink-muted md:hidden">
                                {item.description}
                              </p>
                            </div>
                          </div>

                          <ChevronRight
                            size={18}
                            strokeWidth={1.75}
                            className="shrink-0 text-ink-muted md:hidden"
                            aria-hidden="true"
                          />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            </div>
          ))}
        </nav>
      </aside>

      <section
        aria-label={activeMeta?.label ?? 'More detail'}
        className={cx(
          'min-h-0 flex-1 flex-col overflow-y-auto',
          mobileDetailOpen ? 'flex' : 'hidden md:flex',
        )}
      >
        {mobileDetailOpen ? (
          <div className="sticky top-0 z-10 flex items-center gap-2 border-b-2 border-line bg-rail px-3 py-2 md:hidden">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setMobileDetailOpen(false);
              }}
            >
              <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
              More
            </Button>
            <h1 className="truncate font-display text-[21px] leading-tight font-semibold text-ink">
              {activeMeta?.label ?? 'More'}
            </h1>
          </div>
        ) : null}

        <div className="mx-auto w-full max-w-4xl p-4 pb-24 md:p-6 md:pb-8">
          {renderSection(activeSection)}
        </div>
      </section>
    </div>
  );
}
