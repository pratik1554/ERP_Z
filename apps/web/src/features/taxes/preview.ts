// Database quantities and amounts use millionths. Rates use ten-thousandths of a percent.
const scale = 1_000_000n;
function fixed(value: string, digits: number) {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(digits, '0'));
}
const rounded = (value: bigint) => (value + scale / 2n) / scale;
const decimal = (value: bigint) =>
  (value / scale).toString() + '.' + (value % scale).toString().padStart(6, '0');
export const display = (value: string) =>
  value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;

export function preview(lines: { quantity: string; price: string; rate?: string | undefined }[], percent: string) {

  let base = 0n,
    tax = 0n;
  for (const line of lines) {
    const rate = fixed(line.rate ?? percent,4);
    const amount = rounded(fixed(line.quantity, 6) * fixed(line.price, 6));
    base += amount;
    tax += rounded(amount * rate);
  }
  return { subtotal: decimal(base), tax: decimal(tax), total: decimal(base + tax) };
}
