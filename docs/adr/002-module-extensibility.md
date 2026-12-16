# ADR-002: Module Extensibility

## Context

New ERP modules must be addable without rewriting the financial core or creating uncontrolled coupling.

## Decision

Use compile-time workspace modules with public contracts. Each module declares its aggregates, API contracts, permissions, audit events, versioned events, jobs, read models, migrations, UI routes, and invariant tests. Cross-domain imports are rejected by dependency-cruiser.

Modules do not read or write each other's tables. Finance effects use the Finance contract; stock effects use the Inventory contract. New capabilities are feature-flagged per tenant.

## Consequences

- Runtime plugins and tenant scripting are not part of v1.
- Module extraction is possible later because boundaries are explicit.
- Every new module must pass the shared RLS, idempotency, audit, migration, and authorization test kit.

## Reversal

A module can be folded into another package or extracted behind its public contract. Breaking contract changes require versioned handlers and expand/contract migrations.
