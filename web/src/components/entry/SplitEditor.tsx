import type { CategoryType } from '@granary/shared';
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { CategoryTreeNode } from '../../lib/api';
import { calculatorValue, createCalculatorState, type CalculatorState } from '../../lib/calculator';
import { formatRupiah } from '../../lib/format';
import { AmountText } from '../ui/AmountText';
import { Button } from '../ui/Button';
import { ModalSheet } from '../ui/ModalSheet';
import { RibbonBadge } from '../ui/RibbonBadge';
import { AmountKeypadSheet } from './AmountKeypad';
import { CategoryPicker } from './CategoryPicker';

export interface SplitDraftLine {
  readonly localId: string;
  readonly categoryId: string;
  readonly amount: number;
  readonly note: string;
}

export interface SplitEditorProps {
  open: boolean;
  onClose: () => void;
  type: CategoryType;
  parentAmount: number;
  lines: readonly SplitDraftLine[];
  categories: readonly CategoryTreeNode[];
  onApply: (lines: readonly SplitDraftLine[]) => void;
  onClearSplits: () => void;
}

function makeLocalId(seed: number): string {
  return `split-${String(Date.now())}-${String(seed)}`;
}

export function isSplitValid(parentAmount: number, lines: readonly SplitDraftLine[]): boolean {
  if (parentAmount <= 0 || lines.length < 2) return false;
  let total = 0;
  for (const line of lines) {
    if (line.categoryId === '' || !Number.isSafeInteger(line.amount) || line.amount <= 0) {
      return false;
    }
    total += line.amount;
  }
  return total === parentAmount;
}

