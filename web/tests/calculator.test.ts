import { describe, expect, it } from 'vitest';
import {
  applyOperator,
  backspace,
  calculatorValue,
  clearCalculator,
  clearEntry,
  createCalculatorState,
  evaluateCalculator,
  inputDigit,
  inputTripleZero,
} from '../src/lib/calculator';

describe('calculator reducer', () => {
  it('initializes at zero or a given integer amount', () => {
    const empty = createCalculatorState();
    expect(empty.display).toBe('0');
    expect(calculatorValue(empty)).toBe(0);
    expect(empty.error).toBeNull();

    const preset = createCalculatorState(125_000);
    expect(preset.display).toBe('125000');
    expect(calculatorValue(preset)).toBe(125_000);
  });

  it('appends digits and the 000 shortcut without leading zeros', () => {
    let state = createCalculatorState();
    state = inputDigit(state, '0');
    state = inputTripleZero(state);
    expect(state.display).toBe('0');

    state = inputDigit(state, '4');
    state = inputDigit(state, '5');
    state = inputTripleZero(state);
    expect(state.display).toBe('45000');
    expect(calculatorValue(state)).toBe(45_000);
  });

  it('handles backspace and clear entry', () => {
    let state = createCalculatorState(1250);
    state = backspace(state);
    expect(state.display).toBe('125');
    state = backspace(state);
    state = backspace(state);
    state = backspace(state);
    expect(state.display).toBe('0');

    state = createCalculatorState(500);
    state = applyOperator(state, '+');
    state = inputDigit(state, '9');
    state = inputDigit(state, '9');
    state = clearEntry(state);
    expect(state.display).toBe('0');
    expect(state.pendingOp).toBe('+');

    state = clearCalculator();
    expect(state.display).toBe('0');
    expect(state.pendingOp).toBeNull();
    expect(state.accumulator).toBeNull();
  });

  it('evaluates basic arithmetic and chained operations', () => {
    let state = createCalculatorState(10_000);
    state = applyOperator(state, '+');
    state = inputDigit(state, '5');
    state = inputTripleZero(state);
    state = applyOperator(state, '*');
    expect(state.display).toBe('15000');
    expect(state.accumulator).toBe(15_000);
    expect(state.pendingOp).toBe('*');

    state = inputDigit(state, '3');
    state = applyOperator(state, '-');
    expect(state.display).toBe('45000');

    state = inputDigit(state, '2');
    state = inputTripleZero(state);
    state = evaluateCalculator(state);
    expect(state.display).toBe('43000');
    expect(state.pendingOp).toBeNull();
    expect(calculatorValue(state)).toBe(43_000);
  });

  it('replaces the pending operator when another operator is pressed before entering a second operand', () => {
    let state = createCalculatorState(20_000);
    state = applyOperator(state, '+');
    state = applyOperator(state, '-');
    state = inputDigit(state, '5');
    state = inputTripleZero(state);
    state = evaluateCalculator(state);
    expect(state.display).toBe('15000');
  });

  it('rounds integer division with Math.round and guards division by zero', () => {
    let state = createCalculatorState(10);
    state = applyOperator(state, '/');
    state = inputDigit(state, '3');
    state = evaluateCalculator(state);
    expect(state.display).toBe('3');

    state = createCalculatorState(11);
    state = applyOperator(state, '/');
    state = inputDigit(state, '3');
    state = evaluateCalculator(state);
    expect(state.display).toBe('4');

    state = createCalculatorState(5);
    state = applyOperator(state, '/');
    state = inputDigit(state, '2');
    state = evaluateCalculator(state);
    expect(state.display).toBe('3');

    state = createCalculatorState(10_000);
    state = applyOperator(state, '/');
    state = inputDigit(state, '0');
    state = evaluateCalculator(state);
    expect(state.error).toBe('Cannot divide by zero');
    expect(calculatorValue(state)).toBe(0);
  });

  it('guards against integer overflow beyond Number.MAX_SAFE_INTEGER', () => {
    let state = createCalculatorState(Number.MAX_SAFE_INTEGER);
    state = inputDigit(state, '9');
    expect(state.display).toBe(String(Number.MAX_SAFE_INTEGER));

    state = inputTripleZero(state);
    expect(state.display).toBe(String(Number.MAX_SAFE_INTEGER));

    state = applyOperator(state, '*');
    state = inputDigit(state, '2');
    state = evaluateCalculator(state);
    expect(state.error).toBe('Amount exceeds safe limit');
    expect(calculatorValue(state)).toBe(0);
  });

  it('starts a fresh operand when typing a digit right after evaluate', () => {
    let state = createCalculatorState(100);
    state = applyOperator(state, '+');
    state = inputDigit(state, '5');
    state = inputDigit(state, '0');
    state = evaluateCalculator(state);
    expect(state.display).toBe('150');

    state = inputDigit(state, '7');
    expect(state.display).toBe('7');
    expect(state.accumulator).toBeNull();
  });
});
