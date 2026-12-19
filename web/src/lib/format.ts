import { JAKARTA_TIMEZONE, formatIdr, parseDateParts } from '@granary/shared';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

export interface RupiahFormatOptions {
  readonly withPrefix?: boolean;
  readonly showSign?: boolean;
}

/**
 * Formats integer Rupiah with dot grouping, e.g. `Rp 1.850.000`. Negative values keep a leading minus.
 */
export function formatRupiah(amount: number, options: RupiahFormatOptions = {}): string {
  return formatIdr(amount, options);
}

/**
 * Formats Rupiah concisely for dense chart axes and calendar cells (`0`, `500`, `15k`, `744k`, `1.2M`, `12M`, `1.2B`).
 */
export function formatCompactRupiah(amount: number): string {
  if (!Number.isFinite(amount)) return '0';
  const roundedAbs = Math.round(Math.abs(amount));
  if (roundedAbs === 0) return '0';

  const sign = amount < 0 ? '-' : '';
  if (roundedAbs >= 999_500_000) {
    const scaled = roundedAbs / 1_000_000_000;
    if (scaled >= 10) return `${sign}${String(Math.round(scaled))}B`;
    const oneDecimal = Math.round(scaled * 10) / 10;
    if (oneDecimal >= 10) return `${sign}${String(Math.round(oneDecimal))}B`;
    return `${sign}${Number.isInteger(oneDecimal) ? String(oneDecimal) : oneDecimal.toFixed(1)}B`;
  }
  if (roundedAbs >= 999_500) {
    const scaled = roundedAbs / 1_000_000;
    if (scaled >= 10) return `${sign}${String(Math.round(scaled))}M`;
    const oneDecimal = Math.round(scaled * 10) / 10;
    if (oneDecimal >= 10) return `${sign}${String(Math.round(oneDecimal))}M`;
    return `${sign}${Number.isInteger(oneDecimal) ? String(oneDecimal) : oneDecimal.toFixed(1)}M`;
  }
  if (roundedAbs >= 1_000) {
    return `${sign}${String(Math.round(roundedAbs / 1_000))}k`;
  }
  return `${sign}${String(roundedAbs)}`;
}

/**
 * Formats a signed change: `+Rp 1.500.000`, `-Rp 285.000`, and `Rp 0` for zero.
 */
export function formatDelta(amount: number, options: Omit<RupiahFormatOptions, 'showSign'> = {}): string {
  return formatIdr(amount, { ...options, showSign: true });
}

export type DeltaTone = 'income' | 'expense' | 'neutral';

export function deltaTone(amount: number): DeltaTone {
  if (amount > 0) return 'income';
  if (amount < 0) return 'expense';
  return 'neutral';
}

function datePartsOf(dateStr: string): { year: number; month: number; day: number } {
  return parseDateParts(dateStr);
}

/**
 * Formats FIFO Age of Money in days, rounded to at most 1 decimal place (`--` when unavailable).
 */
export function formatAgeOfMoney(days: number | null, compact = false): string {
  if (days === null || !Number.isFinite(days)) return '--';
  const rounded = Math.round(days * 10) / 10;
  const formatted = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  if (compact) return `${formatted} d`;
  return rounded === 1 ? '1 day' : `${formatted} days`;
}

/**
 * `2026-12-15` becomes `Tue 15 Dec`. The input is already a Jakarta calendar date, so no zone math applies.
 */
export function formatDayLabel(dateStr: string): string {
  const { year, month, day } = datePartsOf(dateStr);
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] ?? '';
  const monthName = MONTHS[month - 1] ?? '';
  return `${weekday} ${String(day)} ${monthName}`;
}

/**
 * `2026-12` becomes `Dec 2026`.
 */
export function formatMonthLabel(monthStr: string): string {
  const match = MONTH_RE.exec(monthStr);
  if (match === null) {
    throw new RangeError(`Invalid YYYY-MM month string: ${monthStr}`);
  }
  return `${MONTHS[Number(match[2]) - 1] ?? ''} ${match[1] ?? ''}`;
}

const jakartaParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: JAKARTA_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function jakartaFields(iso: string): { date: string; time: string } {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) {
    throw new RangeError(`Invalid ISO timestamp: ${iso}`);
  }
  const fields = new Map<string, string>();
  for (const part of jakartaParts.formatToParts(instant)) {
    fields.set(part.type, part.value);
  }
  const get = (type: string): string => fields.get(type) ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`,
  };
}

/**
 * Wall-clock time of an ISO instant in Asia/Jakarta, e.g. `20:14`.
 */
export function formatTime(iso: string): string {
  return jakartaFields(iso).time;
}

/**
 * Calendar date and time of an ISO instant in Asia/Jakarta, e.g. `2026-12-15 20:14`.
 */
export function formatDateTime(iso: string): string {
  const { date, time } = jakartaFields(iso);
  return `${date} ${time}`;
}

export const RIBBON_NAMES = ['butter', 'mint', 'sky', 'coral', 'lilac', 'apricot', 'sage', 'rose'] as const;
export type RibbonName = (typeof RIBBON_NAMES)[number];

const RIBBON_ALIASES: Readonly<Record<string, RibbonName>> = {
  blush: 'coral',
  sand: 'rose',
};

export const RIBBON_PALETTE_SIZE = RIBBON_NAMES.length;

/**
 * Deterministic FNV-1a hash of a key into a 0-based ribbon palette slot.
 */
export function ribbonIndex(key: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % RIBBON_PALETTE_SIZE;
}

/**
 * Resolves a user-assigned ribbon name (including the light-theme aliases `blush` and `sand`) to a palette slot.
 * Returns `null` for unknown names such as the note default.
 */
export function ribbonIndexForName(name: string): number | null {
  const normalized = name.trim().toLowerCase();
  const canonical = Object.hasOwn(RIBBON_ALIASES, normalized) ? RIBBON_ALIASES[normalized] : normalized;
  const index = RIBBON_NAMES.findIndex((candidate) => candidate === canonical);
  return index === -1 ? null : index;
}

/**
 * CSS color for a ribbon slot. The variable is theme-aware, so one string works in Dark and Light.
 */
export function ribbonColorVar(index: number): string {
  const slot = ((Math.trunc(index) % RIBBON_PALETTE_SIZE) + RIBBON_PALETTE_SIZE) % RIBBON_PALETTE_SIZE;
  return `var(--ribbon-${String(slot + 1)})`;
}

/**
 * Ribbon color for a category (or any entity) key, preferring an explicit user-assigned name when valid.
 */
export function ribbonColorFor(key: string, assignedName?: string | null): string {
  if (assignedName !== undefined && assignedName !== null) {
    const assigned = ribbonIndexForName(assignedName);
    if (assigned !== null) return ribbonColorVar(assigned);
  }
  return ribbonColorVar(ribbonIndex(key));
}
