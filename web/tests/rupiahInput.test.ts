import { describe, expect, it } from 'vitest';
import {
  caretPositionForAnchor,
  countCaretAnchor,
  formatRupiahInputValue,
  parseRupiahInput,
} from '../src/components/ui/RupiahInput';

describe('RupiahInput pure parsing and caret anchoring', () => {
  it('parses formatted positive, negative, empty, and non-numeric strings safely', () => {
    expect(parseRupiahInput('1.250.000', { allowNegative: false, allowEmpty: false })).toEqual({
      value: 1_250_000,
      pendingMinus: false,
    });
    expect(parseRupiahInput('-50.000', { allowNegative: true, allowEmpty: false })).toEqual({
      value: -50_000,
      pendingMinus: false,
    });
    expect(parseRupiahInput('-50.000', { allowNegative: false, allowEmpty: false })).toEqual({
      value: 50_000,
      pendingMinus: false,
    });
    expect(parseRupiahInput('-', { allowNegative: true, allowEmpty: true })).toEqual({
      value: null,
      pendingMinus: true,
    });
    expect(parseRupiahInput('abc', { allowNegative: false, allowEmpty: true })).toEqual({
      value: null,
      pendingMinus: false,
    });
  });

  it('formats values and preserves caret position across thousands separators', () => {
    expect(formatRupiahInputValue(null, true)).toBe('-');
    expect(formatRupiahInputValue(null, false)).toBe('');
    expect(formatRupiahInputValue(1_250_000, false)).toBe('1.250.000');

    const anchor = countCaretAnchor('-12.345', 5, true);
    expect(anchor).toEqual({ digits: 3, hadLeadingMinus: true });
    expect(caretPositionForAnchor('-123.450', anchor)).toBe(4);
    expect(caretPositionForAnchor('-123.450', { digits: 0, hadLeadingMinus: true })).toBe(1);
  });
});
