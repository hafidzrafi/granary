import { ChevronLeft, ChevronRight, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import { api, errorMessage, type BudgetTargetRecord } from '../../lib/api';
import { cx } from '../../lib/cx';
import { formatRupiah } from '../../lib/format';

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export interface BudgetSettingCategory {
  readonly categoryId: string;
  readonly name: string;
  readonly isArchived?: boolean;
}

export interface BudgetSettingModalProps {
  open: boolean;
  onClose: () => void;
  /** Active YYYY-MM month; determines the initial year displayed for monthly overrides. */
  month: string;
  categories: readonly BudgetSettingCategory[];
  targets: readonly BudgetTargetRecord[];
  /** Optional category ID to focus when the modal opens. */
  initialCategoryId?: string | null;
  onSaved?: () => void;
}

function parseYearFromMonth(month: string): number {
  const parsed = Number(month.slice(0, 4));
  return Number.isInteger(parsed) && parsed >= 1970 && parsed <= 9999 ? parsed : new Date().getFullYear();
}

function parseRupiahInput(raw: string): { ok: true; value: number | null } | { ok: false; message: string } {
  const cleaned = raw.replaceAll(/[\s.,_]/g, '').trim();
  if (cleaned === '') {
    return { ok: true, value: null };
  }
  if (!/^\d+$/.test(cleaned)) {
    return { ok: false, message: 'Enter whole Rupiah digits only (0 or greater).' };
  }
  const num = Number(cleaned);
  if (!Number.isSafeInteger(num) || num < 0) {
    return { ok: false, message: 'Amount exceeds safe integer Rupiah limits.' };
  }
  return { ok: true, value: num };
}

function monthKeyFor(year: number, monthIndex: number): string {
  return `${String(year).padStart(4, '0')}-${String(monthIndex + 1).padStart(2, '0')}`;
}

export function BudgetSettingModal({
  open,
  onClose,
  month,
  categories,
  targets,
  initialCategoryId = null,
  onSaved,
}: BudgetSettingModalProps) {
  const { notifyMutation } = useEntry();
  const categorySelectId = useId();
  const defaultInputId = useId();

  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('');
  const [year, setYear] = useState<number>(() => parseYearFromMonth(month));
  const [localTargets, setLocalTargets] = useState<readonly BudgetTargetRecord[]>(targets);
  const [defaultDraft, setDefaultDraft] = useState<string>('');
  const [monthDrafts, setMonthDrafts] = useState<Readonly<Record<string, string>>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const wasOpenRef = useRef(false);
  const hydratedScopeRef = useRef<string | null>(null);

  useEffect(() => {
    setLocalTargets(targets);
  }, [targets]);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;

    if (!open) {
      hydratedScopeRef.current = null;
      return;
    }

    if (justOpened) {
      hydratedScopeRef.current = null;
      setYear(parseYearFromMonth(month));
      setError(null);
      setStatusNote(null);

      const preferred =
        initialCategoryId !== null && categories.some((c) => c.categoryId === initialCategoryId)
          ? initialCategoryId
          : (categories[0]?.categoryId ?? '');
      setSelectedCategoryId(preferred);
      return;
    }

    if (selectedCategoryId === '' && categories.length > 0) {
      const preferred =
        initialCategoryId !== null && categories.some((c) => c.categoryId === initialCategoryId)
          ? initialCategoryId
          : (categories[0]?.categoryId ?? '');
      setSelectedCategoryId(preferred);
    }
  }, [open, month, initialCategoryId, categories, selectedCategoryId]);

  const targetMapForCategory = useMemo(() => {
    const map = new Map<string, number>();
    for (const record of localTargets) {
      if (record.categoryId === selectedCategoryId) {
        map.set(record.monthKey, record.targetAmount);
      }
    }
    return map;
  }, [localTargets, selectedCategoryId]);

  const yearMonthKeys = useMemo(
    () => MONTH_SHORT.map((_, idx) => monthKeyFor(year, idx)),
    [year],
  );

  useEffect(() => {
    if (!open || selectedCategoryId === '') return;
    const scopeKey = `${selectedCategoryId}:${String(year)}`;
    if (hydratedScopeRef.current === scopeKey) return;
    hydratedScopeRef.current = scopeKey;

    const defVal = targetMapForCategory.get('DEFAULT');
    setDefaultDraft(defVal === undefined ? '' : String(defVal));

    const nextDrafts: Record<string, string> = {};
    for (const key of yearMonthKeys) {
      const val = targetMapForCategory.get(key);
      nextDrafts[key] = val === undefined ? '' : String(val);
    }
    setMonthDrafts(nextDrafts);
    setError(null);
  }, [open, selectedCategoryId, year, targetMapForCategory, yearMonthKeys]);

  const selectedCategory = useMemo(
    () => categories.find((c) => c.categoryId === selectedCategoryId) ?? null,
    [categories, selectedCategoryId],
  );

  const savedDefault = targetMapForCategory.get('DEFAULT');

  const upsertLocalTarget = (record: BudgetTargetRecord): void => {
    setLocalTargets((prev) => {
      const filtered = prev.filter(
        (item) => !(item.categoryId === record.categoryId && item.monthKey === record.monthKey),
      );
      return [...filtered, record];
    });
  };

  const removeLocalTarget = (categoryId: string, monthKey: string): void => {
    setLocalTargets((prev) =>
      prev.filter((item) => !(item.categoryId === categoryId && item.monthKey === monthKey)),
    );
  };

  const handleSaveKey = async (monthKey: string, rawValue: string): Promise<void> => {
    if (selectedCategoryId === '') return;
    setError(null);
    setStatusNote(null);

    const parsed = parseRupiahInput(rawValue);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }

    const existing = targetMapForCategory.get(monthKey);
    if (parsed.value === null) {
      if (existing === undefined) {
        return;
      }
      setBusyKey(monthKey);
      try {
        await api.budget.deleteTarget(selectedCategoryId, monthKey);
        removeLocalTarget(selectedCategoryId, monthKey);
        if (monthKey === 'DEFAULT') {
          setDefaultDraft('');
        } else {
          setMonthDrafts((prev) => ({ ...prev, [monthKey]: '' }));
        }
        notifyMutation();
        onSaved?.();
        setStatusNote(monthKey === 'DEFAULT' ? 'Default budget cleared.' : `Cleared ${monthKey} override.`);
      } catch (err: unknown) {
        setError(errorMessage(err));
      } finally {
        setBusyKey(null);
      }
      return;
    }

    setBusyKey(monthKey);
    try {
      const saved = await api.budget.upsertTarget(selectedCategoryId, {
        monthKey,
        targetAmount: parsed.value,
      });
      upsertLocalTarget(saved);
      if (monthKey === 'DEFAULT') {
        setDefaultDraft(String(saved.targetAmount));
      } else {
        setMonthDrafts((prev) => ({ ...prev, [monthKey]: String(saved.targetAmount) }));
      }
      notifyMutation();
      onSaved?.();
      setStatusNote(
        monthKey === 'DEFAULT'
          ? `Saved default budget (${formatRupiah(saved.targetAmount)}).`
          : `Saved ${monthKey} override (${formatRupiah(saved.targetAmount)}).`,
      );
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteKey = async (monthKey: string): Promise<void> => {
    if (selectedCategoryId === '') return;
    if (targetMapForCategory.get(monthKey) === undefined) return;
    setError(null);
    setStatusNote(null);
    setBusyKey(monthKey);
    try {
      await api.budget.deleteTarget(selectedCategoryId, monthKey);
      removeLocalTarget(selectedCategoryId, monthKey);
      if (monthKey === 'DEFAULT') {
        setDefaultDraft('');
      } else {
        setMonthDrafts((prev) => ({ ...prev, [monthKey]: '' }));
      }
      notifyMutation();
      onSaved?.();
      setStatusNote(monthKey === 'DEFAULT' ? 'Default budget cleared.' : `Cleared ${monthKey} override.`);
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveAll = async (): Promise<void> => {
    if (selectedCategoryId === '') return;
    setError(null);
    setStatusNote(null);

    const ops: Array<{ monthKey: string; nextValue: number | null; prevValue: number | undefined }> = [];

    const parsedDefault = parseRupiahInput(defaultDraft);
    if (!parsedDefault.ok) {
      setError(`Default budget: ${parsedDefault.message}`);
      return;
    }
    if (parsedDefault.value !== (savedDefault ?? null)) {
      ops.push({ monthKey: 'DEFAULT', nextValue: parsedDefault.value, prevValue: savedDefault });
    }

    for (const key of yearMonthKeys) {
      const raw = monthDrafts[key] ?? '';
      const parsed = parseRupiahInput(raw);
      if (!parsed.ok) {
        setError(`${key}: ${parsed.message}`);
        return;
      }
      const prev = targetMapForCategory.get(key);
      if (parsed.value !== (prev ?? null)) {
        ops.push({ monthKey: key, nextValue: parsed.value, prevValue: prev });
      }
    }

    if (ops.length === 0) {
      setStatusNote('All targets are already up to date.');
      return;
    }

    setBusyKey('ALL');
    try {
      for (const op of ops) {
        if (op.nextValue === null) {
          if (op.prevValue !== undefined) {
            await api.budget.deleteTarget(selectedCategoryId, op.monthKey);
            removeLocalTarget(selectedCategoryId, op.monthKey);
          }
        } else {
          const saved = await api.budget.upsertTarget(selectedCategoryId, {
            monthKey: op.monthKey,
            targetAmount: op.nextValue,
          });
          upsertLocalTarget(saved);
        }
      }
      notifyMutation();
      onSaved?.();
      setStatusNote(`Updated ${String(ops.length)} budget target${ops.length === 1 ? '' : 's'}.`);
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const isDirty = useMemo(() => {
    const defParsed = parseRupiahInput(defaultDraft);
    if (!defParsed.ok || defParsed.value !== (savedDefault ?? null)) return true;
    for (const key of yearMonthKeys) {
      const parsed = parseRupiahInput(monthDrafts[key] ?? '');
      const saved = targetMapForCategory.get(key) ?? null;
      if (!parsed.ok || parsed.value !== saved) return true;
    }
    return false;
  }, [defaultDraft, savedDefault, yearMonthKeys, monthDrafts, targetMapForCategory]);

  const overrideCountForYear = useMemo(() => {
    let count = 0;
    for (const key of yearMonthKeys) {
      if (targetMapForCategory.has(key)) count += 1;
    }
    return count;
  }, [yearMonthKeys, targetMapForCategory]);

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Budget Setting"
      placement="center"
      className="md:w-[min(44rem,calc(100%-2rem))]"
    >
      {categories.length === 0 ? (
        <p className="py-6 text-center text-sm text-ink-muted">
          No expense categories available yet. Add an expense category before configuring monthly targets.
        </p>
      ) : (
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <label htmlFor={categorySelectId} className="text-xs font-bold text-ink-muted">
              Expense Category
            </label>
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                id={categorySelectId}
                value={selectedCategoryId}
                onChange={(event) => {
                  setSelectedCategoryId(event.target.value);
                  setStatusNote(null);
                }}
                className="min-h-11 flex-1 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
              >
                {categories.map((cat) => (
                  <option key={cat.categoryId} value={cat.categoryId}>
                    {cat.name}
                    {cat.isArchived === true ? ' (Archived)' : ''}
                  </option>
                ))}
              </select>
              {selectedCategory !== null ? (
                <RibbonBadge colorKey={selectedCategory.categoryId} archived={selectedCategory.isArchived === true}>
                  {selectedCategory.name}
                </RibbonBadge>
              ) : null}
            </div>
          </div>

          <section className="flex flex-col gap-2 rounded-card border-2 border-line bg-canvas p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-sm font-semibold text-ink">Default Monthly Target</h3>
                <p className="text-xs text-ink-muted">
                  Applied to every month that does not have an explicit override.
                </p>
              </div>
              {savedDefault !== undefined ? (
                <AmountText amount={savedDefault} tone="available" size="row" />
              ) : (
                <span className="font-mono text-xs text-ink-muted">Not set</span>
              )}
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-2">
              <div className="relative flex min-w-[11rem] flex-1 items-center">
                <span className="pointer-events-none absolute left-3 font-mono text-xs font-semibold text-ink-muted">
                  Rp
                </span>
                <input
                  id={defaultInputId}
                  type="text"
                  inputMode="numeric"
                  aria-label="Default monthly budget in Rupiah"
                  value={defaultDraft}
                  placeholder="0"
                  onChange={(event) => {
                    setDefaultDraft(event.target.value);
                    setError(null);
                    setStatusNote(null);
                  }}
                  className="min-h-11 w-full rounded-control border-[1.5px] border-line-strong bg-surface pr-3 pl-9 font-mono text-sm font-semibold text-ink tabular-nums"
                />
              </div>
              <Button
                variant="solid"
                tone="available"
                size="sm"
                disabled={busyKey !== null}
                onClick={() => {
                  void handleSaveKey('DEFAULT', defaultDraft);
                }}
              >
                <Save size={16} strokeWidth={1.75} aria-hidden="true" />
                Save Default
              </Button>
              {savedDefault !== undefined ? (
                <Button
                  variant="outline"
                  tone="expense"
                  size="sm"
                  disabled={busyKey !== null}
                  aria-label="Clear default budget"
                  onClick={() => {
                    void handleDeleteKey('DEFAULT');
                  }}
                >
                  <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                  Clear
                </Button>
              ) : null}
            </div>
          </section>

          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-sm font-semibold text-ink">Monthly Overrides</h3>
                <p className="text-xs text-ink-muted">
                  {overrideCountForYear === 0
                    ? `No custom overrides in ${String(year)}.`
                    : `${String(overrideCountForYear)} custom override${overrideCountForYear === 1 ? '' : 's'} in ${String(year)}.`}
                </p>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Previous year"
                  onClick={() => {
                    setYear((prev) => prev - 1);
                  }}
                >
                  <ChevronLeft size={18} strokeWidth={1.75} aria-hidden="true" />
                </Button>
                <span className="min-w-16 text-center font-mono text-sm font-semibold text-ink tabular-nums">
                  {year}
                </span>
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Next year"
                  onClick={() => {
                    setYear((prev) => prev + 1);
                  }}
                >
                  <ChevronRight size={18} strokeWidth={1.75} aria-hidden="true" />
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {yearMonthKeys.map((key, idx) => {
                const label = `${MONTH_SHORT[idx] ?? ''} ${String(year)}`;
                const savedVal = targetMapForCategory.get(key);
                const draftVal = monthDrafts[key] ?? '';
                const isActiveMonth = key === month;
                const rowChanged = draftVal !== (savedVal === undefined ? '' : String(savedVal));

                return (
                  <div
                    key={key}
                    className={cx(
                      'flex flex-col gap-1.5 rounded-control border-[1.5px] bg-canvas p-2.5',
                      isActiveMonth ? 'border-keyline' : 'border-line',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs font-semibold text-ink tabular-nums">{label}</span>
                        {isActiveMonth ? (
                          <span className="rounded-full border border-keyline bg-fill-warning px-1.5 py-0.5 text-[10px] leading-none font-bold text-ribbon-ink">
                            Active
                          </span>
                        ) : null}
                      </div>
                      <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                        {savedVal !== undefined
                          ? 'Override'
                          : savedDefault !== undefined
                            ? `Def: ${formatRupiah(savedDefault, { withPrefix: false })}`
                            : 'None'}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <div className="relative flex flex-1 items-center">
                        <span className="pointer-events-none absolute left-2.5 font-mono text-[11px] font-semibold text-ink-muted">
                          Rp
                        </span>
                        <input
                          type="text"
                          inputMode="numeric"
                          aria-label={`${label} budget override in Rupiah`}
                          value={draftVal}
                          placeholder={savedDefault !== undefined ? String(savedDefault) : 'Default'}
                          onChange={(event) => {
                            const next = event.target.value;
                            setMonthDrafts((prev) => ({ ...prev, [key]: next }));
                            setError(null);
                            setStatusNote(null);
                          }}
                          className="min-h-11 w-full rounded-control border-[1.5px] border-line-strong bg-surface pr-2.5 pl-8 font-mono text-xs font-semibold text-ink tabular-nums md:min-h-9"
                        />
                      </div>

                      {rowChanged ? (
                        <Button
                          variant="solid"
                          tone="available"
                          size="icon"
                          disabled={busyKey !== null}
                          aria-label={`Save ${label} override`}
                          onClick={() => {
                            void handleSaveKey(key, draftVal);
                          }}
                        >
                          <Save size={15} strokeWidth={1.75} aria-hidden="true" />
                        </Button>
                      ) : null}

                      {savedVal !== undefined ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={busyKey !== null}
                          aria-label={`Reset ${label} to default`}
                          onClick={() => {
                            void handleDeleteKey(key);
                          }}
                        >
                          <RotateCcw size={15} strokeWidth={1.75} aria-hidden="true" />
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {error !== null ? (
            <p role="alert" className="rounded-control border-[1.5px] border-expense bg-canvas px-3 py-2 text-xs font-bold text-expense">
              {error}
            </p>
          ) : null}

          {statusNote !== null ? (
            <p role="status" className="rounded-control border-[1.5px] border-available bg-canvas px-3 py-2 text-xs font-bold text-available">
              {statusNote}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t-2 border-line pt-3">
            <Button variant="outline" size="md" onClick={onClose}>
              Done
            </Button>
            <Button
              variant="solid"
              tone="available"
              size="md"
              disabled={busyKey !== null || !isDirty}
              onClick={() => {
                void handleSaveAll();
              }}
            >
              <Save size={16} strokeWidth={1.75} aria-hidden="true" />
              {busyKey === 'ALL' ? 'Saving...' : 'Save All Changes'}
            </Button>
          </div>
        </div>
      )}
    </ModalSheet>
  );
}
