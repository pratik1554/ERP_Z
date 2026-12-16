import { Decimal } from 'decimal.js';

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });

export function toMoneyString(value: Decimal.Value): string {
  const decimal = new Decimal(value);
  if (!decimal.isFinite()) {
    throw new Error('Money must be finite');
  }
  if (decimal.decimalPlaces() > 6) {
    throw new Error('Money cannot have more than 6 fractional digits');
  }
  return decimal.toFixed(decimal.decimalPlaces());
}

export function addMoney(left: string, right: string): string {
  return toMoneyString(new Decimal(left).plus(right));
}

export function negateMoney(value: string): string {
  return toMoneyString(new Decimal(value).negated());
}

export function compareMoney(left: string, right: string): number {
  return new Decimal(left).comparedTo(right);
}
