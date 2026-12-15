export type Rupiah = number & { readonly __brand: 'Rupiah' };

/**
 * Validates that a numeric value is a safe integer Rupiah amount and normalizes -0 to 0.
 */
export function assertSafeRupiah(value: number): Rupiah {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Expected safe integer Rupiah value, received: ${String(value)}`);
  }
  const normalized = value === 0 ? 0 : value;
  return normalized as Rupiah;
}

/**
 * Parses a numeric or formatted IDR string (e.g. "Rp 1.250.000", "-Rp 50.000") into a safe integer Rupiah.
 */
export function parseIdr(input: string | number): Rupiah {
  if (typeof input === 'number') {
    return assertSafeRupiah(input);
  }

  let raw = input.trim();
  if (raw.length === 0) {
    throw new RangeError('Empty IDR input');
  }

  let sign = 1;
  if (raw.startsWith('-')) {
    sign = -1;
    raw = raw.slice(1).trim();
  } else if (raw.startsWith('+')) {
    raw = raw.slice(1).trim();
  }

  raw = raw.replace(/^(?:rp|idr)\s*/i, '').trim();

  if (raw.startsWith('-')) {
    if (sign === -1) {
      throw new RangeError(`Invalid IDR sign placement: ${input}`);
    }
    sign = -1;
    raw = raw.slice(1).trim();
  } else if (raw.startsWith('+')) {
    raw = raw.slice(1).trim();
  }

  if (raw.length === 0) {
    throw new RangeError(`Missing numeric digits in IDR input: ${input}`);
  }

  let digits: string;
  if (/^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,0+)?$/.test(raw)) {
    digits = raw.replace(/,0+$/, '').replaceAll('.', '');
  } else if (/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.0+)?$/.test(raw)) {
    digits = raw.replace(/\.0+$/, '').replaceAll(',', '');
  } else {
    throw new RangeError(`Invalid integer IDR format: ${input}`);
  }

  const parsedBigInt = BigInt(digits) * BigInt(sign);
  const parsedNumber = Number(parsedBigInt);
  if (!Number.isSafeInteger(parsedNumber) || BigInt(parsedNumber) !== parsedBigInt) {
    throw new RangeError(`IDR value exceeds safe integer range: ${input}`);
  }

  return assertSafeRupiah(parsedNumber);
}

export interface FormatIdrOptions {
  readonly showSign?: boolean;
  readonly withPrefix?: boolean;
}

/**
 * Formats a safe integer Rupiah value with Indonesian dot thousands grouping.
 */
export function formatIdr(amount: number, options: FormatIdrOptions = {}): string {
  const safe = assertSafeRupiah(amount);
  const { showSign = false, withPrefix = true } = options;

  const absGrouped = Math.abs(safe)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');

  const prefix = withPrefix ? 'Rp ' : '';
  if (safe < 0) {
    return `-${prefix}${absGrouped}`;
  }
  if (safe > 0 && showSign) {
    return `+${prefix}${absGrouped}`;
  }
  return `${prefix}${absGrouped}`;
}

/**
 * Sums an array of safe integer Rupiah values, verifying no intermediate or final overflow occurs.
 */
export function sumRupiah(values: readonly number[]): Rupiah {
  let total = 0;
  for (const value of values) {
    const safe = assertSafeRupiah(value);
    total = assertSafeRupiah(total + safe);
  }
  return assertSafeRupiah(total);
}
