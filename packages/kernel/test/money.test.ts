import { describe, expect, it } from 'vitest';
import { addMoney, compareMoney, negateMoney, requestHash, toMoneyString } from '../src/index.js';

describe('money', () => {
  it('adds decimal strings without binary floating point errors', () => {
    expect(addMoney('0.1', '0.2')).toBe('0.3');
    expect(compareMoney(addMoney('99999999999999.999999', '0.000001'), '100000000000000')).toBe(0);
  });

  it('rejects excess precision', () => {
    expect(() => toMoneyString('1.0000001')).toThrow('6 fractional digits');
  });

  it('compares and negates exactly', () => {
    expect(compareMoney('10.01', '10.001')).toBeGreaterThan(0);
    expect(negateMoney('10.01')).toBe('-10.01');
  });
});

describe('request hashing', () => {
  it('is stable across object key order', () => {
    expect(requestHash({ b: 2, a: 1 })).toBe(requestHash({ a: 1, b: 2 }));
  });

  it('changes when the request changes', () => {
    expect(requestHash({ amount: '1.00' })).not.toBe(requestHash({ amount: '1.01' }));
  });
});
