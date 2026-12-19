import type { Category, CategoryType } from '@granary/shared';
import { Archive, ArchiveRestore, FolderPlus, Lock, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import { api, errorMessage, isAbortError } from '../../lib/api';
import type { CategoryTreeNode } from '../../lib/api';
import { cx } from '../../lib/cx';
import { RIBBON_NAMES, ribbonColorVar, ribbonIndexForName } from '../../lib/format';

const SYSTEM_TRANSFER_FEE_CATEGORY_ID = '20000000-0000-4000-8000-000000000999';

interface CategoryDraft {
  readonly type: CategoryType;
  readonly parentId: string | null;
  readonly name: string;
  readonly icon: string;
}

function isSystemTransferFee(category: Pick<Category, 'id'>): boolean {
  return category.id === SYSTEM_TRANSFER_FEE_CATEGORY_ID;
}

function capitalize(value: string): string {
  return value === '' ? value : `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;
}

export function CategoriesManager() {
  const { mutationVersion, notifyMutation } = useEntry();
  const [activeType, setActiveType] = useState<CategoryType>('expense');
  const [showArchived, setShowArchived] = useState(false);
  const [tree, setTree] = useState<readonly CategoryTreeNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [editingHasChildren, setEditingHasChildren] = useState(false);
  const [draft, setDraft] = useState<CategoryDraft>({
    type: 'expense',
    parentId: null,
    name: '',
    icon: '',
  });
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const nameInputId = useId();
  const parentSelectId = useId();

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    api.categories
      .list({ type: activeType, includeArchived: true }, { signal: controller.signal })
      .then((nodes) => {
        setTree(nodes);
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
  }, [activeType, mutationVersion, refreshTick]);

  const counts = useMemo(() => {
    let activeCount = 0;
    let archivedCount = 0;
    for (const parent of tree) {
      if (parent.isArchived) {
        archivedCount += 1;
      } else {
        activeCount += 1;
      }
      for (const child of parent.children) {
        if (child.isArchived) {
          archivedCount += 1;
        } else {
          activeCount += 1;
        }
      }
    }
    return { activeCount, archivedCount };
  }, [tree]);

  const rawChildCountById = useMemo(
    () => new Map<string, number>(tree.map((node) => [node.id, node.children.length])),
    [tree],
  );

  const visibleTree = useMemo(() => {
    if (showArchived) return tree;
    const filtered: CategoryTreeNode[] = [];
    for (const parent of tree) {
      if (parent.isArchived) continue;
      filtered.push({
        ...parent,
        children: parent.children.filter((child) => !child.isArchived),
      });
    }
    return filtered;
  }, [tree, showArchived]);

  const parentOptions = useMemo(
    () =>
      tree.filter(
        (node) =>
          !node.isArchived &&
          !isSystemTransferFee(node) &&
          (editingCategory === null || node.id !== editingCategory.id),
      ),
    [tree, editingCategory],
  );

  const openCreateModal = (parentId: string | null): void => {
    setEditingCategory(null);
    setEditingHasChildren(false);
    setDraft({
      type: activeType,
      parentId,
      name: '',
      icon: '',
    });
    setConfirmDelete(false);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (category: Category, hasChildren: boolean): void => {
    setEditingCategory(category);
    setEditingHasChildren(hasChildren);
    setDraft({
      type: category.type,
      parentId: category.parentId,
      name: category.name,
      icon: category.icon,
    });
    setConfirmDelete(false);
    setFormError(null);
    setModalOpen(true);
  };

  const handleToggleArchive = async (category: Category): Promise<void> => {
    if (isSystemTransferFee(category)) return;
    setBusyId(category.id);
    setError(null);
    try {
      await api.categories.update(category.id, { isArchived: !category.isArchived });
      notifyMutation();
      setRefreshTick((tick) => tick + 1);
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleSave = async (): Promise<void> => {
    const trimmedName = draft.name.trim();
    if (trimmedName === '') {
      setFormError('Category name is required.');
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      if (editingCategory === null) {
        await api.categories.create({
          type: draft.type,
          parentId: draft.parentId,
          name: trimmedName,
          icon: draft.icon,
        });
      } else if (isSystemTransferFee(editingCategory)) {
        await api.categories.update(editingCategory.id, {
          name: trimmedName,
          icon: draft.icon,
        });
      } else {
        await api.categories.update(editingCategory.id, {
          parentId: draft.parentId,
          name: trimmedName,
          icon: draft.icon,
        });
      }
      notifyMutation();
      setRefreshTick((tick) => tick + 1);
      setModalOpen(false);
    } catch (err: unknown) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (editingCategory === null || isSystemTransferFee(editingCategory)) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      await api.categories.remove(editingCategory.id);
      notifyMutation();
      setRefreshTick((tick) => tick + 1);
      setModalOpen(false);
    } catch (err: unknown) {
      setFormError(errorMessage(err));
      setConfirmDelete(false);
    } finally {
      setSaving(false);
    }
  };

  const editingIsSystem = editingCategory !== null && isSystemTransferFee(editingCategory);
  const selectedRibbon = ribbonIndexForName(draft.icon) !== null ? draft.icon.trim().toLowerCase() : 'auto';

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-end gap-3 md:justify-between">
        <div className="hidden md:block">
          <h2 className="font-display text-lg font-semibold text-ink">Categories</h2>
          <p className="text-xs text-ink-muted">
            Organize two-level income and expense categories. Archived items remain in past records in grayscale.
          </p>
        </div>

        <Button
          variant="solid"
          tone="available"
          size="sm"
          onClick={() => {
            openCreateModal(null);
          }}
        >
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          New Category
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Category type"
          className="inline-flex rounded-control border-[1.5px] border-line-strong bg-rail p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeType === 'expense'}
            onClick={() => {
              setActiveType('expense');
            }}
            className={cx(
              'min-h-11 cursor-pointer rounded-control border-[1.5px] px-4 font-display text-sm font-semibold transition-colors duration-120 ease-out md:min-h-9',
              activeType === 'expense'
                ? 'border-keyline bg-fill-expense text-ribbon-ink'
                : 'border-transparent text-ink-muted hover:text-ink',
            )}
          >
            Expense
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeType === 'income'}
            onClick={() => {
              setActiveType('income');
            }}
            className={cx(
              'min-h-11 cursor-pointer rounded-control border-[1.5px] px-4 font-display text-sm font-semibold transition-colors duration-120 ease-out md:min-h-9',
              activeType === 'income'
                ? 'border-keyline bg-fill-income text-ribbon-ink'
                : 'border-transparent text-ink-muted hover:text-ink',
            )}
          >
            Income
          </button>
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono text-xs text-ink-muted tabular-nums">
            {String(counts.activeCount)} active
          </span>
          <button
            type="button"
            aria-pressed={showArchived}
            onClick={() => {
              setShowArchived((prev) => !prev);
            }}
            className={cx(
              'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border-[1.5px] px-3.5 text-xs font-bold transition-colors duration-120 ease-out md:min-h-9',
              showArchived
                ? 'border-keyline bg-elevated text-ink'
                : 'border-line-strong bg-transparent text-ink-muted hover:border-keyline hover:text-ink',
            )}
          >
            <Archive size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>Show archived</span>
            <span className="font-mono tabular-nums">({String(counts.archivedCount)})</span>
          </button>
        </div>
      </div>

      {error !== null ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-control border-[1.5px] border-expense bg-surface px-3 py-2 text-xs font-bold text-expense"
        >
          <span>{error}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setRefreshTick((tick) => tick + 1);
            }}
          >
            Retry
          </Button>
        </div>
      ) : null}

      {loading && tree.length === 0 ? (
        <div className="flex flex-col gap-2" role="status" aria-live="polite">
          <div className="h-16 rounded-card border-2 border-line bg-surface" />
          <div className="h-16 rounded-card border-2 border-line bg-surface" />
          <div className="h-16 rounded-card border-2 border-line bg-surface" />
        </div>
      ) : visibleTree.length === 0 ? (
        <Card className="flex flex-col items-start gap-3 py-6">
          <p className="text-sm text-ink-secondary">
            No {activeType} categories match the current filter.
          </p>
          <Button
            variant="solid"
            tone="available"
            size="sm"
            onClick={() => {
              openCreateModal(null);
            }}
          >
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            Add {capitalize(activeType)} Category
          </Button>
        </Card>
      ) : (
        <Card flush>
          <ul className="divide-y divide-line">
            {visibleTree.map((parent) => {
              const protectedCat = isSystemTransferFee(parent);
              const totalChildCount = parent.children.length;

              return (
                <li key={parent.id} className="flex flex-col">
                  <div
                    className={cx(
                      'flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5',
                      parent.isArchived && 'opacity-65 grayscale',
                    )}
                  >
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                      <RibbonBadge
                        colorKey={parent.id}
                        colorName={parent.icon !== '' ? parent.icon : null}
                        archived={parent.isArchived}
                      >
                        {parent.name}
                      </RibbonBadge>

                      {totalChildCount > 0 ? (
                        <span className="font-mono text-xs text-ink-muted tabular-nums">
                          {String(totalChildCount)} sub
                        </span>
                      ) : null}

                      {protectedCat ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-line-strong bg-canvas px-2 py-0.5 text-[11px] font-bold text-ink-muted">
                          <Lock size={11} strokeWidth={1.75} aria-hidden="true" />
                          System protected
                        </span>
                      ) : null}

                      {parent.isArchived ? (
                        <span className="rounded-full border border-line-strong bg-canvas px-2 py-0.5 text-[11px] font-bold text-ink-muted">
                          Archived
                        </span>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-1">
                      {!protectedCat && !parent.isArchived ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Add subcategory under ${parent.name}`}
                          onClick={() => {
                            openCreateModal(parent.id);
                          }}
                        >
                          <FolderPlus size={15} strokeWidth={1.75} aria-hidden="true" />
                          <span className="hidden sm:inline">Sub</span>
                        </Button>
                      ) : null}

                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit ${parent.name}`}
                        onClick={() => {
                          openEditModal(parent, (rawChildCountById.get(parent.id) ?? 0) > 0);
                        }}
                      >
                        <Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
                      </Button>

                      {!protectedCat ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={busyId === parent.id}
                          aria-label={parent.isArchived ? `Restore ${parent.name}` : `Archive ${parent.name}`}
                          title={parent.isArchived ? 'Restore category' : 'Archive category'}
                          onClick={() => {
                            void handleToggleArchive(parent);
                          }}
                        >
                          {parent.isArchived ? (
                            <ArchiveRestore size={16} strokeWidth={1.75} aria-hidden="true" />
                          ) : (
                            <Archive size={16} strokeWidth={1.75} aria-hidden="true" />
                          )}
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  {protectedCat ? (
                    <p className="px-3.5 pb-2.5 text-xs text-ink-muted">
                      System Transfer Fee records fees from internal transfers and cannot be archived, reparented, or deleted.
                    </p>
                  ) : null}

                  {parent.children.length > 0 ? (
                    <ul className="border-t border-line bg-canvas/55 pl-5 sm:pl-7">
                      {parent.children.map((child) => (
                        <li
                          key={child.id}
                          className={cx(
                            'flex items-center justify-between gap-2 border-b border-line/70 px-3 py-2 last:border-b-0',
                            child.isArchived && 'opacity-65 grayscale',
                          )}
                        >
                          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                            <RibbonBadge
                              colorKey={child.id}
                              colorName={child.icon !== '' ? child.icon : null}
                              archived={child.isArchived}
                            >
                              {child.name}
                            </RibbonBadge>
                            {child.isArchived ? (
                              <span className="rounded-full border border-line-strong bg-surface px-2 py-0.5 text-[11px] font-bold text-ink-muted">
                                Archived
                              </span>
                            ) : null}
                          </div>

                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Edit ${child.name}`}
                              onClick={() => {
                                openEditModal(child, false);
                              }}
                            >
                              <Pencil size={15} strokeWidth={1.75} aria-hidden="true" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              disabled={busyId === child.id}
                              aria-label={child.isArchived ? `Restore ${child.name}` : `Archive ${child.name}`}
                              title={child.isArchived ? 'Restore subcategory' : 'Archive subcategory'}
                              onClick={() => {
                                void handleToggleArchive(child);
                              }}
                            >
                              {child.isArchived ? (
                                <ArchiveRestore size={15} strokeWidth={1.75} aria-hidden="true" />
                              ) : (
                                <Archive size={15} strokeWidth={1.75} aria-hidden="true" />
                              )}
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      <ModalSheet
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
        }}
        title={
          editingCategory === null
            ? draft.parentId === null
              ? `New ${capitalize(draft.type)} Category`
              : 'New Subcategory'
            : `Edit ${editingCategory.name}`
        }
        placement="center"
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
          className="flex flex-col gap-4"
        >
          {editingIsSystem ? (
            <div className="flex items-start gap-2 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 py-2 text-xs text-ink-secondary">
              <Lock size={14} strokeWidth={1.75} className="mt-0.5 shrink-0 text-transfer" aria-hidden="true" />
              <span>
                System Transfer Fee is protected. You may adjust its display label or ribbon color, but it cannot be archived, nested, or deleted.
              </span>
            </div>
          ) : null}

          <div className="flex flex-col gap-1.5">
            <label htmlFor={nameInputId} className="text-xs font-bold text-ink-muted">
              Category Name
            </label>
            <input
              id={nameInputId}
              type="text"
              required
              maxLength={60}
              value={draft.name}
              placeholder={draft.parentId === null ? 'e.g. Groceries' : 'e.g. Coffee'}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, name: event.target.value }));
                setFormError(null);
              }}
              className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
            />
          </div>

          {!editingIsSystem ? (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={parentSelectId} className="text-xs font-bold text-ink-muted">
                Parent Category (2-level hierarchy)
              </label>
              <select
                id={parentSelectId}
                disabled={editingHasChildren}
                value={draft.parentId ?? ''}
                onChange={(event) => {
                  const val = event.target.value;
                  setDraft((prev) => ({ ...prev, parentId: val === '' ? null : val }));
                }}
                className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink disabled:cursor-not-allowed disabled:opacity-60"
              >
                <option value="">None (Top-level category)</option>
                {parentOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
              {editingHasChildren ? (
                <p className="text-xs text-ink-muted">
                  Categories that contain subcategories must stay at the top level.
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-col gap-2">
            <span className="text-xs font-bold text-ink-muted">Ribbon Color</span>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Ribbon color">
              <button
                type="button"
                aria-pressed={selectedRibbon === 'auto'}
                onClick={() => {
                  setDraft((prev) => ({ ...prev, icon: '' }));
                }}
                className={cx(
                  'inline-flex min-h-11 cursor-pointer items-center rounded-full border-[1.5px] px-3 text-xs font-bold md:min-h-9',
                  selectedRibbon === 'auto'
                    ? 'border-keyline bg-elevated text-ink'
                    : 'border-line-strong bg-canvas text-ink-muted hover:text-ink',
                )}
              >
                Auto
              </button>
              {RIBBON_NAMES.map((ribbon, idx) => {
                const selected = selectedRibbon === ribbon;
                return (
                  <button
                    key={ribbon}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setDraft((prev) => ({ ...prev, icon: ribbon }));
                    }}
                    style={{ background: ribbonColorVar(idx) }}
                    className={cx(
                      'inline-flex min-h-11 cursor-pointer items-center rounded-full border-[1.5px] px-3 text-xs font-bold text-ribbon-ink md:min-h-9',
                      selected
                        ? 'border-keyline ring-2 ring-keyline ring-offset-2 ring-offset-surface'
                        : 'border-keyline/70',
                    )}
                  >
                    {capitalize(ribbon)}
                  </button>
                );
              })}
            </div>
          </div>

          {formError !== null ? (
            <p
              role="alert"
              className="rounded-control border-[1.5px] border-expense bg-canvas px-3 py-2 text-xs font-bold text-expense"
            >
              {formError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t-2 border-line pt-3">
            {editingCategory !== null && !editingIsSystem ? (
              <Button
                variant={confirmDelete ? 'solid' : 'outline'}
                tone="expense"
                size="md"
                disabled={saving || editingHasChildren}
                title={editingHasChildren ? 'Remove or move subcategories before deleting' : undefined}
                onClick={() => {
                  void handleDelete();
                }}
              >
                <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                {confirmDelete ? 'Confirm Delete' : 'Delete'}
              </Button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="md"
                disabled={saving}
                onClick={() => {
                  setModalOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button type="submit" variant="solid" tone="available" size="md" disabled={saving}>
                {saving ? 'Saving...' : editingCategory === null ? 'Create Category' : 'Save Category'}
              </Button>
            </div>
          </div>
        </form>
      </ModalSheet>
    </div>
  );
}
