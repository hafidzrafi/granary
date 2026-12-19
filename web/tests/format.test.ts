import { describe, expect, it } from 'vitest';
import {
  RIBBON_NAMES,
  RIBBON_PALETTE_SIZE,
  deltaTone,
  formatAgeOfMoney,
  formatCompactRupiah,
  formatDateTime,
  formatDayLabel,
  formatDelta,
  formatMonthLabel,
  formatRupiah,
  formatTime,
  ribbonColorFor,
  ribbonColorVar,
  ribbonIndex,
  ribbonIndexForName,
} from '../src/lib/format';

describe('formatRupiah', () => {
  it('groups thousands with dots and prefixes Rp', () => {
    expect(formatRupiah(1_850_000)).toBe('Rp 1.850.000');
    expect(formatRupiah(0)).toBe('Rp 0');
    expect(formatRupiah(999)).toBe('Rp 999');
  });

  it('keeps the minus on negatives and can omit the prefix', () => {
    expect(formatRupiah(-285_000)).toBe('-Rp 285.000');
    expect(formatRupiah(45_000, { withPrefix: false })).toBe('45.000');
  });

  it('rejects non-integer and unsafe amounts', () => {
    expect(() => formatRupiah(10.5)).toThrow();
    expect(() => formatRupiah(Number.MAX_SAFE_INTEGER + 2)).toThrow();
  });
});

describe('formatCompactRupiah', () => {
  it('handles zero, non-finite, and sub-thousand amounts', () => {
    expect(formatCompactRupiah(0)).toBe('0');
    expect(formatCompactRupiah(-0)).toBe('0');
    expect(formatCompactRupiah(Number.NaN)).toBe('0');
    expect(formatCompactRupiah(Number.POSITIVE_INFINITY)).toBe('0');
    expect(formatCompactRupiah(500)).toBe('500');
    expect(formatCompactRupiah(999)).toBe('999');
    expect(formatCompactRupiah(-450)).toBe('-450');
  });

  it('formats thousands, millions, and billions concisely with clean threshold transitions', () => {
    expect(formatCompactRupiah(1_000)).toBe('1k');
    expect(formatCompactRupiah(15_000)).toBe('15k');
    expect(formatCompactRupiah(744_000)).toBe('744k');
    expect(formatCompactRupiah(-744_000)).toBe('-744k');
    expect(formatCompactRupiah(999_400)).toBe('999k');
    expect(formatCompactRupiah(999_500)).toBe('1M');
    expect(formatCompactRupiah(1_000_000)).toBe('1M');
    expect(formatCompactRupiah(1_200_000)).toBe('1.2M');
    expect(formatCompactRupiah(3_500_000)).toBe('3.5M');
    expect(formatCompactRupiah(-3_500_000)).toBe('-3.5M');
    expect(formatCompactRupiah(9_960_000)).toBe('10M');
    expect(formatCompactRupiah(12_000_000)).toBe('12M');
    expect(formatCompactRupiah(999_500_000)).toBe('1B');
    expect(formatCompactRupiah(1_200_000_000)).toBe('1.2B');
    expect(formatCompactRupiah(-2_500_000_000)).toBe('-2.5B');
    expect(formatCompactRupiah(12_000_000_000)).toBe('12B');
  });
});

describe('formatDelta', () => {
  it('shows an explicit sign for non-zero deltas', () => {
    expect(formatDelta(1_500_000)).toBe('+Rp 1.500.000');
    expect(formatDelta(-410_000)).toBe('-Rp 410.000');
  });

  it('prints zero without a sign', () => {
    expect(formatDelta(0)).toBe('Rp 0');
  });
});

describe('deltaTone', () => {
  it('maps sign to a semantic tone', () => {
    expect(deltaTone(5)).toBe('income');
    expect(deltaTone(-5)).toBe('expense');
    expect(deltaTone(0)).toBe('neutral');
  });
});

