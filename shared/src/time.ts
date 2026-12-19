export const JAKARTA = 'Asia/Jakarta' as const;
export const JAKARTA_TIMEZONE = JAKARTA;
export const JAKARTA_OFFSET_MS = 7 * 60 * 60 * 1000;

export const SCHEDULE_CADENCES = [
  'every_day',
  'weekdays',
  'weekends',
  'every_week',
  'every_2_weeks',
  'every_4_weeks',
  'twice_a_month',
  'every_month',
  'end_of_month',
  'every_2_months',
  'every_3_months',
  'every_4_months',
  'every_6_months',
  'annually',
] as const;

export type ScheduleCadence = (typeof SCHEDULE_CADENCES)[number];

export interface MonthBounds {
  readonly month: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly daysInMonth: number;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

function pad2(n: number): string {
  return n.toString().padStart(2, '0');
}

function pad4(n: number): string {
  return n.toString().padStart(4, '0');
}

/**
 * Returns the number of days in a given Gregorian calendar year and 1-indexed month.
 */
export function daysInMonth(year: number, month: number): number {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError(`Invalid year/month: ${String(year)}-${String(month)}`);
  }
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Parses and validates a YYYY-MM-DD calendar date string.
 */
export function parseDateParts(dateStr: string): { year: number; month: number; day: number } {
  const match = DATE_RE.exec(dateStr);
  if (match === null) {
    throw new RangeError(`Invalid YYYY-MM-DD date string: ${dateStr}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) {
    throw new RangeError(`Invalid month in date string: ${dateStr}`);
  }
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) {
    throw new RangeError(`Invalid day in date string: ${dateStr}`);
  }
  return { year, month, day };
}

/**
 * Checks whether a string is a valid YYYY-MM-DD calendar date.
 */
export function isValidJakartaDate(value: string): boolean {
  try {
    parseDateParts(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks whether a string is a valid YYYY-MM calendar month.
 */
export function isValidJakartaMonth(value: string): boolean {
  return MONTH_RE.test(value);
}

/**
 * Formats integer year, 1-indexed month, and day as YYYY-MM-DD.
 */
export function formatDateParts(year: number, month: number, day: number): string {
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) {
    throw new RangeError(`Invalid date parts: ${String(year)}-${String(month)}-${String(day)}`);
  }
  return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Converts a Date, timestamp, ISO string, or YYYY-MM-DD string to YYYY-MM-DD in Asia/Jakarta (UTC+7).
 */
export function jakartaDate(input: Date | string | number = new Date()): string {
  if (typeof input === 'string' && DATE_RE.test(input)) {
    parseDateParts(input);
    return input;
  }

  const ms =
    input instanceof Date
      ? input.getTime()
      : typeof input === 'number'
        ? input
        : Date.parse(input);

  if (!Number.isFinite(ms)) {
    throw new RangeError(`Invalid date input: ${String(input)}`);
  }

  const shifted = new Date(ms + JAKARTA_OFFSET_MS);
  return `${pad4(shifted.getUTCFullYear())}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

/**
 * Converts an input instant or YYYY-MM string to YYYY-MM in Asia/Jakarta (UTC+7).
 */
export function jakartaMonth(input: Date | string | number = new Date()): string {
  if (typeof input === 'string' && MONTH_RE.test(input)) {
    return input;
  }
  return jakartaDate(input).slice(0, 7);
}

/**
 * Returns the current UTC ISO-8601 timestamp string.
 */
export function jakartaNowIso(): string {
  return new Date().toISOString();
}

/**
 * Returns signed integer days (toDate - fromDate) between two YYYY-MM-DD dates.
 */
export function jakartaDayDiff(fromDate: string, toDate: string): number {
  const from = parseDateParts(fromDate);
  const to = parseDateParts(toDate);
  const fromUtc = Date.UTC(from.year, from.month - 1, from.day);
  const toUtc = Date.UTC(to.year, to.month - 1, to.day);
  return Math.round((toUtc - fromUtc) / 86_400_000);
}

/**
 * Adds a signed integer number of calendar months to a YYYY-MM string.
 */
export function addMonths(monthStr: string, delta: number): string {
  const match = MONTH_RE.exec(monthStr);
  if (match === null || !Number.isInteger(delta)) {
    throw new RangeError(`Invalid month or delta: ${monthStr}, ${String(delta)}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const totalMonths = year * 12 + (month - 1) + delta;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12 + 12) % 12 + 1;
  return `${pad4(targetYear)}-${pad2(targetMonth)}`;
}

/**
 * Adds a signed integer number of calendar days to a YYYY-MM-DD string.
 */
export function addDays(dateStr: string, deltaDays: number): string {
  if (!Number.isInteger(deltaDays)) {
    throw new RangeError(`Day delta must be an integer: ${String(deltaDays)}`);
  }
  const { year, month, day } = parseDateParts(dateStr);
  const utc = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return `${pad4(utc.getUTCFullYear())}-${pad2(utc.getUTCMonth() + 1)}-${pad2(utc.getUTCDate())}`;
}

/**
 * Returns startDate, endDate, and daysInMonth for a YYYY-MM month.
 */
export function monthBounds(monthStr: string): MonthBounds {
  const match = MONTH_RE.exec(monthStr);
  if (match === null) {
    throw new RangeError(`Invalid YYYY-MM month string: ${monthStr}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const count = daysInMonth(year, month);
  return {
    month: monthStr,
    startDate: `${monthStr}-01`,
    endDate: `${monthStr}-${pad2(count)}`,
    daysInMonth: count,
  };
}

/**
 * Returns the number of days remaining in the Jakarta calendar month inclusive of the given day (>= 1).
 */
export function remainingDaysInMonth(now: Date | string | number = new Date()): number {
  const dateStr = jakartaDate(now);
  const { year, month, day } = parseDateParts(dateStr);
  const totalDays = daysInMonth(year, month);
  return Math.max(1, totalDays - day + 1);
}

function addMonthsClamped(dateStr: string, deltaMonths: number, anchorDay?: number): string {
  const { year, month, day } = parseDateParts(dateStr);
  const targetMonthStr = addMonths(`${pad4(year)}-${pad2(month)}`, deltaMonths);
  const targetYear = Number(targetMonthStr.slice(0, 4));
  const targetMonth = Number(targetMonthStr.slice(5, 7));
  const maxDay = daysInMonth(targetYear, targetMonth);
  const desiredDay = anchorDay ?? day;
  return formatDateParts(targetYear, targetMonth, Math.min(desiredDay, maxDay));
}

function weekdayOf(dateStr: string): number {
  const { year, month, day } = parseDateParts(dateStr);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/**
 * Computes the next scheduled YYYY-MM-DD occurrence for any of the 14 supported repeat cadences.
 */
export function nextCadenceDate(
  currentDate: string,
  cadence: ScheduleCadence,
  anchorDay?: number,
): string {
  const { year, month, day } = parseDateParts(currentDate);

  switch (cadence) {
    case 'every_day':
      return addDays(currentDate, 1);
    case 'weekdays': {
      const dow = weekdayOf(currentDate);
      if (dow === 5) return addDays(currentDate, 3);
      if (dow === 6) return addDays(currentDate, 2);
      return addDays(currentDate, 1);
    }
    case 'weekends': {
      const dow = weekdayOf(currentDate);
      if (dow === 6) return addDays(currentDate, 1);
      if (dow === 0) return addDays(currentDate, 6);
      return addDays(currentDate, 6 - dow);
    }
    case 'every_week':
      return addDays(currentDate, 7);
    case 'every_2_weeks':
      return addDays(currentDate, 14);
    case 'every_4_weeks':
      return addDays(currentDate, 28);
    case 'twice_a_month': {
      if (day <= 15) {
        return formatDateParts(year, month, 16);
      }
      const nextMonthStr = addMonths(`${pad4(year)}-${pad2(month)}`, 1);
      return `${nextMonthStr}-01`;
    }
    case 'every_month':
      return addMonthsClamped(currentDate, 1, anchorDay);
    case 'end_of_month': {
      const currentMonthStr = `${pad4(year)}-${pad2(month)}`;
      const currentMaxDay = daysInMonth(year, month);
      if (day < currentMaxDay) {
        return formatDateParts(year, month, currentMaxDay);
      }
      const nextMonthStr = addMonths(currentMonthStr, 1);
      return monthBounds(nextMonthStr).endDate;
    }
    case 'every_2_months':
      return addMonthsClamped(currentDate, 2, anchorDay);
    case 'every_3_months':
      return addMonthsClamped(currentDate, 3, anchorDay);
    case 'every_4_months':
      return addMonthsClamped(currentDate, 4, anchorDay);
    case 'every_6_months':
      return addMonthsClamped(currentDate, 6, anchorDay);
    case 'annually':
      return addMonthsClamped(currentDate, 12, anchorDay);
  }
}
