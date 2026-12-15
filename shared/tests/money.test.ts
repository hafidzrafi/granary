import { describe, expect, it } from 'vitest';
import { assertSafeRupiah, formatIdr, parseIdr, sumRupiah } from '../src/money.js';

describe('money helpers (Rupiah integer precision)', () => {
  describe('assertSafeRupiah', () => {
    it('accepts zero, positive, and negative safe integers', () => {
      expect(assertSafeRupiah(0)).toBe(0);
      expect(assertSafeRupiah(-0)).toBe(0);
      expect(assertSafeRupiah(150_000)).toBe(150_000);
      expect(assertSafeRupiah(-2_500_000)).toBe(-2_500_000);
      expect(assertSafeRupiah(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
    });

    it('rejects floats, NaN, Infinity, and unsafe integers', () => {
      expect(() => assertSafeRupiah(12.5)).toThrow();
      expect(() => assertSafeRupiah(Number.NaN)).toThrow();
      expect(() => assertSafeRupiah(Number.POSITIVE_INFINITY)).toThrow();
      expect(() => assertSafeRupiah(Number.MAX_SAFE_INTEGER + 1)).toThrow();
      expect(() => assertSafeRupiah(Number.MIN_SAFE_INTEGER - 1)).toThrow();
    });
  });

  describe('parseIdr', () => {
    it('parses integer numbers and formatted IDR strings', () => {
      expect(parseIdr(50_000)).toBe(50_000);
      expect(parseIdr('0')).toBe(0);
      expect(parseIdr('50000')).toBe(50_000);
      expect(parseIdr('Rp 50.000')).toBe(50_000);
      expect(parseIdr('Rp1.250.000')).toBe(1_250_000);
      expect(parseIdr('Rp 1.250.000,00')).toBe(1_250_000);
      expect(parseIdr('-Rp 75.000')).toBe(-75_000);
      expect(parseIdr('Rp -75.000')).toBe(-75_000);
      expect(parseIdr('IDR 10,000,000')).toBe(10_000_000);
    });

    it('rejects fractional amounts, invalid strings, and integer overflow', () => {
      expect(() => parseIdr('')).toThrow();
      expect(() => parseIdr('Rp ')).toThrow();
      expect(() => parseIdr('12.5')).toThrow();
      expect(() => parseIdr('1.500,25')).toThrow();
      expect(() => parseIdr('abc')).toThrow();
      expect(() => parseIdr('9007199254740992')).toThrow();
      expect(() => parseIdr('9007199254740993')).toThrow();
    });
  });

  describe('formatIdr', () => {
    it('formats positive, zero, and negative Rupiah values with dot grouping', () => {
      expect(formatIdr(0)).toBe('Rp 0');
      expect(formatIdr(500)).toBe('Rp 500');
      expect(formatIdr(1_250_000)).toBe('Rp 1.250.000');
      expect(formatIdr(-75_000)).toBe('-Rp 75.000');
    });

    it('supports explicit plus sign when requested', () => {
      expect(formatIdr(50_000, { showSign: true })).toBe('+Rp 50.000');
      expect(formatIdr(0, { showSign: true })).toBe('Rp 0');
      expect(formatIdr(-50_000, { showSign: true })).toBe('-Rp 50.000');
    });

    it('rejects non-integer inputs', () => {
      expect(() => formatIdr(10.25)).toThrow();
    });
  });

  describe('sumRupiah', () => {
    it('sums safe integers and detects overflow', () => {
      expect(sumRupiah([])).toBe(0);
      expect(sumRupiah([10_000, 25_000, -5_000])).toBe(30_000);
      expect(() => sumRupiah([Number.MAX_SAFE_INTEGER, 1])).toThrow();
    });
  });
});
