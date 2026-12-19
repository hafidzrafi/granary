import { SCHEDULE_CADENCES, nextCadenceDate, type ScheduleCadence } from '@granary/shared';
import { Check, Repeat } from 'lucide-react';
import { cx } from '../../lib/cx';
import { formatDayLabel } from '../../lib/format';
import { Button } from '../ui/Button';
import { ModalSheet } from '../ui/ModalSheet';

export const CADENCE_LABELS: Readonly<Record<ScheduleCadence, string>> = {
  every_day: 'Every Day',
  weekdays: 'Weekdays (Mon-Fri)',
  weekends: 'Weekends (Sat-Sun)',
  every_week: 'Every Week',
  every_2_weeks: 'Every 2 Weeks',
  every_4_weeks: 'Every 4 Weeks',
  twice_a_month: 'Twice a Month (1st & 16th)',
  every_month: 'Every Month',
  end_of_month: 'End of Month',
  every_2_months: 'Every 2 Months',
  every_3_months: 'Every 3 Months',
  every_4_months: 'Every 4 Months',
  every_6_months: 'Every 6 Months',
  annually: 'Annually',
};

export interface RepeatPickerProps {
  open: boolean;
  onClose: () => void;
  cadence: ScheduleCadence | null;
  endDate: string | null;
  baseDate: string;
  onChange: (next: { cadence: ScheduleCadence | null; endDate: string | null }) => void;
}

export function RepeatPicker({ open, onClose, cadence, endDate, baseDate, onChange }: RepeatPickerProps) {
  const nextDatePreview = cadence === null ? null : nextCadenceDate(baseDate, cadence);

  return (
    <ModalSheet open={open} onClose={onClose} title="Repeat Schedule" placement="center">
      <div className="flex flex-col gap-3">
        <button
          type="button"
          aria-pressed={cadence === null}
          onClick={() => {
            onChange({ cadence: null, endDate: null });
            onClose();
          }}
          className={cx(
            'flex min-h-11 w-full cursor-pointer items-center justify-between rounded-control border-[1.5px] px-3 py-2 text-sm font-bold',
            cadence === null
              ? 'border-keyline bg-elevated text-ink'
              : 'border-line-strong bg-canvas text-ink-secondary hover:border-keyline hover:text-ink',
          )}
        >
          <span>None (One-time)</span>
          {cadence === null ? <Check size={16} strokeWidth={1.75} className="text-available" aria-hidden="true" /> : null}
        </button>

        <div className="grid max-h-[45dvh] grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2" role="listbox" aria-label="Repeat cadences">
          {SCHEDULE_CADENCES.map((item) => {
            const selected = item === cadence;
            return (
              <button
                key={item}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  onChange({ cadence: item, endDate });
                }}
                className={cx(
                  'flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-control border-[1.5px] px-3 py-2 text-left text-[13px] font-bold',
                  'transition-[border-color,background-color] duration-120 ease-out',
                  selected
                    ? 'border-keyline bg-fill-warning text-ribbon-ink'
                    : 'border-line-strong bg-canvas text-ink hover:border-keyline',
                )}
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Repeat size={14} strokeWidth={1.75} aria-hidden="true" />
                  <span className="truncate">{CADENCE_LABELS[item]}</span>
                </span>
                {selected ? <Check size={15} strokeWidth={1.75} aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>

        {cadence !== null ? (
          <div className="flex flex-col gap-2 rounded-card border-2 border-line bg-canvas p-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-ink-muted">Next scheduled run</span>
              <span className="font-mono font-semibold text-ink tabular-nums">
                {nextDatePreview !== null ? `${nextDatePreview} (${formatDayLabel(nextDatePreview)})` : '-'}
              </span>
            </div>
            <label className="flex items-center justify-between gap-2 text-xs font-bold text-ink-muted">
              <span>End date (optional)</span>
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  value={endDate ?? ''}
                  min={baseDate}
                  onChange={(event) => {
                    const val = event.target.value;
                    onChange({ cadence, endDate: val === '' ? null : val });
                  }}
                  className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-surface px-2.5 font-mono text-xs text-ink tabular-nums md:min-h-9"
                />
                {endDate !== null ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      onChange({ cadence, endDate: null });
                    }}
                  >
                    Clear
                  </Button>
                ) : null}
              </div>
            </label>
          </div>
        ) : null}

        <div className="flex justify-end border-t-2 border-line pt-3">
          <Button variant="solid" tone="available" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </ModalSheet>
  );
}
