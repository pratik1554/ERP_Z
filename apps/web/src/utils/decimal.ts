export function formatDecimal(value: string): string {
  if (!value.includes('.')) return value;
  const trimmed = value.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '' || trimmed === '-0' ? '0' : trimmed;
}

export function isPositiveDecimal(value: string) {
  return /[1-9]/.test(value);
}
