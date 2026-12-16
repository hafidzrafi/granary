export type CalculatorDigit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
export type CalculatorOp = '+' | '-' | '*' | '/';

export interface CalculatorState {
  readonly display: string;
  readonly accumulator: number | null;
  readonly pendingOp: CalculatorOp | null;
  readonly waitingForOperand: boolean;
  readonly error: string | null;
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

function toSafeInt(value: bigint): number | null {
  if (value > MAX_SAFE || value < MIN_SAFE) {
    return null;
  }
  const num = Number(value);
  return Number.isSafeInteger(num) ? num : null;
}

function parseDisplayInt(display: string): number {
  const parsed = Number(display);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

function computeBinary(left: number, op: CalculatorOp, right: number): { value: number; error: null } | { value: 0; error: string } {
  if (op === '/') {
    if (right === 0) {
      return { value: 0, error: 'Cannot divide by zero' };
    }
    const rounded = Math.round(left / right);
    if (!Number.isSafeInteger(rounded)) {
      return { value: 0, error: 'Amount exceeds safe limit' };
    }
    return { value: rounded === 0 ? 0 : rounded, error: null };
  }

  const a = BigInt(left);
  const b = BigInt(right);
  const raw = op === '+' ? a + b : op === '-' ? a - b : a * b;
  const safe = toSafeInt(raw);
  if (safe === null) {
    return { value: 0, error: 'Amount exceeds safe limit' };
  }
  return { value: safe === 0 ? 0 : safe, error: null };
}

export function createCalculatorState(initialAmount = 0): CalculatorState {
  const safe = Number.isSafeInteger(initialAmount) ? Math.max(0, initialAmount) : 0;
  return {
    display: String(safe),
    accumulator: null,
    pendingOp: null,
    waitingForOperand: false,
    error: null,
  };
}

export function clearCalculator(): CalculatorState {
  return createCalculatorState(0);
}

export function clearEntry(state: CalculatorState): CalculatorState {
  if (state.error !== null) {
    return createCalculatorState(0);
  }
  return {
    ...state,
    display: '0',
    waitingForOperand: false,
  };
}

export function inputDigit(state: CalculatorState, digit: CalculatorDigit): CalculatorState {
  if (state.error !== null) {
    return {
      display: digit,
      accumulator: null,
      pendingOp: null,
      waitingForOperand: false,
      error: null,
    };
  }
  if (state.waitingForOperand) {
    return {
      ...state,
      display: digit,
      waitingForOperand: false,
    };
  }
  const candidate = state.display === '0' ? digit : `${state.display}${digit}`;
  const num = Number(candidate);
  if (!Number.isSafeInteger(num) || String(num) !== candidate) {
    return state;
  }
  return {
    ...state,
    display: candidate,
  };
}

export function inputTripleZero(state: CalculatorState): CalculatorState {
  if (state.error !== null) {
    return createCalculatorState(0);
  }
  if (state.waitingForOperand || state.display === '0') {
    return {
      ...state,
      display: '0',
      waitingForOperand: false,
    };
  }
  const candidate = `${state.display}000`;
  const big = BigInt(candidate);
  if (big > MAX_SAFE) {
    return state;
  }
  return {
    ...state,
    display: candidate,
  };
}

export function backspace(state: CalculatorState): CalculatorState {
  if (state.error !== null) {
    return createCalculatorState(0);
  }
  if (state.waitingForOperand) {
    return {
      ...state,
      display: '0',
      waitingForOperand: false,
    };
  }
  if (state.display.length <= 1 || (state.display.length === 2 && state.display.startsWith('-'))) {
    return {
      ...state,
      display: '0',
    };
  }
  return {
    ...state,
    display: state.display.slice(0, -1),
  };
}

export function applyOperator(state: CalculatorState, op: CalculatorOp): CalculatorState {
  if (state.error !== null) {
    return {
      display: '0',
      accumulator: 0,
      pendingOp: op,
      waitingForOperand: true,
      error: null,
    };
  }

  const current = parseDisplayInt(state.display);

  if (state.pendingOp !== null && state.accumulator !== null && !state.waitingForOperand) {
    const result = computeBinary(state.accumulator, state.pendingOp, current);
    if (result.error !== null) {
      return {
        display: '0',
        accumulator: null,
        pendingOp: null,
        waitingForOperand: true,
        error: result.error,
      };
    }
    return {
      display: String(result.value),
      accumulator: result.value,
      pendingOp: op,
      waitingForOperand: true,
      error: null,
    };
  }

  return {
    ...state,
    accumulator: current,
    pendingOp: op,
    waitingForOperand: true,
  };
}

export function evaluateCalculator(state: CalculatorState): CalculatorState {
  if (state.error !== null) {
    return state;
  }
  if (state.pendingOp === null || state.accumulator === null) {
    return {
      ...state,
      waitingForOperand: true,
    };
  }

  const current = parseDisplayInt(state.display);
  const result = computeBinary(state.accumulator, state.pendingOp, current);
  if (result.error !== null) {
    return {
      display: '0',
      accumulator: null,
      pendingOp: null,
      waitingForOperand: true,
      error: result.error,
    };
  }

  return {
    display: String(result.value),
    accumulator: null,
    pendingOp: null,
    waitingForOperand: true,
    error: null,
  };
}

export function calculatorValue(state: CalculatorState): number {
  if (state.error !== null) {
    return 0;
  }
  const parsed = parseDisplayInt(state.display);
  return Math.max(0, parsed);
}