import { ThemeSwitch } from './ThemeSwitch';

/**
 * Compact mobile header. Screens own their month, search, and filter controls below it.
 */
export function TopBar() {
  return (
    <header className="sticky top-0 z-10 flex h-14 items-center justify-between gap-2 border-b-2 border-line bg-rail px-4 pt-[env(safe-area-inset-top)] md:hidden">
      <div className="flex items-center gap-2">
        <span className="font-display text-xl font-medium">Granary</span>
        <span className="rounded-full bg-fill-warning px-2 py-[3px] font-mono text-[11px] font-bold text-ribbon-ink">
          IDR
        </span>
      </div>
      <ThemeSwitch />
    </header>
  );
}
