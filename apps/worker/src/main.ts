import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { createWorkerPool, withTransaction } from '@erp/db';
import { pino } from 'pino';

if (existsSync('.env')) {
  loadEnvFile('.env');
}

const logger = pino({ level: process.env.LOG_LEVEL ?? 'info' });
const pool = createWorkerPool();
let running = true;
const delay = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function processBatch(): Promise<number> {
  return withTransaction(pool, async (client) => {
    const result = await client.query('SELECT * FROM events.claim_outbox_batch($1)', [10]);
    for (const event of result.rows) {
      logger.info({
        eventId: event.id,
        tenantId: event.tenant_id,
        eventType: event.event_type,
        aggregateId: event.aggregate_id,
        correlationId: event.correlation_id,
      }, 'Outbox event processed');
      await client.query('SELECT events.mark_outbox_published($1)', [event.id]);
    }
    return result.rows.length;
  });
}

process.once('SIGINT', () => { running = false; });
process.once('SIGTERM', () => { running = false; });
const supervised = process.send && process.env.ERP_LOCAL_DESKTOP === '1';
if (supervised) process.once('disconnect', () => { running = false; });

let healthy = false;
while (running) {
  try {
    const processed = await processBatch();
    if (!healthy && supervised && process.connected) process.send?.('ready');
    healthy = true;
    if (processed === 0) {
      await delay(1000);
    }
  } catch (error) {
    if (healthy && supervised && process.connected) process.send?.('unhealthy');
    healthy = false;
    logger.error({ error }, 'Outbox batch failed');
    await delay(2000);
  }
}

await pool.end();
logger.info('Worker stopped');
