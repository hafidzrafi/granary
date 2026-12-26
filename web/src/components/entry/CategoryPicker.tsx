import type { CategoryType } from '@granary/shared';
import { Check, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage, isAbortError, type CategoryTreeNode } from '../../lib/api';
import { cx } from '../../lib/cx';
import { Button } from '../ui/Button';
import { ModalSheet } from '../ui/ModalSheet';
import { RibbonBadge } from '../ui/RibbonBadge';

export interface CategoryPickerProps {
  open: boolean;
  onClose: () => void;
  type: CategoryType;
  selectedId: string | null;
  onSelect: (categoryId: string) => void;
  /** Optional pre-fetched tree to avoid duplicate network calls. */
  categories?: readonly CategoryTreeNode[];
  title?: string;
}

export function CategoryPicker({
  open,
  onClose,
  type,
  selectedId,
  onSelect,
  categories: providedCategories,
  title,
}: CategoryPickerProps) {
  const [fetched, setFetched] = useState<readonly CategoryTreeNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeParentId, setActiveParentId] = useState<string | null>(null);

  useEffect(() => {
    if (!open || providedCategories !== undefined) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api.categories
      .list({ type, includeArchived: false }, { signal: controller.signal })
      .then((rows) => {
        setFetched(rows);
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
  }, [open, type, providedCategories]);

  useEffect(() => {
    if (open) {
      setActiveParentId(null);
    }
  }, [open, type]);

  const nodes = useMemo(
    () => (providedCategories ?? fetched).filter((cat) => cat.type === type),
    [providedCategories, fetched, type],
  );

  const selectedParentId = useMemo(() => {
    if (selectedId === null) return null;
    for (const parent of nodes) {
      if (parent.id === selectedId) return parent.id;
      if (parent.children.some((child) => child.id === selectedId)) return parent.id;
    }
    return null;
  }, [nodes, selectedId]);

  const validActiveParentId =
    activeParentId !== null && nodes.some((node) => node.id === activeParentId) ? activeParentId : null;
  const effectiveParentId = validActiveParentId ?? selectedParentId ?? nodes[0]?.id ?? null;
  const activeParent = nodes.find((node) => node.id === effectiveParentId) ?? null;

  const choose = (id: string): void => {
    onSelect(id);
    onClose();
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={title ?? (type === 'income' ? 'Income Category' : 'Expense Category')}
      placement="center"
    >
      {error !== null ? (
        <div className="flex flex-col items-start gap-2 rounded-card border-2 border-line bg-canvas p-4">
          <p className="text-sm text-expense">{error}</p>
          <Button variant="outline" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      ) : loading ? (
        <p className="py-6 text-center text-sm text-ink-muted">Loading categories...</p>
      ) : nodes.length === 0 ? (
        <p className="py-6 text-center text-sm text-ink-muted">No active categories available.</p>
      ) : (
        <div className="grid min-h-[280px] grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] gap-3">
          <div
            role="listbox"
            aria-label="Parent categories"
            className="flex max-h-[55dvh] flex-col gap-1.5 overflow-y-auto pr-1"
          >
            {nodes.map((parent) => {
              const isFocused = parent.id === effectiveParentId;
              const isSelected = parent.id === selectedId;
              const hasChildren = parent.children.length > 0;
              return (
                <button
                  key={parent.id}
                  type="button"
                  role="option"
                  aria-selected={isFocused || isSelected}
                  onClick={() => {
                    setActiveParentId(parent.id);
                    if (!hasChildren) {
                      choose(parent.id);
                    }
                  }}
                  className={cx(
                    'flex min-h-11 w-full min-w-0 cursor-pointer items-center justify-between gap-2 overflow-hidden rounded-control border-[1.5px] px-2.5 py-2 text-left text-[13px] font-bold',
                    'transition-[border-color,background-color] duration-120 ease-out',
                    isFocused || isSelected
                      ? 'border-keyline bg-elevated text-ink'
                      : 'border-line-strong bg-canvas text-ink-secondary hover:border-keyline hover:text-ink',
                    parent.isArchived && 'opacity-65 grayscale',
                  )}
                >
                  <RibbonBadge
                    colorKey={parent.id}
                    colorName={parent.icon || null}
                    archived={parent.isArchived}
                    className="min-w-0"
                  >
                    {parent.name}
                  </RibbonBadge>
                  {hasChildren ? (
                    <ChevronRight size={16} strokeWidth={1.75} className="shrink-0 text-ink-muted" aria-hidden="true" />
                  ) : isSelected ? (
                    <Check size={16} strokeWidth={1.75} className="shrink-0 text-available" aria-hidden="true" />
                  ) : null}
                </button>
              );
            })}
          </div>

          <div className="flex max-h-[55dvh] flex-col gap-2 overflow-y-auto rounded-card border-2 border-line bg-canvas p-2.5">
            {activeParent === null ? (
              <p className="p-2 text-xs text-ink-muted">Select a category on the left.</p>
            ) : (
              <>
                <div className="flex items-center justify-between border-b-[1.5px] border-line pb-2">
                  <span className="font-display text-sm font-semibold text-ink">{activeParent.name}</span>
                  <span className="text-[11px] font-bold text-ink-muted">
                    {activeParent.children.length === 0
                      ? 'Direct'
                      : `${String(activeParent.children.length)} sub`}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    choose(activeParent.id);
                  }}
                  className={cx(
                    'flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-control border-[1.5px] px-3 py-2 text-left text-[13px] font-bold',
                    selectedId === activeParent.id
                      ? 'border-keyline bg-elevated text-ink'
                      : 'border-line-strong bg-surface text-ink-secondary hover:border-keyline hover:text-ink',
                  )}
                >
                  <span>Use {activeParent.name}</span>
                  {selectedId === activeParent.id ? (
                    <Check size={16} strokeWidth={1.75} className="shrink-0 text-available" aria-hidden="true" />
                  ) : null}
                </button>
                {activeParent.children.map((child) => {
                  const isSelected = child.id === selectedId;
                  return (
                    <button
                      key={child.id}
                      type="button"
                      onClick={() => {
                        choose(child.id);
                      }}
                      className={cx(
                        'flex min-h-11 w-full min-w-0 cursor-pointer items-center justify-between gap-2 overflow-hidden rounded-control border-[1.5px] px-3 py-2 text-left text-[13px] font-bold',
                        isSelected
                          ? 'border-keyline bg-elevated text-ink'
                          : 'border-line-strong bg-surface text-ink-secondary hover:border-keyline hover:text-ink',
                        child.isArchived && 'opacity-65 grayscale',
                      )}
                    >
                      <RibbonBadge
                        colorKey={activeParent.id}
                        colorName={child.icon || activeParent.icon || null}
                        archived={child.isArchived}
                        className="min-w-0"
                      >
                        {child.name}
                      </RibbonBadge>
                      {isSelected ? (
                        <Check size={16} strokeWidth={1.75} className="shrink-0 text-available" aria-hidden="true" />
                      ) : null}
                    </button>
                  );
                })}
              </>
            )}
          </div>
        </div>
      )}
    </ModalSheet>
  );
}
