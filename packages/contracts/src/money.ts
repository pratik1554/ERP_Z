import { z } from 'zod';

const unsignedMoneyPattern = /^(?:0|[1-9]\d{0,13})(?:\.\d{1,6})?$/;
const signedMoneyPattern = /^-?(?:0|[1-9]\d{0,13})(?:\.\d{1,6})?$/;

export const unsignedMoneySchema = z
  .string()
  .regex(unsignedMoneyPattern, 'Expected an unsigned decimal string with at most 6 fractional digits');

export const signedMoneySchema = z
  .string()
  .regex(signedMoneyPattern, 'Expected a signed decimal string with at most 6 fractional digits');

export const positiveMoneySchema = unsignedMoneySchema.refine(
  (value) => /[1-9]/.test(value),
  'Amount must be greater than zero',
);

export function isZeroMoney(value: string): boolean {
  return !/[1-9]/.test(value);
}
