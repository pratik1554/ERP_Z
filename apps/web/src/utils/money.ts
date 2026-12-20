/**
 * Money and quantity display.
 *
 * Amounts stay exact decimal strings end to end; these helpers only format for
 * reading. String arithmetic avoids the precision loss of Number for values up
 * to numeric(20,6).
 */
export function formatMoney(value: string | null | undefined, fractionDigits = 2): string {
  if (value === null || value === undefined || value === '') return '—';
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return value;
  const negative = match[1] === '-';
  const whole = match[2]!;
  const fraction = match[3] ?? '';
  const places = BigInt(fractionDigits);
  const scale = 10n ** places;
  const padded = (fraction + '0'.repeat(fractionDigits + 1)).slice(0, fractionDigits + 1);
  let units = BigInt(whole + padded.slice(0, fractionDigits));
  if (Number(padded[fractionDigits] ?? '0') >= 5) units += 1n;
  const integer = (units / scale).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const decimals = fractionDigits === 0
    ? ''
    : '.' + (units % scale).toString().padStart(fractionDigits, '0');
  return (negative && units !== 0n ? '-' : '') + integer + decimals;
}

/** Trims trailing zeros from a quantity while grouping the integer part. */
export function formatQty(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const negative = value.startsWith('-');
  const [whole = '0', fraction = ''] = value.replace(/^-/, '').split('.');
  const trimmed = fraction.replace(/0+$/, '');
  const zero = !/[1-9]/.test(whole + fraction);
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (negative && !zero ? '-' : '') + grouped + (trimmed ? '.' + trimmed : '');
}