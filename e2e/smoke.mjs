import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { seedIds } from '../packages/db/dist/index.js';
import { startTestDatabase } from '../packages/testing/dist/test-database.js';

const socket = createServer();
socket.listen(0, '127.0.0.1');
await once(socket, 'listening');
const { port } = socket.address();
socket.close();
const base = 'http://127.0.0.1:' + port;
const db = await startTestDatabase();
let browser, api;
try {
  api = fork(new URL('../apps/api/dist/main.js', import.meta.url), [], {
    windowsHide: true,
    env: {
      ...process.env,
      PORT: String(port),
      ERP_LOCAL_DESKTOP: '1',
      NODE_ENV: 'development',
      AUTH_MODE: 'development',
      AUTH_ISSUER: base,
      AUTH_AUDIENCE: 'erp-api',
      DEV_AUTH_SECRET: randomBytes(32).toString('hex'),
      AUDIT_CHECKPOINT_SECRET: randomBytes(32).toString('hex'),
      DATABASE_URL: db.appUrl,
    },
  });
  await Promise.race([
    once(api, 'message', { signal: AbortSignal.timeout(30000) }),
    once(api, 'exit').then(() => {
      throw Error('API closed before ready');
    }),
  ]);
  async function post(path, body, token) {
    const response = await fetch(base + '/api/v1/' + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': randomUUID(),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify(body ?? {}),
    });
    const result = await response.json();
    assert(response.ok, JSON.stringify(result));
    return result;
  }
  const { accessToken } = await post('auth/dev-token', { email: 'dev-accountant@example.test' });
  const businessDate = '2026-12-12';
  for (let i = 0; i < 26; i++) {
    const { order } = await post(
      'sales/sales-orders',
      {
        customerId: seedIds.customerA1,
        businessDate,
        expectedDate: null,
        currency: 'INR',
        description: 'Browser fixture',
        lines: [{ itemId: null, description: 'Commissioning', quantity: '1', unitPrice: '40' }],
      },
      accessToken,
    );
    const prefix = 'sales/sales-orders/' + order.id;
    await post(prefix + '/approve', {}, accessToken);
    const { shipment } = await post(
      prefix + '/shipments',
      {
        businessDate,
        notes: 'Service',
        lines: [{ orderLineId: order.lines[0].id, quantity: '1', warehouseId: null }],
      },
      accessToken,
    );
    await post('sales/invoices', { businessDate, shipmentId: shipment.id, dueDate: null }, accessToken);
  }
  browser = await chromium.launch({ headless: true, channel: process.env.ERP_BROWSER ?? 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.setDefaultTimeout(12000);
  const failures = [];
  page.on('pageerror', (e) => failures.push(e.message));
  page.on('response', (r) => {
    if (r.status() >= 500) failures.push(r.url());
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.goto(base);
  await button('Admin').click();
  await button('Sales').click();
  await page.getByLabel('Invoice number or customer').fill('2026-1');
  const requested = page.waitForResponse(
    (r) => r.url().includes('/sales/invoices?') && r.url().includes('outstanding=yes'),
  );
  await page.getByLabel('Outstanding only').check();
  assert.equal((await requested).status(), 200);
  const first = page
    .getByText('2026-1', { exact: true })
    .locator('xpath=ancestor::tr')
    .filter({ hasText: 'Print / PDF' });
  await first.getByText('Print / PDF').click();
  await button('Print or save PDF').waitFor();
  await page.emulateMedia({ media: 'print' });
  assert(await page.locator('.invoice-copy').isVisible());
  assert.match(await page.locator('.invoice-copy').innerText(), /Commissioning/);
  assert.equal(await button('Sales').count(), 0);
  assert((await page.pdf({ format: 'A4' })).length > 5000);
  await page.emulateMedia({ media: 'screen' });
  await page.keyboard.press('Escape');
  await first.getByText('Record receipt').click();
  await page.getByPlaceholder('Select cash/bank account').click();
  await page.getByRole('option', { name: /1000/ }).first().click();
  await page.getByLabel('Receipt date', { exact: true }).fill('2026-12-14');
  await page.getByPlaceholder('100.00', { exact: true }).fill('40');
  const paid = page.waitForResponse(
    (r) => r.url().endsWith('/sales/customer-receipts') && r.request().method() === 'POST',
  );
  await button('Post receipt').click();
  assert.equal((await paid).status(), 201);
  await first.waitFor({ state: 'detached' });
  for (const [name, heading] of [
    ['Ledger', 'Trial balance'],
    ['Inventory', 'Stock balances'],
    ['Procurement', 'Purchase orders'],
    ['Banking & Treasury', 'Cash and bank ledger'],
  ]) {
    await button(name).click();
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
  }
  await button('Reports').click();
  await page.getByText('Financial overview', { exact: true }).waitFor();
  await page.getByLabel('From', { exact: true }).filter({ visible: true }).fill('2026-01-01');
  await page.getByLabel('To', { exact: true }).filter({ visible: true }).fill('2026-12-31');
  await button('Run').first().click();
  await page.getByLabel('As of', { exact: true }).filter({ visible: true }).fill('2026-12-31');
  await button('Run').last().click();
  await button('Exchange rates').click();
  await page.getByLabel('Target currency', { exact: true }).filter({ visible: true }).fill('USD');
  await page.getByRole('option', { name: 'USD', exact: true }).click();
  await page.getByLabel('Effective from').fill('2026-01-01');
  await page.getByLabel('USD per 1 INR').fill('0.0125');
  await page.getByLabel('Rate source').fill('Browser fixture');
  await button('Save rate').click();
  await page.getByRole('heading', { name: 'Profit and loss · USD' }).waitFor();
  await page.getByRole('heading', { name: 'Balance sheet · USD' }).waitFor();
  await page.getByText('USD 13.000000', { exact: true }).first().waitFor();
  const file = page.waitForEvent('download');
  await button('Export summary CSV').click();
  assert.match((await file).suggestedFilename(), /^profit-loss-/);
  const balanceExport = page.waitForEvent('download');
  await button('Export balance sheet CSV').click();
  assert.match((await balanceExport).suggestedFilename(), /^balance-sheet-USD-/);
  await button('Taxes').click();
  await button('Export tax register CSV').waitFor();
  await button('Sign out').click();
  await button('Auditor').click();
  await button('Reports').click();
  await button('Exchange rates').click();
  await page.getByRole('cell', { name: 'Browser fixture', exact: true }).waitFor();
  assert.equal(await button('Save rate').count(), 0);
  await button('Sales').click();
  await page.getByLabel('Outstanding only').waitFor();
  assert.equal(await button('Post invoice').count(), 0);
  assert.deepEqual(failures, []);
  console.log('Browser smoke passed');
} finally {
  await browser?.close();
  if (api?.connected) api.disconnect();
  if (api?.exitCode === null)
    await once(api, 'exit', { signal: AbortSignal.timeout(5000) }).catch(() => api.kill());
  await db.stop();
}