describe('date labels', () => {
  it('labels a Jakarta calendar date with weekday, day, and month', () => {
    expect(formatDayLabel('2026-12-15')).toBe('Tue 15 Dec');
    expect(formatDayLabel('2026-12-01')).toBe('Tue 1 Dec');
    expect(formatDayLabel('2028-02-29')).toBe('Tue 29 Feb');
  });

  it('labels a month', () => {
    expect(formatMonthLabel('2026-12')).toBe('Dec 2026');
    expect(formatMonthLabel('2027-01')).toBe('Jan 2027');
  });

  it('rejects malformed dates, impossible calendar dates, and invalid months', () => {
    expect(() => formatDayLabel('15-12-2026')).toThrow(RangeError);
    expect(() => formatDayLabel('2025-02-31')).toThrow(RangeError);
    expect(() => formatDayLabel('2025-02-29')).toThrow(RangeError);
    expect(() => formatMonthLabel('2026-13')).toThrow(RangeError);
  });

  it('formats Age of Money with 1-decimal rounding and singular/plural units', () => {
    expect(formatAgeOfMoney(null)).toBe('--');
    expect(formatAgeOfMoney(null, true)).toBe('--');
    expect(formatAgeOfMoney(1)).toBe('1 day');
    expect(formatAgeOfMoney(1, true)).toBe('1 d');
    expect(formatAgeOfMoney(0)).toBe('0 days');
    expect(formatAgeOfMoney(13.3333333)).toBe('13.3 days');
    expect(formatAgeOfMoney(13.3333333, true)).toBe('13.3 d');
    expect(formatAgeOfMoney(12.04)).toBe('12 days');
    expect(formatAgeOfMoney(60.8)).toBe('60.8 days');
  });

  it('renders ISO instants in Asia/Jakarta', () => {
    expect(formatDateTime('2026-12-15T13:14:00.000Z')).toBe('2026-12-15 20:14');
    expect(formatTime('2026-12-15T13:14:00.000Z')).toBe('20:14');
  });

  it('rolls the Jakarta date forward across UTC midnight', () => {
    expect(formatDateTime('2026-12-15T18:00:00.000Z')).toBe('2026-12-16 01:00');
    expect(formatDateTime('2026-12-31T17:30:00.000Z')).toBe('2027-01-01 00:30');
  });

  it('rejects an invalid timestamp', () => {
    expect(() => formatDateTime('not-a-date')).toThrow(RangeError);
  });
});

describe('ribbon palette', () => {
  it('has eight named slots', () => {
    expect(RIBBON_PALETTE_SIZE).toBe(8);
    expect(RIBBON_NAMES).toHaveLength(8);
  });

  it('maps the same key to the same slot every time', () => {
    expect(ribbonIndex('Food')).toBe(ribbonIndex('Food'));
    expect(ribbonColorFor('7f9c1d0e')).toBe(ribbonColorFor('7f9c1d0e'));
  });

  it('keeps every key inside the palette and uses more than one slot', () => {
    const keys = Array.from({ length: 200 }, (_, i) => `category-${String(i)}`);
    const slots = new Set(keys.map(ribbonIndex));
    for (const slot of slots) {
      expect(slot).toBeGreaterThanOrEqual(0);
      expect(slot).toBeLessThan(RIBBON_PALETTE_SIZE);
    }
    expect(slots.size).toBe(RIBBON_PALETTE_SIZE);
  });

  it('emits theme-aware CSS variables', () => {
    expect(ribbonColorVar(0)).toBe('var(--ribbon-1)');
    expect(ribbonColorVar(7)).toBe('var(--ribbon-8)');
    expect(ribbonColorVar(8)).toBe('var(--ribbon-1)');
    expect(ribbonColorVar(-1)).toBe('var(--ribbon-8)');
  });

  it('resolves assigned names and light-theme aliases', () => {
    expect(ribbonIndexForName('mint')).toBe(1);
    expect(ribbonIndexForName(' Sky ')).toBe(2);
    expect(ribbonIndexForName('blush')).toBe(3);
    expect(ribbonIndexForName('sand')).toBe(7);
    expect(ribbonIndexForName('default')).toBeNull();
    expect(ribbonIndexForName('__proto__')).toBeNull();
  });

  it('prefers an assigned name over the hash and falls back when it is unknown', () => {
    expect(ribbonColorFor('anything', 'lilac')).toBe('var(--ribbon-5)');
    expect(ribbonColorFor('anything', 'default')).toBe(ribbonColorVar(ribbonIndex('anything')));
    expect(ribbonColorFor('anything', null)).toBe(ribbonColorVar(ribbonIndex('anything')));
  });
});
