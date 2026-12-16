# ADR-001: Technical Baseline

## Context

The ERP needs fast vertical-slice iteration without weakening financial correctness. Compatibility and SQL control matter more than taking the newest release of every package.

## Decision

Use Node.js 26, TypeScript 5.9.3, NestJS 11/Fastify 5, PostgreSQL 18.7, Drizzle for typed reads, reviewed SQL through `pg` for financial writes, Zod for contracts, OpenAPI 3.1, React/Mantine/TanStack, and PostgreSQL-backed jobs/events.

## Consequences

- NestJS 12 and TypeScript 7 are not adopted until the contract toolchain supports them.
- Financial writes do not depend on ORM behavior.
- Redis, Kafka, Python, Rust, Kubernetes, and microservices are excluded until a measured trigger exists.
- Production deployment uses containers and managed PostgreSQL rather than Kubernetes by default.

## Reversal

Upgrade individual layers only after a full contract, migration, integration, and performance verification run. A framework upgrade must not require domain rewrites.
