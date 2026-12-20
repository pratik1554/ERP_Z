import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { createOpenApiDocument } from './openapi.js';
import { registerSecurity } from './security.js';

if (existsSync('.env')) {
  loadEnvFile('.env');
}

const checkpointSecret = process.env.AUDIT_CHECKPOINT_SECRET;
if (!checkpointSecret || checkpointSecret.length < 32) {
  throw new Error('AUDIT_CHECKPOINT_SECRET must contain at least 32 characters');
}

const app = await NestFactory.create<NestFastifyApplication>(
  AppModule,
  new FastifyAdapter({ logger: false }),
);
const openApiDocument = createOpenApiDocument(app);
app.setGlobalPrefix('api/v1');
const port = Number(process.env.PORT ?? 3000);
if (process.env.ERP_LOCAL_DESKTOP === '1') {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  app.getHttpAdapter().getInstance().addHook('onRequest', async (request, reply) => {
    const { host, origin } = request.headers;
    if (!host || !hosts.has(host) || (origin && origin !== `http://${host}`)) {
      return reply.code(403).send({ message: 'Local requests only' });
    }
  });
  app.useStaticAssets({
    root: fileURLToPath(new URL('../../web/dist/', import.meta.url)),
    wildcard: false,
    decorateReply: false,
  });
} else {
  app.enableCors({
    origin: ['http://localhost:5173', 'http://127.0.0.1:5173'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Tenant-ID', 'X-Correlation-ID'],
  });
}
app.useLogger(app.get(Logger));
registerSecurity(app.getHttpAdapter().getInstance());
SwaggerModule.setup('docs', app, openApiDocument);

await app.listen(port, '127.0.0.1');
console.log(`ERP API listening on http://127.0.0.1:${port}/api/v1`);
if (process.send && process.env.ERP_LOCAL_DESKTOP === '1') {
  process.once('disconnect', () => { void app.close(); });
  process.send('ready');
}
