import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    CREATE EXTENSION IF NOT EXISTS btree_gist;

    ALTER TABLE finance.fiscal_periods
      ADD CONSTRAINT fiscal_periods_no_overlap
      EXCLUDE USING gist (
        tenant_id WITH =,
        daterange(start_date, end_date, '[]') WITH &&
      );

    CREATE TABLE audit.checkpoints (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      checkpoint_no bigint NOT NULL CHECK (checkpoint_no > 0),
      captured_at timestamptz NOT NULL,
      event_count bigint NOT NULL CHECK (event_count >= 0),
      stream_count integer NOT NULL CHECK (stream_count >= 0),
      canonical_text text NOT NULL CHECK (length(canonical_text) BETWEEN 2 AND 1000000),
      streams jsonb NOT NULL CHECK (jsonb_typeof(streams) = 'array'),
      checkpoint_hash text NOT NULL CHECK (checkpoint_hash ~ '^[0-9a-f]{64}$'),
      previous_checkpoint_hash text NOT NULL CHECK (previous_checkpoint_hash = '' OR previous_checkpoint_hash ~ '^[0-9a-f]{64}$'),
      signature text NOT NULL CHECK (signature ~ '^[0-9a-f]{64}$'),
      algorithm text NOT NULL DEFAULT 'hmac-sha256' CHECK (algorithm = 'hmac-sha256'),
      signed_by uuid NOT NULL,
      reason text,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, checkpoint_no)
    );

    CREATE INDEX audit_checkpoints_tenant_idx
      ON audit.checkpoints (tenant_id, checkpoint_no DESC);

    ALTER TABLE audit.checkpoints ENABLE ROW LEVEL SECURITY;

    CREATE POLICY tenant_isolation ON audit.checkpoints
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));

    CREATE FUNCTION audit.checkpoints_are_append_only()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'AUDIT_CHECKPOINT_APPEND_ONLY';
    END;
    $$;

    CREATE TRIGGER audit_checkpoints_append_only
      BEFORE UPDATE OR DELETE ON audit.checkpoints
      FOR EACH ROW EXECUTE FUNCTION audit.checkpoints_are_append_only();

    CREATE FUNCTION finance.period_json(p_tenant_id uuid, p_period_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, finance
    AS $$
      SELECT jsonb_build_object(
        'id', p.id,
        'fiscalYear', p.fiscal_year,
        'startDate', p.start_date::text,
        'endDate', p.end_date::text,
        'status', p.status,
        'createdAt', to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      )
      FROM finance.fiscal_periods p
      WHERE p.tenant_id = p_tenant_id AND p.id = p_period_id;
    $$;

    CREATE FUNCTION audit.build_checkpoint_document(p_tenant_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, audit, platform
    AS $$
      SELECT jsonb_build_object(
        'schemaVersion', 1,
        'tenantId', p_tenant_id,
        'checkpointNo', COALESCE(
          (SELECT max(checkpoint_no) FROM audit.checkpoints WHERE tenant_id = p_tenant_id),
          0
        ) + 1,
        'capturedAt', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'previousCheckpointHash', COALESCE(
          (SELECT checkpoint_hash FROM audit.checkpoints
           WHERE tenant_id = p_tenant_id ORDER BY checkpoint_no DESC LIMIT 1),
          ''
        ),
        'eventCount', COALESCE(
          (SELECT sum(record_count) FROM audit.audit_streams WHERE tenant_id = p_tenant_id),
          0
        ),
        'streamCount', (SELECT count(*) FROM audit.audit_streams WHERE tenant_id = p_tenant_id),
        'streams', COALESCE(
          (SELECT jsonb_agg(
              jsonb_build_object(
                'streamDate', stream_date::text,
                'recordCount', record_count,
                'lastHash', last_hash
              ) ORDER BY stream_date
            )
           FROM audit.audit_streams
           WHERE tenant_id = p_tenant_id),
          '[]'::jsonb
        )
      );
    $$;

    CREATE FUNCTION audit.prepare_checkpoint(p_tenant_id uuid)
    RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, audit
    AS $$
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id::text THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TENANT_CONTEXT_REQUIRED';
      END IF;

      IF NOT EXISTS (SELECT 1 FROM platform.tenants WHERE id = p_tenant_id) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TENANT_NOT_FOUND';
      END IF;

      PERFORM 1 FROM platform.tenants WHERE id = p_tenant_id FOR UPDATE;
      PERFORM 1 FROM audit.audit_streams WHERE tenant_id = p_tenant_id FOR UPDATE;

      RETURN audit.build_checkpoint_document(p_tenant_id)::text;
    END;
    $$;

    CREATE FUNCTION audit.checkpoint_json(p_checkpoint_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, audit
    AS $$
      SELECT jsonb_build_object(
        'id', c.id,
        'checkpointNo', c.checkpoint_no,
        'capturedAt', to_char(c.captured_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'eventCount', c.event_count,
        'streamCount', c.stream_count,
        'checkpointHash', c.checkpoint_hash,
        'previousCheckpointHash', c.previous_checkpoint_hash,
        'signature', c.signature,
        'algorithm', c.algorithm,
        'signedBy', c.signed_by,
        'reason', c.reason,
        'createdAt', to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'streams', c.streams,
        'canonicalText', c.canonical_text
      )
      FROM audit.checkpoints c
      WHERE c.id = p_checkpoint_id;
    $$;

    CREATE FUNCTION audit.create_checkpoint(
      p_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_canonical_text text,
      p_checkpoint_hash text,
      p_signature text,
      p_reason text,
      p_correlation_id uuid,
      p_request_id uuid,
      p_audit_event_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, audit, public
    AS $$
    DECLARE
      v_document jsonb;
      v_current jsonb;
      v_previous_no bigint;
      v_previous_hash text;
      v_checkpoint_no bigint;
      v_captured_at timestamptz;
      v_event_count bigint;
      v_stream_count integer;
      v_stream_event_count bigint;
      v_expected_hash text;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id::text THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TENANT_CONTEXT_REQUIRED';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM platform.tenant_memberships
        WHERE tenant_id = p_tenant_id AND user_id = p_actor_id AND role = 'tenant_admin'
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CHECKPOINT_ADMIN_REQUIRED';
      END IF;

      IF p_checkpoint_hash !~ '^[0-9a-f]{64}$' OR p_signature !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_CHECKPOINT_SIGNATURE';
      END IF;

      PERFORM 1 FROM platform.tenants WHERE id = p_tenant_id FOR UPDATE;
      PERFORM 1 FROM audit.audit_streams WHERE tenant_id = p_tenant_id FOR UPDATE;

      BEGIN
        v_document := p_canonical_text::jsonb;
      EXCEPTION WHEN others THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_CHECKPOINT_DOCUMENT';
      END;

      IF jsonb_typeof(v_document) <> 'object'
        OR (v_document ->> 'schemaVersion') IS DISTINCT FROM '1'
        OR (v_document ->> 'tenantId') IS DISTINCT FROM p_tenant_id::text
        OR jsonb_typeof(v_document -> 'streams') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_CHECKPOINT_DOCUMENT';
      END IF;

      SELECT COALESCE(max(checkpoint_no), 0) INTO v_previous_no
      FROM audit.checkpoints WHERE tenant_id = p_tenant_id;

      SELECT checkpoint_hash INTO v_previous_hash
      FROM audit.checkpoints
      WHERE tenant_id = p_tenant_id
      ORDER BY checkpoint_no DESC
      LIMIT 1;

      v_previous_hash := COALESCE(v_previous_hash, '');
      v_checkpoint_no := v_previous_no + 1;

      BEGIN
        v_captured_at := (v_document ->> 'capturedAt')::timestamptz;
        v_event_count := (v_document ->> 'eventCount')::bigint;
        v_stream_count := (v_document ->> 'streamCount')::integer;
        SELECT COALESCE(sum((stream ->> 'recordCount')::bigint), 0)
        INTO v_stream_event_count
        FROM jsonb_array_elements(v_document -> 'streams') AS stream;
      EXCEPTION WHEN others THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_CHECKPOINT_DOCUMENT';
      END;

      IF (v_document ->> 'checkpointNo') IS DISTINCT FROM v_checkpoint_no::text
        OR (v_document ->> 'previousCheckpointHash') IS DISTINCT FROM v_previous_hash THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CHECKPOINT_SEQUENCE_CONFLICT';
      END IF;

      IF v_event_count < 0 OR v_stream_count <> jsonb_array_length(v_document -> 'streams')
        OR v_stream_event_count <> v_event_count THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_CHECKPOINT_DOCUMENT';
      END IF;

      v_current := audit.build_checkpoint_document(p_tenant_id);

      IF (v_document -> 'streams') IS DISTINCT FROM (v_current -> 'streams')
        OR v_event_count <> (v_current ->> 'eventCount')::bigint THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CHECKPOINT_SNAPSHOT_STALE';
      END IF;

      v_expected_hash := encode(public.digest(p_canonical_text || v_previous_hash, 'sha256'), 'hex');

      IF v_expected_hash IS DISTINCT FROM p_checkpoint_hash THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CHECKPOINT_HASH_MISMATCH';
      END IF;

      INSERT INTO audit.checkpoints (
        id, tenant_id, checkpoint_no, captured_at, event_count, stream_count,
        canonical_text, streams, checkpoint_hash, previous_checkpoint_hash,
        signature, algorithm, signed_by, reason
      ) VALUES (
        p_id, p_tenant_id, v_checkpoint_no, v_captured_at, v_event_count, v_stream_count,
        p_canonical_text, v_document -> 'streams', p_checkpoint_hash, v_previous_hash,
        p_signature, 'hmac-sha256', p_actor_id, p_reason
      );

      PERFORM audit.append_event(
        p_audit_event_id,
        p_tenant_id,
        p_actor_id,
        'audit.checkpoint.created',
        'audit_checkpoint',
        p_id,
        NULL,
        jsonb_build_object(
          'checkpointNo', v_checkpoint_no,
          'checkpointHash', p_checkpoint_hash,
          'signature', p_signature,
          'eventCount', v_event_count,
          'capturedAt', v_document ->> 'capturedAt'
        ),
        p_reason,
        p_correlation_id,
        p_request_id
      );

      RETURN audit.checkpoint_json(p_id);
    END;
    $$;

    CREATE FUNCTION audit.verify_checkpoints(p_tenant_id uuid)
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, audit, public
    AS $$
    DECLARE
      v_checkpoint record;
      v_document jsonb;
      v_stream jsonb;
      v_previous_hash text := '';
      v_expected_hash text;
      v_expected_no bigint := 1;
      v_event_count bigint;
      v_stream_count integer;
      v_stream_event_count bigint;
      v_checked integer := 0;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id::text THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TENANT_CONTEXT_REQUIRED';
      END IF;

      FOR v_checkpoint IN
        SELECT * FROM audit.checkpoints
        WHERE tenant_id = p_tenant_id
        ORDER BY checkpoint_no
      LOOP
        BEGIN
          v_document := v_checkpoint.canonical_text::jsonb;
          v_event_count := (v_document ->> 'eventCount')::bigint;
          v_stream_count := (v_document ->> 'streamCount')::integer;
          SELECT COALESCE(sum((stream ->> 'recordCount')::bigint), 0)
          INTO v_stream_event_count
          FROM jsonb_array_elements(v_document -> 'streams') AS stream;
        EXCEPTION WHEN others THEN
          RETURN jsonb_build_object(
            'valid', false, 'checked', v_checked,
            'checkpointId', v_checkpoint.id, 'reason', 'CHECKPOINT_DOCUMENT_INVALID'
          );
        END;

        IF v_checkpoint.checkpoint_no <> v_expected_no THEN
          RETURN jsonb_build_object(
            'valid', false, 'checked', v_checked,
            'checkpointId', v_checkpoint.id, 'reason', 'CHECKPOINT_SEQUENCE_GAP'
          );
        END IF;

        IF v_checkpoint.previous_checkpoint_hash IS DISTINCT FROM v_previous_hash THEN
          RETURN jsonb_build_object(
            'valid', false, 'checked', v_checked,
            'checkpointId', v_checkpoint.id, 'reason', 'CHECKPOINT_PREVIOUS_HASH_MISMATCH'
          );
        END IF;

        v_expected_hash := encode(public.digest(v_checkpoint.canonical_text || v_previous_hash, 'sha256'), 'hex');

        IF v_checkpoint.checkpoint_hash IS DISTINCT FROM v_expected_hash THEN
          RETURN jsonb_build_object(
            'valid', false, 'checked', v_checked,
            'checkpointId', v_checkpoint.id, 'reason', 'CHECKPOINT_HASH_MISMATCH'
          );
        END IF;

        IF (v_document ->> 'schemaVersion') IS DISTINCT FROM '1'
          OR (v_document ->> 'tenantId') IS DISTINCT FROM p_tenant_id::text
          OR (v_document ->> 'checkpointNo') IS DISTINCT FROM v_checkpoint.checkpoint_no::text
          OR (v_document ->> 'previousCheckpointHash') IS DISTINCT FROM v_checkpoint.previous_checkpoint_hash
          OR v_event_count <> v_checkpoint.event_count
          OR v_stream_count <> v_checkpoint.stream_count
          OR v_stream_event_count <> v_event_count
          OR (v_document -> 'streams') IS DISTINCT FROM v_checkpoint.streams THEN
          RETURN jsonb_build_object(
            'valid', false, 'checked', v_checked,
            'checkpointId', v_checkpoint.id, 'reason', 'CHECKPOINT_CONTENT_MISMATCH'
          );
        END IF;

        FOR v_stream IN SELECT value FROM jsonb_array_elements(v_checkpoint.streams) LOOP
          IF (v_stream ->> 'recordCount')::bigint > 0 THEN
            IF NOT EXISTS (
              SELECT 1 FROM audit.audit_streams
              WHERE tenant_id = p_tenant_id
                AND stream_date = (v_stream ->> 'streamDate')::date
                AND record_count >= (v_stream ->> 'recordCount')::bigint
            ) THEN
              RETURN jsonb_build_object(
                'valid', false, 'checked', v_checked,
                'checkpointId', v_checkpoint.id, 'reason', 'CHECKPOINT_STREAM_MISSING'
              );
            END IF;

            IF NOT EXISTS (
              SELECT 1 FROM audit.audit_events
              WHERE tenant_id = p_tenant_id
                AND stream_date = (v_stream ->> 'streamDate')::date
                AND record_number = (v_stream ->> 'recordCount')::bigint
                AND entry_hash = v_stream ->> 'lastHash'
            ) THEN
              RETURN jsonb_build_object(
                'valid', false, 'checked', v_checked,
                'checkpointId', v_checkpoint.id, 'reason', 'CHECKPOINT_STREAM_PREFIX_MISMATCH'
              );
            END IF;
          END IF;
        END LOOP;

        v_previous_hash := v_checkpoint.checkpoint_hash;
        v_expected_no := v_expected_no + 1;
        v_checked := v_checked + 1;
      END LOOP;

      RETURN jsonb_build_object('valid', true, 'checked', v_checked);
    END;
    $$;

    CREATE FUNCTION finance.create_period(
      p_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_fiscal_year integer,
      p_start_date date,
      p_end_date date,
      p_correlation_id uuid,
      p_request_id uuid,
      p_audit_event_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, finance, audit
    AS $$
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id::text THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TENANT_CONTEXT_REQUIRED';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM platform.tenant_memberships
        WHERE tenant_id = p_tenant_id AND user_id = p_actor_id AND role = 'tenant_admin'
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PERIOD_ADMIN_REQUIRED';
      END IF;

      IF p_end_date < p_start_date THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_PERIOD_RANGE';
      END IF;

      BEGIN
        INSERT INTO finance.fiscal_periods (
          id, tenant_id, fiscal_year, start_date, end_date, status
        ) VALUES (
          p_id, p_tenant_id, p_fiscal_year, p_start_date, p_end_date, 'open'
        );
      EXCEPTION
        WHEN exclusion_violation THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PERIOD_OVERLAP';
        WHEN unique_violation THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PERIOD_ALREADY_EXISTS';
      END;

      INSERT INTO finance.numbering_series (tenant_id, series, fiscal_year, next_number)
      VALUES (p_tenant_id, 'journal', p_fiscal_year, 1)
      ON CONFLICT (tenant_id, series, fiscal_year) DO NOTHING;

      PERFORM audit.append_event(
        p_audit_event_id,
        p_tenant_id,
        p_actor_id,
        'finance.period.created',
        'fiscal_period',
        p_id,
        NULL,
        finance.period_json(p_tenant_id, p_id),
        'Fiscal period created',
        p_correlation_id,
        p_request_id
      );

      RETURN finance.period_json(p_tenant_id, p_id);
    END;
    $$;

    CREATE FUNCTION finance.set_period_status(
      p_period_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_target_status text,
      p_reason text,
      p_correlation_id uuid,
      p_request_id uuid,
      p_audit_event_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, finance, audit
    AS $$
    DECLARE
      v_period finance.fiscal_periods%ROWTYPE;
      v_before jsonb;
      v_after jsonb;
      v_action text;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id::text THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TENANT_CONTEXT_REQUIRED';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM platform.tenant_memberships
        WHERE tenant_id = p_tenant_id AND user_id = p_actor_id AND role = 'tenant_admin'
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PERIOD_ADMIN_REQUIRED';
      END IF;

      IF p_target_status NOT IN ('open', 'hard_closed') THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_PERIOD_TRANSITION';
      END IF;

      SELECT * INTO v_period
      FROM finance.fiscal_periods
      WHERE tenant_id = p_tenant_id AND id = p_period_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PERIOD_NOT_FOUND';
      END IF;

      v_before := finance.period_json(p_tenant_id, p_period_id);

      IF p_target_status = 'hard_closed' THEN
        IF v_period.status = 'hard_closed' THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PERIOD_STATUS_UNCHANGED';
        END IF;

        IF EXISTS (
          SELECT 1 FROM finance.fiscal_periods
          WHERE tenant_id = p_tenant_id
            AND start_date < v_period.start_date
            AND status <> 'hard_closed'
        ) THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'EARLIER_PERIOD_OPEN';
        END IF;

        v_action := 'finance.period.closed';
      ELSE
        IF v_period.status = 'open' THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PERIOD_STATUS_UNCHANGED';
        END IF;

        IF EXISTS (
          SELECT 1 FROM finance.fiscal_periods
          WHERE tenant_id = p_tenant_id
            AND start_date > v_period.start_date
            AND status <> 'open'
        ) THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'LATER_PERIOD_CLOSED';
        END IF;

        v_action := 'finance.period.reopened';
      END IF;

      UPDATE finance.fiscal_periods
      SET status = p_target_status
      WHERE tenant_id = p_tenant_id AND id = p_period_id;

      v_after := finance.period_json(p_tenant_id, p_period_id);

      PERFORM audit.append_event(
        p_audit_event_id,
        p_tenant_id,
        p_actor_id,
        v_action,
        'fiscal_period',
        p_period_id,
        v_before,
        v_after,
        p_reason,
        p_correlation_id,
        p_request_id
      );

      RETURN v_after;
    END;
    $$;

    REVOKE ALL ON FUNCTION audit.checkpoints_are_append_only() FROM PUBLIC;
    REVOKE ALL ON FUNCTION finance.period_json(uuid, uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION audit.build_checkpoint_document(uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION audit.prepare_checkpoint(uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION audit.checkpoint_json(uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION audit.create_checkpoint(uuid, uuid, uuid, text, text, text, text, uuid, uuid, uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION audit.verify_checkpoints(uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION finance.create_period(uuid, uuid, uuid, integer, date, date, uuid, uuid, uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION finance.set_period_status(uuid, uuid, uuid, text, text, uuid, uuid, uuid) FROM PUBLIC;

    GRANT SELECT ON audit.checkpoints TO erp_app;
    GRANT EXECUTE ON FUNCTION audit.prepare_checkpoint(uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION audit.create_checkpoint(uuid, uuid, uuid, text, text, text, text, uuid, uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION audit.verify_checkpoints(uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION finance.create_period(uuid, uuid, uuid, integer, date, date, uuid, uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION finance.set_period_status(uuid, uuid, uuid, text, text, uuid, uuid, uuid) TO erp_app;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    DROP FUNCTION IF EXISTS finance.set_period_status(uuid, uuid, uuid, text, text, uuid, uuid, uuid);
    DROP FUNCTION IF EXISTS finance.create_period(uuid, uuid, uuid, integer, date, date, uuid, uuid, uuid);
    DROP FUNCTION IF EXISTS audit.verify_checkpoints(uuid);
    DROP FUNCTION IF EXISTS audit.create_checkpoint(uuid, uuid, uuid, text, text, text, text, uuid, uuid, uuid);
    DROP FUNCTION IF EXISTS audit.checkpoint_json(uuid);
    DROP FUNCTION IF EXISTS audit.prepare_checkpoint(uuid);
    DROP FUNCTION IF EXISTS audit.build_checkpoint_document(uuid);
    DROP FUNCTION IF EXISTS finance.period_json(uuid, uuid);

    DROP TABLE IF EXISTS audit.checkpoints;
    DROP FUNCTION IF EXISTS audit.checkpoints_are_append_only();

    ALTER TABLE finance.fiscal_periods
      DROP CONSTRAINT IF EXISTS fiscal_periods_no_overlap;
  `);
}
