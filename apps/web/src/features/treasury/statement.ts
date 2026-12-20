import { statementRow, type BankCommand } from '@erp/contracts';
export type Rows = Extract<BankCommand, { kind: 'import' }>['rows'];

export function firstStatementDate(today: string, previousEnd?: string) {
  return previousEnd
    ? new Date(Date.parse(previousEnd) + 86400000).toISOString().slice(0, 10)
    : today.slice(0, 7) + '-01';
}

export function parseCsv(text: string) {
  const lines: string[][] = [];
  let row: string[] = [],
    field = '',
    quoted = false,
    ended = false;
  const csv = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i <= csv.length; i++) {
    const ch = csv[i] ?? '\n';
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (csv[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        ended = true;
      }
    } else if (ch === ',' || ch === '\n') {
      row.push(field);
      field = '';
      ended = false;
      if (ch === '\n') {
        if (row.some((s) => s.trim())) lines.push(row);
        row = [];
      }
    } else if (ch === '"' && !field && !ended) quoted = true;
    else if (ended || ch === '"') throw Error('Unexpected quote in CSV.');
    else field += ch;
  }
  if (quoted) throw Error('Unclosed quoted value in CSV.');
  return lines;
}

export function normalizeRows(sheet: unknown[][]): Rows {
  const [header, ...lines] = sheet;
  if (
    header?.map((v) => String(v).trim().toLowerCase()).join(',') !== 'date,reference,amount' ||
    header.length !== 3
  )
    throw Error('Use three columns in order: Date, Reference, Amount.');
  if (lines.length > 1000) throw Error('A statement can contain up to 1,000 rows.');
  return lines.map((cells, i) => {
    const [date, ref, amount] = cells;
    const result = statementRow.safeParse({
      date: date instanceof Date ? date.toISOString().slice(0, 10) : String(date ?? '').trim(),
      reference: String(ref ?? '').trim(),
      amount: String(amount ?? '').trim(),
    });
    if (cells.length !== 3 || !result.success)
      throw Error('Check row ' + (i + 2) + '. Use YYYY-MM-DD, a reference and a nonzero signed decimal.');
    return result.data;
  });
}

export async function readStatement(file: File) {
  if (file.size > 2_000_000) throw Error('Choose a file smaller than 2 MB.');
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import('read-excel-file/universal');
    return normalizeRows(await readSheet(file, 1, { parseNumber: (value) => value }));
  }
  if (!/\.csv$/i.test(file.name)) throw Error('Choose a CSV or XLSX file.');
  return normalizeRows(parseCsv(await file.text()));
}
