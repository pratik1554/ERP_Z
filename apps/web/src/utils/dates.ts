/** Local calendar date as YYYY-MM-DD (no UTC shift). */
export function today(): string {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function monthStart(date: string = today()): string {
  return date.slice(0, 7) + '-01';
}

export function yearStart(date: string = today()): string {
  return date.slice(0, 4) + '-01-01';
}

export function yearEnd(date: string = today()): string {
  return date.slice(0, 4) + '-12-31';
}