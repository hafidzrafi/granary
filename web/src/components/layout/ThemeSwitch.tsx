import type { ThemeMode } from '@granary/shared';
import { Monitor, Moon, Sun, type LucideIcon } from 'lucide-react';
import { cx } from '../../lib/cx';
import { useTheme } from '../../lib/theme';

const OPTIONS: readonly { mode: ThemeMode; label: string; icon: LucideIcon }[] = [
  { mode: 'dark', label: 'Dark theme', icon: Moon },
  { mode: 'light', label: 'Light theme', icon: Sun },
  { mode: 'system', label: 'System theme', icon: Monitor },
];

export function ThemeSwitch({ className }: { className?: string }) {
  const { mode, syncError, setMode } = useTheme();
  return (
    <div
      role="group"
      aria-label="Theme"
      title={syncError === null ? undefined : `Theme not saved: ${syncError}`}
      className={cx('inline-flex gap-1 rounded-control border-[1.5px] border-line-strong bg-canvas p-0.5', className)}
    >
      {OPTIONS.map(({ mode: optionMode, label, icon: Icon }) => {
        const active = optionMode === mode;
        return (
          <button
            key={optionMode}
            type="button"
            aria-label={label}
            aria-pressed={active}
            onClick={() => {
              void setMode(optionMode);
            }}
            className={cx(
              'grid size-11 cursor-pointer place-items-center rounded-[8px] border-[1.5px] md:size-8',
              'transition-[border-color,background-color] duration-120 ease-out',
              active
                ? 'border-keyline bg-elevated text-ink'
                : 'border-transparent text-ink-muted hover:text-ink',
            )}
          >
            <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}
