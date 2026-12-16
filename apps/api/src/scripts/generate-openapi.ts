import 'reflect-metadata';
import { writeFile } from 'node:fs/promises';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from '../app.module.js';
import { createOpenApiDocument } from '../openapi.js';

process.env.DATABASE_URL ??= 'postgresql://erp_app:erp_app@127.0.0.1:5432/erp';
process.env.AUDIT_CHECKPOINT_SECRET ??= 'openapi-generation-only-secret-0123456789abcdef';

const app = await NestFactory.create<NestFastifyApplication>(
  AppModule,
  new FastifyAdapter({ logger: false }),
);
await app.init();
const document = createOpenApiDocument(app);
await writeFile(new URL('../../openapi.json', import.meta.url), `${JSON.stringify(document, null, 2)}\n`);
await app.close();
console.log('OpenAPI 3.1 document generated at apps/api/openapi.json');
