# ADR-003: Hard Audit Control

## Context

The ERP requires attributable, complete, tamper-evident evidence for financial and security-sensitive actions. Application logs alone are insufficient.

## Decision

Audit writes are atomic with the business transaction. Audit storage is append-only to application roles. Events are hash-chained in per-tenant, per-day streams and verified independently. A checkpoint layer captures the latest hash of every stream into a canonical document, hashes it together with the previous checkpoint hash, signs it with HMAC-SHA256, and stores it append-only. Checkpoint and event-chain verification is exposed as an integrity endpoint. External KMS-signed WORM anchoring and signed evidence export are still required for the production control to be complete.

## Implemented checkpoint layer

- The database builds the canonical checkpoint document and locks the tenant and audit streams while preparing it.
- The API computes `SHA-256(canonicalText + previousCheckpointHash)` and `HMAC-SHA256(secret, canonicalText + previousCheckpointHash)`.
- The database re-validates the document, sequence, previous hash, stream snapshot, and hash before inserting.
- Checkpoint rows reject UPDATE and DELETE through permissions and a trigger.
- Integrity verification recomputes the event chain in SQL, the checkpoint hash chain in SQL, and the HMAC signatures in the API.

The HMAC key is currently application-held. An attacker with both database control and the application secret could forge a consistent chain, so KMS/WORM anchoring remains the missing external trust anchor.

## Consequences

- A failed audit append aborts the business transaction.
- Local hash recomputation by a database administrator is detectable only after the external trust anchor is implemented.
- Audit payloads are redacted and large sensitive payloads use encrypted references with hashes.
- Verification failures are security incidents.

## Reversal

The trust anchor can move between KMS/WORM providers because checkpoints contain portable records, hashes, signatures, and schema versions. The evidentiary audit log is not replaced by Pino or OpenTelemetry.
