import type { MigrationBuilder } from 'node-pg-migrate';

// Phase A hardening.
//
// Lifecycle endpoints (approve/cancel, master-data create, period transitions)
// previously had no idempotency: a timeout-retry returned a status-conflict
// error instead of replaying the first result. Rather than rewrite a dozen
// large posting functions, we add two small SECURITY DEFINER bookkeeping
// functions that the service layer calls inside the SAME tenant transaction:
//
//   idempotency_begin  -> inserts/locks the record, returns a stored response
//                         (null on first attempt) or raises IDEMPOTENCY_CONFLICT
//   idempotency_complete -> stores the response for replay
//
// Because both run in the caller's transaction, a failure of the wrapped
// function rolls the record back too, exactly like the in-function pattern used
// by the financial posting functions. The application role still never writes
// financial tables directly.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    CREATE FUNCTION platform.idempotency_begin(t uuid, actor uuid, k text, h text)
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform
    AS $$
    DECLARE
      previous platform.idempotency_records%ROWTYPE;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM t::text THEN
        RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED';
      END IF;
      IF k IS NULL OR length(trim(k)) NOT BETWEEN 1 AND 128 OR h IS NULL THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED';
      END IF;
      INSERT INTO platform.idempotency_records (tenant_id, actor_id, idempotency_key, request_hash)
      VALUES (t, actor, k, h)
      ON CONFLICT (tenant_id, actor_id, idempotency_key) DO NOTHING;
      SELECT * INTO STRICT previous
      FROM platform.idempotency_records
      WHERE tenant_id = t AND actor_id = actor AND idempotency_key = k
      FOR UPDATE;
      IF previous.request_hash IS DISTINCT FROM h THEN
        RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';
      END IF;
      RETURN previous.response;
    END;
    $$;

    CREATE FUNCTION platform.idempotency_complete(t uuid, actor uuid, k text, payload jsonb)
    RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform
    AS $$
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM t::text THEN
        RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED';
      END IF;
      UPDATE platform.idempotency_records
      SET response = payload
      WHERE tenant_id = t AND actor_id = actor AND idempotency_key = k;
    END;
    $$;

    REVOKE ALL ON FUNCTION platform.idempotency_begin(uuid, uuid, text, text) FROM PUBLIC;
    REVOKE ALL ON FUNCTION platform.idempotency_complete(uuid, uuid, text, jsonb) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION platform.idempotency_begin(uuid, uuid, text, text) TO erp_app;
    GRANT EXECUTE ON FUNCTION platform.idempotency_complete(uuid, uuid, text, jsonb) TO erp_app;

    -- soft_closed was declared in 001 but never reachable through
    -- finance.set_period_status (only open <-> hard_closed). Remove the dead
    -- state so the constraint matches the implemented lifecycle.
    ALTER TABLE finance.fiscal_periods DROP CONSTRAINT fiscal_periods_status_check;
    ALTER TABLE finance.fiscal_periods
      ADD CONSTRAINT fiscal_periods_status_check CHECK (status IN ('open', 'hard_closed'));
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    ALTER TABLE finance.fiscal_periods DROP CONSTRAINT fiscal_periods_status_check;
    ALTER TABLE finance.fiscal_periods
      ADD CONSTRAINT fiscal_periods_status_check
      CHECK (status IN ('open', 'soft_closed', 'hard_closed'));
    DROP FUNCTION platform.idempotency_complete(uuid, uuid, text, jsonb);
    DROP FUNCTION platform.idempotency_begin(uuid, uuid, text, text);
  `);
}