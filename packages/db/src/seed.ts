import { createMigrationPool } from './pool.js';
import { seedDatabase } from './seed-data.js';

const pool = createMigrationPool();
try {
  await seedDatabase(pool);
  console.log('Development seed applied');
} finally {
  await pool.end();
}