export function SplitEditor({
  open,
  onClose,
  type,
  parentAmount,
  lines: initialLines,
  categories,
  onApply,
  onClearSplits,
}: SplitEditorProps) {
  const [draft, setDraft] = useState<readonly SplitDraftLine[]>(() =>
    initialLines.length >= 2
      ? initialLines
      : [
          { localId: makeLocalId(1), categoryId: '', amount: Math.floor(parentAmount / 2), note: '' },
          {
            localId: makeLocalId(2),
            categoryId: '',
            amount: Math.max(0, parentAmount - Math.floor(parentAmount / 2)),
            note: '',
          },
        ],
  );
  const [catTargetId, setCatTargetId] = useState<string | null>(null);
  const [amtTargetId, setAmtTargetId] = useState<string | null>(null);
  const [amtCalc, setAmtCalc] = useState<CalculatorState>(() => createCalculatorState(0));

  useEffect(() => {
    if (!open) return;
    if (initialLines.length >= 2) {
      setDraft(initialLines);
    } else {
      const firstHalf = Math.floor(parentAmount / 2);
      setDraft([
        { localId: makeLocalId(1), categoryId: '', amount: firstHalf, note: '' },
        { localId: makeLocalId(2), categoryId: '', amount: Math.max(0, parentAmount - firstHalf), note: '' },
      ]);
    }
  }, [open, initialLines, parentAmount]);

  const categoryLabels = useMemo(() => {
    const map = new Map<string, { label: string; colorKey: string; colorName: string | null; archived: boolean }>();
    for (const parent of categories) {
      map.set(parent.id, {
        label: parent.name,
        colorKey: parent.id,
        colorName: parent.icon || null,
        archived: parent.isArchived,
      });
      for (const child of parent.children) {
        map.set(child.id, {
          label: `${parent.name} > ${child.name}`,
          colorKey: parent.id,
          colorName: child.icon || parent.icon || null,
          archived: child.isArchived,
        });
      }
    }
    return map;
  }, [categories]);

  const allocated = useMemo(() => draft.reduce((sum, line) => sum + line.amount, 0), [draft]);
  const remaining = parentAmount - allocated;
  const balanced = remaining === 0 && isSplitValid(parentAmount, draft);

  const updateLine = (localId: string, patch: Partial<Omit<SplitDraftLine, 'localId'>>): void => {
    setDraft((prev) => prev.map((line) => (line.localId === localId ? { ...line, ...patch } : line)));
  };

  const addLine = (): void => {
    setDraft((prev) => [
      ...prev,
      {
        localId: makeLocalId(prev.length + 1),
        categoryId: '',
        amount: remaining > 0 ? remaining : 0,
        note: '',
      },
    ]);
  };

  const removeLine = (localId: string): void => {
    setDraft((prev) => prev.filter((line) => line.localId !== localId));
  };

  const openAmountFor = (line: SplitDraftLine): void => {
    setAmtTargetId(line.localId);
    setAmtCalc(createCalculatorState(line.amount));
  };

  const activeCategoryLine = draft.find((line) => line.localId === catTargetId) ?? null;

  return (
    <>
      <ModalSheet
        open={open}
        onClose={onClose}
        title={`Split ${type === 'income' ? 'Income' : 'Expense'}`}
        placement="center"
        headerActions={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onClearSplits();
              onClose();
            }}
          >
            Disable Split
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border-2 border-line bg-canvas px-3.5 py-2.5">
            <div className="flex flex-col">
              <span className="text-[11px] font-bold text-ink-muted">Parent Total</span>
              <AmountText amount={parentAmount} size="kpi" />
            </div>
            <RibbonBadge tone={remaining === 0 && parentAmount > 0 ? 'available' : 'expense'}>
              Remaining: <span className="font-mono tabular-nums">{formatRupiah(remaining)}</span>
            </RibbonBadge>
          </div>

          <div className="flex max-h-[46dvh] flex-col gap-2 overflow-y-auto pr-1">
            {draft.map((line, index) => {
              const catInfo = line.categoryId !== '' ? categoryLabels.get(line.categoryId) : undefined;
              return (
                <div
                  key={line.localId}
                  className="flex flex-col gap-2 rounded-card border-2 border-line bg-canvas p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-semibold text-ink-muted">
                      Line {String(index + 1)}
                    </span>
                    <div className="flex items-center gap-1">
                      {remaining > 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            updateLine(line.localId, { amount: line.amount + remaining });
                          }}
                          className="min-h-11 cursor-pointer rounded-control border-[1.5px] border-line-strong bg-surface px-2.5 text-[11px] font-bold text-available hover:border-keyline md:min-h-8"
                        >
                          +Fill{' '}
                          <span className="font-mono tabular-nums">
                            {formatRupiah(remaining, { withPrefix: false })}
                          </span>
                        </button>
                      ) : null}
                      {draft.length > 2 ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Remove split line ${String(index + 1)}`}
                          onClick={() => {
                            removeLine(line.localId);
                          }}
                        >
                          <Trash2 size={16} strokeWidth={1.75} className="text-ink-muted" aria-hidden="true" />
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => {
                        setCatTargetId(line.localId);
                      }}
                      className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-control border-[1.5px] border-line-strong bg-surface px-3 py-2 text-left text-xs hover:border-keyline"
                    >
                      <span className="font-bold text-ink-muted">Category</span>
                      {catInfo !== undefined ? (
                        <RibbonBadge
                          colorKey={catInfo.colorKey}
                          colorName={catInfo.colorName}
                          archived={catInfo.archived}
                        >
                          {catInfo.label}
                        </RibbonBadge>
                      ) : (
                        <span className="font-bold text-expense">Select</span>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        openAmountFor(line);
                      }}
                      className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-control border-[1.5px] border-line-strong bg-surface px-3 py-2 text-left text-xs hover:border-keyline"
                    >
                      <span className="font-bold text-ink-muted">Amount</span>
                      <AmountText amount={line.amount} tone={line.amount > 0 ? 'neutral' : 'expense'} />
                    </button>
                  </div>

                  <input
                    type="text"
                    value={line.note}
                    maxLength={500}
                    placeholder="Line note (optional)"
                    onChange={(event) => {
                      updateLine(line.localId, { note: event.target.value });
                    }}
                    className="min-h-11 w-full rounded-control border-[1.5px] border-line-strong bg-surface px-3 text-xs font-semibold text-ink placeholder:text-ink-muted md:min-h-9"
                  />
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t-2 border-line pt-3">
            <Button variant="outline" size="sm" onClick={addLine}>
              <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
              <span>Add Split Line</span>
            </Button>

            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant="solid"
                tone="available"
                disabled={!balanced}
                onClick={() => {
                  onApply(draft);
                  onClose();
                }}
              >
                Apply Splits
              </Button>
            </div>
          </div>
          {!balanced ? (
            <p className="text-xs font-bold text-ink-muted">
              At least 2 lines with categories, positive amounts, and Remaining Rp 0 are required.
            </p>
          ) : null}
        </div>
      </ModalSheet>

      <CategoryPicker
        open={catTargetId !== null}
        onClose={() => {
          setCatTargetId(null);
        }}
        type={type}
        selectedId={activeCategoryLine?.categoryId ?? null}
        categories={categories}
        onSelect={(categoryId) => {
          if (catTargetId !== null) {
            updateLine(catTargetId, { categoryId });
          }
        }}
      />

      <AmountKeypadSheet
        open={amtTargetId !== null}
        onClose={() => {
          setAmtTargetId(null);
        }}
        title="Split Line Amount"
        state={amtCalc}
        onChange={setAmtCalc}
        onApply={(evaluated) => {
          if (amtTargetId !== null) {
            updateLine(amtTargetId, { amount: calculatorValue(evaluated) });
          }
        }}
      />
    </>
  );
}
