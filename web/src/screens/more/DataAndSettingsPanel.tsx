import type { AppSettings, RunwayBurnMode, ThemeMode } from '@granary/shared';
import {
  AlertTriangle,
  Check,
  Database,
  Download,
  FileSpreadsheet,
  Monitor,
  Moon,
  Sun,
  Upload,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import { api, errorMessage, isAbortError } from '../../lib/api';
import type { ExcelImportResult } from '../../lib/api';
import { cx } from '../../lib/cx';
import { useTheme } from '../../lib/theme';

const THEME_OPTIONS: readonly { readonly value: ThemeMode; readonly label: string }[] = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
  { value: 'system', label: 'System' },
];

const BURN_MODES: readonly {
  readonly value: RunwayBurnMode;
  readonly label: string;
  readonly summary: string;
}[] = [
  {
    value: 'avg_3m',
    label: '3-Month Average',
    summary: 'Mean monthly on-budget outflow across the last 3 completed months.',
  },
  {
    value: 'assigned_burn',
    label: 'Assigned Burn',
    summary: 'Sum of current-month assigned envelopes or configured category targets.',
  },
];

const MONTH_DAYS: readonly number[] = Array.from({ length: 28 }, (_, index) => index + 1);
const PREVIEW_ROW_LIMIT = 25;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function DataAndSettingsPanel() {
  const { mutationVersion, notifyMutation } = useEntry();
  const { mode: themeMode, resolved: resolvedTheme, syncError: themeSyncError, setMode: setThemeMode } = useTheme();

  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingPref, setSavingPref] = useState(false);
  const [prefNotice, setPrefNotice] = useState<string | null>(null);

  const [exportFrom, setExportFrom] = useState('');
  const [exportTo, setExportTo] = useState('');

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [previewResult, setPreviewResult] = useState<ExcelImportResult | null>(null);
  const [commitResult, setCommitResult] = useState<ExcelImportResult | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importAbortRef = useRef<AbortController | null>(null);

  const monthStartDayId = useId();
  const exportFromId = useId();
  const exportToId = useId();
  const importFileId = useId();

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    api.settings
      .get({ signal: controller.signal })
      .then((loaded) => {
        setSettings(loaded);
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
  }, [mutationVersion]);

  useEffect(() => {
    return () => {
      importAbortRef.current?.abort();
    };
  }, []);

  const handleUpdateMonthStartDay = async (day: number): Promise<void> => {
    setSavingPref(true);
    setError(null);
    setPrefNotice(null);
    try {
      const updated = await api.settings.update({ monthStartDay: day });
      setSettings(updated);
      setPrefNotice(`Month start day saved as day ${String(updated.monthStartDay)}.`);
      notifyMutation();
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setSavingPref(false);
    }
  };

  const handleUpdateRunwayBurnMode = async (mode: RunwayBurnMode): Promise<void> => {
    if (settings?.runwayBurnMode === mode) return;
    setSavingPref(true);
    setError(null);
    setPrefNotice(null);
    try {
      const updated = await api.settings.update({ runwayBurnMode: mode });
      setSettings(updated);
      setPrefNotice(
        updated.runwayBurnMode === 'avg_3m'
          ? 'Runway burn mode set to 3-Month Average.'
          : 'Runway burn mode set to Assigned Burn.',
      );
      notifyMutation();
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setSavingPref(false);
    }
  };

  const runDryRunPreview = async (file: File): Promise<void> => {
    importAbortRef.current?.abort();
    const controller = new AbortController();
    importAbortRef.current = controller;

    setPreviewing(true);
    setImportError(null);
    setPreviewResult(null);
    setCommitResult(null);

    try {
      const result = await api.io.importExcel(file, { dryRun: true }, { signal: controller.signal });
      setPreviewResult(result);
    } catch (err: unknown) {
      if (isAbortError(err)) return;
      setImportError(errorMessage(err));
    } finally {
      if (importAbortRef.current === controller) {
        setPreviewing(false);
      }
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0] ?? null;
    setPreviewResult(null);
    setCommitResult(null);
    setImportError(null);
    if (file === null) {
      setSelectedFile(null);
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setSelectedFile(null);
      if (fileInputRef.current !== null) {
        fileInputRef.current.value = '';
      }
      setImportError('Workbook exceeds the 10 MB import limit. Split the file into smaller ranges and try again.');
      return;
    }
    setSelectedFile(file);
    void runDryRunPreview(file);
  };

  const handleConfirmImport = async (): Promise<void> => {
    if (selectedFile === null || previewResult === null || !previewResult.valid) return;
    importAbortRef.current?.abort();
    const controller = new AbortController();
    importAbortRef.current = controller;

    setCommitting(true);
    setImportError(null);
    try {
      const result = await api.io.importExcel(selectedFile, { dryRun: false }, { signal: controller.signal });
      setCommitResult(result);
      setPreviewResult(null);
      setSelectedFile(null);
      if (fileInputRef.current !== null) {
        fileInputRef.current.value = '';
      }
      notifyMutation();
    } catch (err: unknown) {
      if (isAbortError(err)) return;
      setImportError(errorMessage(err));
    } finally {
      if (importAbortRef.current === controller) {
        setCommitting(false);
      }
    }
  };

  const handleResetImport = (): void => {
    importAbortRef.current?.abort();
    setSelectedFile(null);
    setPreviewResult(null);
    setCommitResult(null);
    setImportError(null);
    setPreviewing(false);
    setCommitting(false);
    if (fileInputRef.current !== null) {
      fileInputRef.current.value = '';
    }
  };

  const [exportingExcel, setExportingExcel] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState(false);

  const triggerBlobDownload = (blob: Blob, filename: string): void => {
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
    }, 1000);
  };

  const handleExportExcel = async (): Promise<void> => {
    setExportingExcel(true);
    setError(null);
    try {
      const blob = await api.io.exportExcel({
        from: exportFrom !== '' ? exportFrom : undefined,
        to: exportTo !== '' ? exportTo : undefined,
      });
      triggerBlobDownload(blob, 'granary-ledger.xlsx');
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setExportingExcel(false);
    }
  };

  const handleDownloadBackup = async (): Promise<void> => {
    setDownloadingBackup(true);
    setError(null);
    try {
      const { blob, filename } = await api.io.backupSqlite();
      triggerBlobDownload(blob, filename);
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setDownloadingBackup(false);
    }
  };

  const exportRangeInvalid = exportFrom !== '' && exportTo !== '' && exportFrom > exportTo;

  return (
    <div className="flex flex-col gap-4">
      <div className="hidden md:block">
        <h2 className="font-display text-lg font-semibold text-ink">Settings & Data</h2>
        <p className="text-xs text-ink-muted">
          Configure appearance, budget periods, financial runway burn, Excel workbooks, and SQLite backups.
        </p>
      </div>

      {error !== null ? (
        <div
          role="alert"
          className="rounded-control border-[1.5px] border-expense bg-surface px-3 py-2 text-xs font-bold text-expense"
        >
          {error}
        </div>
      ) : null}

      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base font-semibold text-ink">Theme</h3>
            <p className="text-xs text-ink-muted">
              Switch between matte dark and warm paper light themes.
              {themeMode === 'system' ? ` Following system (${resolvedTheme}).` : ''}
            </p>
          </div>
          <RibbonBadge tone="available">
            {resolvedTheme === 'dark' ? 'Dark Active' : 'Light Active'}
          </RibbonBadge>
        </div>

        <div
          role="group"
          aria-label="Theme mode"
          className="grid grid-cols-3 gap-2"
        >
          {THEME_OPTIONS.map((option) => {
            const selected = themeMode === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  void setThemeMode(option.value);
                }}
                className={cx(
                  'inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-control border-[1.5px] px-3 font-display text-sm font-semibold transition-colors duration-120 ease-out',
                  selected
                    ? 'border-keyline bg-fill-warning text-ribbon-ink'
                    : 'border-line-strong bg-canvas text-ink hover:border-keyline',
                )}
              >
                {option.value === 'dark' ? (
                  <Moon size={16} strokeWidth={1.75} aria-hidden="true" />
                ) : option.value === 'light' ? (
                  <Sun size={16} strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <Monitor size={16} strokeWidth={1.75} aria-hidden="true" />
                )}
                <span>{option.label}</span>
              </button>
            );
          })}
        </div>

        {themeSyncError !== null ? (
          <p role="alert" className="text-xs font-bold text-expense">
            Applied locally, but failed to sync theme to server: {themeSyncError}
          </p>
        ) : null}
      </Card>

      <Card className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-base font-semibold text-ink">Budget & Runway Preferences</h3>
          {prefNotice !== null ? (
            <span role="status" className="inline-flex items-center gap-1 text-xs font-bold text-available">
              <Check size={14} strokeWidth={2} aria-hidden="true" />
              {prefNotice}
            </span>
          ) : null}
        </div>

        <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <label htmlFor={monthStartDayId} className="text-sm font-bold text-ink">
              Month Start Day
            </label>
            <p className="text-xs text-ink-muted">
              Saved display/reporting preference (1 to 28). Ledger and budget periods run on calendar months (1st to month end) in v0.1.0.
            </p>
          </div>
          <select
            id={monthStartDayId}
            disabled={loading || savingPref || settings === null}
            value={settings?.monthStartDay ?? 1}
            onChange={(event) => {
              const parsed = Number(event.target.value);
              if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 28) {
                void handleUpdateMonthStartDay(parsed);
              }
            }}
            className="min-h-11 w-full rounded-control border-[1.5px] border-line-strong bg-canvas px-3 font-mono text-sm font-semibold text-ink tabular-nums disabled:opacity-50 sm:w-32"
          >
            {MONTH_DAYS.map((day) => (
              <option key={day} value={day}>
                Day {String(day)}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-2 border-t border-line pt-3.5">
          <div>
            <span className="text-sm font-bold text-ink">Financial Runway Burn Mode</span>
            <p className="text-xs text-ink-muted">
              Determines the monthly burn denominator when computing runway months and days.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label="Runway burn mode">
            {BURN_MODES.map((option) => {
              const selected = settings?.runwayBurnMode === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  disabled={loading || savingPref || settings === null}
                  aria-pressed={selected}
                  onClick={() => {
                    void handleUpdateRunwayBurnMode(option.value);
                  }}
                  className={cx(
                    'flex min-h-11 cursor-pointer flex-col items-start gap-1 rounded-control border-[1.5px] px-3.5 py-2.5 text-left transition-colors duration-120 ease-out disabled:cursor-not-allowed disabled:opacity-50',
                    selected
                      ? 'border-keyline bg-elevated text-ink'
                      : 'border-line-strong bg-canvas text-ink-secondary hover:border-keyline hover:text-ink',
                  )}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="font-display text-sm font-semibold">{option.label}</span>
                    {selected ? <RibbonBadge tone="available">Selected</RibbonBadge> : null}
                  </div>
                  <span className="text-xs text-ink-muted">{option.summary}</span>
                </button>
              );
            })}
          </div>
        </div>
      </Card>

      <Card className="flex flex-col gap-4">
        <div className="flex items-center gap-2">
          <FileSpreadsheet size={18} strokeWidth={1.75} className="text-available" aria-hidden="true" />
          <h3 className="font-display text-base font-semibold text-ink">Excel Export & Import (.xlsx)</h3>
        </div>

        <div className="flex flex-col gap-3 rounded-control border-[1.5px] border-line bg-canvas p-3.5">
          <div>
            <h4 className="text-sm font-bold text-ink">Export Ledger to Excel</h4>
            <p className="text-xs text-ink-muted">
              Download transactions as an .xlsx workbook. Leave dates blank to export the full ledger.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_1fr_auto]">
            <div className="flex flex-col gap-1">
              <label htmlFor={exportFromId} className="text-[11px] font-bold text-ink-muted">
                From (Optional)
              </label>
              <input
                id={exportFromId}
                type="date"
                value={exportFrom}
                onChange={(event) => {
                  setExportFrom(event.target.value);
                }}
                className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-surface px-3 font-mono text-xs font-semibold text-ink tabular-nums"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor={exportToId} className="text-[11px] font-bold text-ink-muted">
                To (Optional)
              </label>
              <input
                id={exportToId}
                type="date"
                value={exportTo}
                min={exportFrom !== '' ? exportFrom : undefined}
                onChange={(event) => {
                  setExportTo(event.target.value);
                }}
                className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-surface px-3 font-mono text-xs font-semibold text-ink tabular-nums"
              />
            </div>

            <div className="flex items-end gap-2">
              {exportFrom !== '' || exportTo !== '' ? (
                <Button
                  variant="ghost"
                  size="md"
                  onClick={() => {
                    setExportFrom('');
                    setExportTo('');
                  }}
                >
                  Clear
                </Button>
              ) : null}

              {exportRangeInvalid ? (
                <Button variant="outline" tone="expense" size="md" disabled>
                  Invalid range
                </Button>
              ) : (
                <Button
                  variant="solid"
                  tone="available"
                  size="md"
                  disabled={exportingExcel}
                  onClick={() => {
                    void handleExportExcel();
                  }}
                >
                  <Download size={16} strokeWidth={1.75} aria-hidden="true" />
                  {exportingExcel ? 'Exporting...' : 'Export .xlsx'}
                </Button>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-3 rounded-control border-[1.5px] border-line bg-canvas p-3.5">
          <div>
            <h4 className="text-sm font-bold text-ink">Import Workbook (.xlsx)</h4>
            <p className="text-xs text-ink-muted">
              Select an .xlsx file (up to 10 MB) to run a non-destructive dry-run preview first. Confirming writes all parsed transactions atomically.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor={importFileId}
              className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-control border-[1.5px] border-line-strong bg-surface px-4 font-display text-sm font-semibold text-ink transition-colors duration-120 ease-out hover:border-keyline"
            >
              <Upload size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>{selectedFile === null ? 'Choose .xlsx File' : 'Choose Another File'}</span>
            </label>
            <input
              ref={fileInputRef}
              id={importFileId}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={handleFileChange}
              className="sr-only"
            />

            {selectedFile !== null ? (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-bold text-ink">{selectedFile.name}</span>
                <span className="font-mono text-ink-muted tabular-nums">({formatBytes(selectedFile.size)})</span>
                <Button variant="ghost" size="sm" disabled={previewing || committing} onClick={handleResetImport}>
                  Clear
                </Button>
              </div>
            ) : null}
          </div>

          {previewing ? (
            <p role="status" className="font-mono text-xs text-ink-muted">
              Analyzing workbook (dry-run)...
            </p>
          ) : null}

          {importError !== null ? (
            <div
              role="alert"
              className="rounded-control border-[1.5px] border-expense bg-surface px-3 py-2 text-xs font-bold text-expense"
            >
              {importError}
            </div>
          ) : null}

          {commitResult !== null ? (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-control border-[1.5px] border-available bg-surface px-3 py-2.5 text-xs font-bold text-ink"
            >
              <span>
                Import complete: inserted{' '}
                <span className="font-mono text-available tabular-nums">
                  {String(commitResult.insertedCount)}
                </span>{' '}
                {commitResult.insertedCount === 1 ? 'transaction' : 'transactions'} from{' '}
                <span className="font-mono tabular-nums">{String(commitResult.totalRows)}</span> rows.
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setCommitResult(null);
                }}
              >
                Dismiss
              </Button>
            </div>
          ) : null}

          {previewResult !== null ? (
            <div className="flex flex-col gap-3 border-t border-line pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <RibbonBadge tone={previewResult.valid ? 'available' : 'expense'}>
                    {previewResult.valid ? 'Dry-Run Valid' : 'Validation Issues'}
                  </RibbonBadge>
                  <span className="font-mono text-xs text-ink-secondary tabular-nums">
                    Rows: {String(previewResult.totalRows)}
                  </span>
                  <span className="font-mono text-xs text-ink-secondary tabular-nums">
                    Transactions: {String(previewResult.transactionCount)}
                  </span>
                  <span className="font-mono text-xs text-ink-secondary tabular-nums">
                    Errors: {String(previewResult.errors.length)}
                  </span>
                </div>

                <Button
                  variant="solid"
                  tone="available"
                  size="sm"
                  disabled={!previewResult.valid || previewResult.transactionCount === 0 || committing}
                  onClick={() => {
                    void handleConfirmImport();
                  }}
                >
                  {committing ? 'Importing...' : 'Confirm Import'}
                </Button>
              </div>

              {previewResult.errors.length > 0 ? (
                <div className="rounded-control border-[1.5px] border-expense bg-surface p-3">
                  <div className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-expense">
                    <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
                    <span>Resolve validation errors before importing</span>
                  </div>
                  <ul className="max-h-40 space-y-1 overflow-y-auto text-xs text-ink-secondary">
                    {previewResult.errors.map((issue, idx) => (
                      <li key={`${String(issue.rowNumber)}-${String(idx)}`} className="flex gap-2">
                        <span className="shrink-0 font-mono font-semibold text-expense tabular-nums">
                          Row {String(issue.rowNumber)}
                        </span>
                        <span>
                          {issue.field !== undefined ? `${issue.field}: ` : ''}
                          {issue.message}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {previewResult.preview.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <div className="max-h-60 overflow-auto rounded-control border-[1.5px] border-line-strong bg-surface">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className="border-b border-line bg-elevated text-[11px] font-bold text-ink-muted">
                        <tr>
                          <th className="px-2.5 py-2 font-mono">Row</th>
                          <th className="px-2.5 py-2 font-mono">Date</th>
                          <th className="px-2.5 py-2">Type</th>
                          <th className="px-2.5 py-2">Account</th>
                          <th className="px-2.5 py-2">Category</th>
                          <th className="px-2.5 py-2 text-right font-mono">Amount</th>
                          <th className="px-2.5 py-2">Note</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {previewResult.preview.slice(0, PREVIEW_ROW_LIMIT).map((row) => (
                          <tr key={row.rowNumber}>
                            <td className="px-2.5 py-1.5 font-mono text-ink-muted tabular-nums">
                              {String(row.rowNumber)}
                            </td>
                            <td className="px-2.5 py-1.5 font-mono whitespace-nowrap tabular-nums">{row.txDate}</td>
                            <td className="px-2.5 py-1.5 capitalize">{row.type}</td>
                            <td className="px-2.5 py-1.5 whitespace-nowrap">
                              {row.toAccountName !== null
                                ? `${row.accountName} -> ${row.toAccountName}`
                                : row.accountName}
                            </td>
                            <td className="px-2.5 py-1.5 whitespace-nowrap text-ink-secondary">
                              {row.categoryName !== null
                                ? row.subcategoryName !== null
                                  ? `${row.categoryName} / ${row.subcategoryName}`
                                  : row.categoryName
                                : '-'}
                            </td>
                            <td className="px-2.5 py-1.5 text-right">
                              <AmountText
                                amount={row.amount}
                                tone={row.type === 'income' ? 'income' : row.type === 'expense' ? 'expense' : 'transfer'}
                              />
                            </td>
                            <td className="max-w-44 truncate px-2.5 py-1.5 text-ink-secondary">
                              {row.note !== '' ? row.note : '-'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {previewResult.preview.length > PREVIEW_ROW_LIMIT ? (
                    <p className="font-mono text-[11px] text-ink-muted tabular-nums">
                      Showing first {String(PREVIEW_ROW_LIMIT)} of {String(previewResult.preview.length)} preview rows.
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </Card>

      <Card className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Database size={18} strokeWidth={1.75} className="shrink-0 text-income" aria-hidden="true" />
            <h3 className="font-display text-base font-semibold text-ink">SQLite Database Backup</h3>
          </div>
          <p className="mt-1 text-xs text-ink-secondary">
            Downloads a consistent, self-contained SQLite snapshot created atomically via VACUUM INTO.
          </p>
        </div>

        <Button
          variant="solid"
          tone="income"
          size="md"
          disabled={downloadingBackup}
          className="w-full sm:w-auto"
          onClick={() => {
            void handleDownloadBackup();
          }}
        >
          <Download size={16} strokeWidth={1.75} aria-hidden="true" />
          {downloadingBackup ? 'Preparing...' : 'Download SQLite Backup'}
        </Button>
      </Card>
    </div>
  );
}
