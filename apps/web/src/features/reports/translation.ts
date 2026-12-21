// Exact decimal translation for management comparisons. Never used to post a journal.
export function translate(amount: string, rate: string) {
  if (!/^(0|[1-9]\d{0,8})(\.\d{1,8})?$/.test(rate) || !/[1-9]/.test(rate)) return null;
  function fixed(value: string, places: number) {
    const [whole, fraction = ''] = value.split('.');
    return BigInt(whole + fraction.padEnd(places, '0'));
  }
  const product = fixed(amount.replace(/^-/, ''), 6) * fixed(rate, 8);
  const n = (product + 50000000n) / 100000000n;
  return (
    (amount.startsWith('-') && n ? '-' : '') +
    String(n / 1000000n) +
    '.' +
    String(n % 1000000n).padStart(6, '0')
  );
}
