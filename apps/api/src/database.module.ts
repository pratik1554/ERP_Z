import { Global, Inject, Injectable, Module, type OnModuleDestroy } from '@nestjs/common';
import { APP_POOL, createAppPool } from '@erp/db';
import type { Pool } from 'pg';

@Injectable()
class DatabaseLifecycle implements OnModuleDestroy {
  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

@Global()
@Module({
  providers: [
    { provide: APP_POOL, useFactory: createAppPool },
    DatabaseLifecycle,
  ],
  exports: [APP_POOL],
})
export class DatabaseModule {}
