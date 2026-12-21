import { salesOrderLineInputSchema } from '@erp/contracts';
import { parseCsv } from '../treasury/statement';

export function orderLines(rows: unknown[][], items: { id: string; sku: string }[]) {
  const [header, ...data] = rows;
  if (
    header?.length !== 4 ||
    header.map((v) => String(v).trim().toLowerCase()).join(',') !== 'sku,description,quantity,unit price'
  )
    throw Error('Use columns SKU, Description, Quantity, Unit price.');
  if (!data.length || data.length > 100) throw Error('Import 1 to 100 rows.');
  const ids = new Map(items.map((item) => [item.sku, item.id]));
  return data.map((row, index) => {
    const [sku, description, quantity, unitPrice] = row.map((v) => String(v ?? '').trim());
    const itemId = sku ? ids.get(sku) : null;
    const result = salesOrderLineInputSchema.safeParse({ itemId, description, quantity, unitPrice });
    if (!result.success || row.length !== 4)
      throw Error('Check SKU, description and amounts in row ' + (index + 2) + '.');
    return { ...result.data, itemId: result.data.itemId ?? '' };
  });
}

export async function readLines(file: File, items: { id: string; sku: string }[]) {
  if (file.size > 1_000_000) throw Error('Choose a file below 1 MB.');
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import('read-excel-file/universal');
    return orderLines(await readSheet(file, 1, { parseNumber: (value) => value }), items);
  }
  if (!/\.csv$/i.test(file.name)) throw Error('Use CSV or XLSX.');
  return orderLines(parseCsv(await file.text()), items);
}
