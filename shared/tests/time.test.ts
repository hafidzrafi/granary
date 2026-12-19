import { describe, expect, it } from 'vitest';
import {
  JAKARTA,
  SCHEDULE_CADENCES,
  addMonths,
  jakartaDate,
  jakartaDayDiff,
  jakartaMonth,
  monthBounds,
  nextCadenceDate,
  remainingDaysInMonth,
} from '../src/time.js';

describe('time helpers (Asia/Jakarta and 14 repeat cadences)', () => {
  it('uses Asia/Jakarta constant', () => {
    expect(JAKARTA).toBe('Asia/Jakarta');
  });

  describe('UTC vs UTC+7 rollover boundaries', () => {
    it('rolls UTC 17:00+ to the next calendar day in Jakarta', () => {
      expect(jakartaDate('2026-12-15T16:59:59.999Z')).toBe('2026-12-15');
      expect(jakartaDate('2026-12-15T17:00:00.000Z')).toBe('2026-12-16');
      expect(jakartaMonth('2026-12-31T16:59:59.000Z')).toBe('2026-12');
      expect(jakartaMonth('2026-12-31T17:00:00.000Z')).toBe('2027-01');
    });

    it('accepts valid YYYY-MM-DD strings and rejects invalid calendar dates', () => {
      expect(jakartaDate('2024-02-29')).toBe('2024-02-29');
      expect(() => jakartaDate('2023-02-29')).toThrow();
      expect(() => jakartaDate('not-a-date')).toThrow();
    });
  });

  describe('monthBounds, addMonths, jakartaDayDiff, and remainingDaysInMonth', () => {
    it('computes leap and non-leap February bounds', () => {
      expect(monthBounds('2024-02')).toEqual({
        month: '2024-02',
        startDate: '2024-02-01',
        endDate: '2024-02-29',
        daysInMonth: 29,
      });
      expect(monthBounds('2025-02')).toEqual({
        month: '2025-02',
        startDate: '2025-02-01',
        endDate: '2025-02-28',
        daysInMonth: 28,
      });
    });

    it('adds months across year boundaries', () => {
      expect(addMonths('2026-11', 2)).toBe('2027-01');
      expect(addMonths('2026-01', -1)).toBe('2025-12');
    });

    it('computes signed day differences', () => {
      expect(jakartaDayDiff('2024-02-28', '2024-03-01')).toBe(2);
      expect(jakartaDayDiff('2024-03-01', '2024-02-28')).toBe(-2);
    });

    it('computes inclusive remaining days in month in Asia/Jakarta', () => {
      expect(remainingDaysInMonth('2024-02-29T05:00:00.000Z')).toBe(1);
      expect(remainingDaysInMonth('2024-02-28T17:00:00.000Z')).toBe(1);
      expect(remainingDaysInMonth('2024-02-01T00:00:00.000Z')).toBe(29);
    });
  });

  describe('14 supported repeat cadences', () => {
    it('exposes exactly 14 cadences including twice_a_month without installment cycles', () => {
      expect(SCHEDULE_CADENCES).toHaveLength(14);
      expect(SCHEDULE_CADENCES).toEqual([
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
      ]);
    });

    it('steps daily, weekday, weekend, and weekly cadences accurately', () => {
      expect(nextCadenceDate('2026-12-15', 'every_day')).toBe('2026-12-16');
      // 2026-12-18 is Friday -> next weekday is Monday 2026-12-21
      expect(nextCadenceDate('2026-12-18', 'weekdays')).toBe('2026-12-21');
      // 2026-12-19 is Saturday -> next weekday is Monday 2026-12-21
      expect(nextCadenceDate('2026-12-19', 'weekdays')).toBe('2026-12-21');
      // 2026-12-18 is Friday -> next weekend is Saturday 2026-12-19
      expect(nextCadenceDate('2026-12-18', 'weekends')).toBe('2026-12-19');
      // 2026-12-19 is Saturday -> next weekend is Sunday 2026-12-20
      expect(nextCadenceDate('2026-12-19', 'weekends')).toBe('2026-12-20');
      // 2026-12-20 is Sunday -> next weekend is Saturday 2026-12-26
      expect(nextCadenceDate('2026-12-20', 'weekends')).toBe('2026-12-26');
      expect(nextCadenceDate('2026-12-15', 'every_week')).toBe('2026-12-22');
      expect(nextCadenceDate('2026-12-15', 'every_2_weeks')).toBe('2026-12-29');
      expect(nextCadenceDate('2026-12-01', 'every_4_weeks')).toBe('2026-12-29');
    });

    it('handles leap-year end_of_month, every_month clamping, multi-month, and annual steps', () => {
      expect(nextCadenceDate('2024-01-31', 'every_month')).toBe('2024-02-29');
      expect(nextCadenceDate('2023-01-31', 'every_month')).toBe('2023-02-28');
      expect(nextCadenceDate('2024-01-31', 'every_month', 31)).toBe('2024-02-29');
      expect(nextCadenceDate('2024-02-29', 'every_month', 31)).toBe('2024-03-31');

      expect(nextCadenceDate('2024-01-31', 'end_of_month')).toBe('2024-02-29');
      expect(nextCadenceDate('2024-02-29', 'end_of_month')).toBe('2024-03-31');
      expect(nextCadenceDate('2023-01-31', 'end_of_month')).toBe('2023-02-28');
      expect(nextCadenceDate('2024-02-15', 'end_of_month')).toBe('2024-02-29');

      expect(nextCadenceDate('2024-12-31', 'every_2_months')).toBe('2025-02-28');
      expect(nextCadenceDate('2023-11-30', 'every_3_months')).toBe('2024-02-29');
      expect(nextCadenceDate('2024-10-31', 'every_4_months')).toBe('2025-02-28');
      expect(nextCadenceDate('2024-08-31', 'every_6_months')).toBe('2025-02-28');
      expect(nextCadenceDate('2024-02-29', 'annually')).toBe('2025-02-28');
    });

    it('steps twice_a_month from days 1..15 to the 16th and days 16..31 to the 1st of next month', () => {
      expect(nextCadenceDate('2026-01-01', 'twice_a_month')).toBe('2026-01-16');
      expect(nextCadenceDate('2026-01-15', 'twice_a_month')).toBe('2026-01-16');
      expect(nextCadenceDate('2026-01-16', 'twice_a_month')).toBe('2026-02-01');
      expect(nextCadenceDate('2026-01-31', 'twice_a_month')).toBe('2026-02-01');
      expect(nextCadenceDate('2024-02-15', 'twice_a_month')).toBe('2024-02-16');
      expect(nextCadenceDate('2024-02-16', 'twice_a_month')).toBe('2024-03-01');
      expect(nextCadenceDate('2024-02-29', 'twice_a_month')).toBe('2024-03-01');
      expect(nextCadenceDate('2026-12-15', 'twice_a_month')).toBe('2026-12-16');
      expect(nextCadenceDate('2026-12-16', 'twice_a_month')).toBe('2027-01-01');
      expect(nextCadenceDate('2026-12-31', 'twice_a_month')).toBe('2027-01-01');
    });
  });
});
