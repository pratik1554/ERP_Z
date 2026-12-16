import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;

    CREATE SCHEMA platform;
    CREATE SCHEMA finance;
    CREATE SCHEMA audit;
    CREATE SCHEMA events;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_app') THEN
        CREATE ROLE erp_app LOGIN PASSWORD 'erp_app';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_worker') THEN
        CREATE ROLE erp_worker LOGIN PASSWORD 'erp_worker';
      END IF;
    END
    $$;

    CREATE TABLE platform.tenants (
      id uuid PRIMARY KEY,
      name text NOT NULL,
      base_currency character(3) NOT NULL,
      timezone text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE platform.users (
      id uuid PRIMARY KEY,
      auth_subject text NOT NULL UNIQUE,
      email text NOT NULL UNIQUE,
      display_name text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE platform.tenant_memberships (
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      user_id uuid NOT NULL REFERENCES platform.users(id),
      role text NOT NULL CHECK (role IN ('tenant_admin', 'accountant', 'auditor')),
      is_default boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id, user_id)
    );

    CREATE TABLE platform.idempotency_records (
      tenant_id uuid NOT NULL,
      actor_id uuid NOT NULL,
      idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
      request_hash text NOT NULL CHECK (length(request_hash) = 64),
      response jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id, actor_id, idempotency_key)
    );

    CREATE TABLE finance.accounts (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      code text NOT NULL,
      name text NOT NULL,
      type text NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      created_by uuid,
      version integer NOT NULL DEFAULT 1,
      UNIQUE (tenant_id, code),
      UNIQUE (tenant_id, id)
    );

    CREATE TABLE finance.fiscal_periods (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      fiscal_year integer NOT NULL,
      start_date date NOT NULL,
      end_date date NOT NULL,
      status text NOT NULL CHECK (status IN ('open', 'soft_closed', 'hard_closed')),
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (end_date >= start_date),
      UNIQUE (tenant_id, fiscal_year, start_date, end_date)
    );

    CREATE TABLE finance.numbering_series (
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      series text NOT NULL,
      fiscal_year integer NOT NULL,
      next_number bigint NOT NULL CHECK (next_number > 0),
      PRIMARY KEY (tenant_id, series, fiscal_year)
    );

    CREATE TABLE finance.journal_entries (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      entry_number bigint NOT NULL CHECK (entry_number > 0),
      fiscal_year integer NOT NULL,
      business_date date NOT NULL,
      description text NOT NULL,
      currency character(3) NOT NULL,
      reverses_entry_id uuid,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, entry_number, fiscal_year),
      UNIQUE (tenant_id, id),
      UNIQUE (reverses_entry_id),
      FOREIGN KEY (tenant_id, reverses_entry_id)
        REFERENCES finance.journal_entries(tenant_id, id)
    );

    CREATE TABLE finance.journal_lines (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      entry_id uuid NOT NULL,
      line_number integer NOT NULL CHECK (line_number > 0),
      account_id uuid NOT NULL,
      debit numeric(20,6) NOT NULL CHECK (debit >= 0),
      credit numeric(20,6) NOT NULL CHECK (credit >= 0),
      description text,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (entry_id, line_number),
      FOREIGN KEY (tenant_id, entry_id)
        REFERENCES finance.journal_entries(tenant_id, id),
      FOREIGN KEY (tenant_id, account_id)
        REFERENCES finance.accounts(tenant_id, id),
      CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
    );

    CREATE INDEX journal_entries_tenant_date_idx
      ON finance.journal_entries (tenant_id, business_date, id);
    CREATE INDEX journal_lines_tenant_account_idx
      ON finance.journal_lines (tenant_id, account_id, entry_id) INCLUDE (debit, credit);
    CREATE INDEX journal_lines_entry_idx
      ON finance.journal_lines (entry_id, line_number);

    CREATE TABLE audit.audit_streams (
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      stream_date date NOT NULL,
      record_count bigint NOT NULL DEFAULT 0,
      last_hash text NOT NULL DEFAULT '',
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id, stream_date)
    );

    CREATE TABLE audit.audit_events (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      actor_id uuid NOT NULL,
      action text NOT NULL,
      entity_type text NOT NULL,
      entity_id uuid NOT NULL,
      before_state jsonb,
      after_state jsonb,
      reason text,
      correlation_id uuid,
      request_id uuid,
      occurred_at timestamptz NOT NULL,
      stream_date date NOT NULL,
      record_number bigint NOT NULL CHECK (record_number > 0),
      previous_hash text NOT NULL,
      entry_hash text NOT NULL CHECK (length(entry_hash) = 64),
      UNIQUE (tenant_id, stream_date, record_number)
    );

    CREATE INDEX audit_events_tenant_time_idx
      ON audit.audit_events (tenant_id, occurred_at DESC, id);
    CREATE INDEX audit_events_entity_idx
      ON audit.audit_events (tenant_id, entity_type, entity_id, occurred_at DESC);

    CREATE TABLE events.outbox (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      event_type text NOT NULL,
      event_version integer NOT NULL CHECK (event_version > 0),
      aggregate_type text NOT NULL,
      aggregate_id uuid NOT NULL,
      payload jsonb NOT NULL,
      occurred_at timestamptz NOT NULL,
      correlation_id uuid,
      causation_id uuid,
      published_at timestamptz
    );

    CREATE INDEX outbox_unpublished_idx
      ON events.outbox (occurred_at, id) WHERE published_at IS NULL;

    ALTER TABLE platform.tenants ENABLE ROW LEVEL SECURITY;
    ALTER TABLE platform.tenant_memberships ENABLE ROW LEVEL SECURITY;
    ALTER TABLE platform.idempotency_records ENABLE ROW LEVEL SECURITY;
    ALTER TABLE finance.accounts ENABLE ROW LEVEL SECURITY;
    ALTER TABLE finance.fiscal_periods ENABLE ROW LEVEL SECURITY;
    ALTER TABLE finance.numbering_series ENABLE ROW LEVEL SECURITY;
    ALTER TABLE finance.journal_entries ENABLE ROW LEVEL SECURITY;
    ALTER TABLE finance.journal_lines ENABLE ROW LEVEL SECURITY;
    ALTER TABLE audit.audit_streams ENABLE ROW LEVEL SECURITY;
    ALTER TABLE audit.audit_events ENABLE ROW LEVEL SECURITY;
    ALTER TABLE events.outbox ENABLE ROW LEVEL SECURITY;

    CREATE POLICY tenant_isolation ON platform.tenants
      USING (id::text = current_setting('app.tenant_id', true))
      WITH CHECK (id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON platform.tenant_memberships
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON platform.idempotency_records
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON finance.accounts
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON finance.fiscal_periods
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON finance.numbering_series
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON finance.journal_entries
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON finance.journal_lines
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON audit.audit_streams
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON audit.audit_events
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON events.outbox
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));

    CREATE FUNCTION platform.resolve_auth_context(
      p_auth_subject text,
      p_tenant_id uuid
    )
    RETURNS TABLE (
      auth_subject text,
      user_id uuid,
      tenant_id uuid,
      tenant_name text,
      base_currency character(3),
      timezone text,
      role text,
      email text,
      display_name text
    )
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, platform
    AS $$
      SELECT
        u.auth_subject,
        u.id,
        t.id,
        t.name,
        t.base_currency,
        t.timezone,
        m.role,
        u.email,
        u.display_name
      FROM platform.users u
      JOIN platform.tenant_memberships m ON m.user_id = u.id
      JOIN platform.tenants t ON t.id = m.tenant_id
      WHERE u.auth_subject = p_auth_subject
        AND (p_tenant_id IS NULL OR m.tenant_id = p_tenant_id)
      ORDER BY (p_tenant_id IS NOT NULL) DESC, m.is_default DESC, t.name
      LIMIT 1;
    $$;

    CREATE FUNCTION platform.resolve_auth_context_by_email(
      p_email text,
      p_tenant_id uuid
    )
    RETURNS TABLE (
      auth_subject text,
      user_id uuid,
      tenant_id uuid,
      tenant_name text,
      base_currency character(3),
      timezone text,
      role text,
      email text,
      display_name text
    )
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, platform
    AS $$
      SELECT
        u.auth_subject,
        u.id,
        t.id,
        t.name,
        t.base_currency,
        t.timezone,
        m.role,
        u.email,
        u.display_name
      FROM platform.users u
      JOIN platform.tenant_memberships m ON m.user_id = u.id
      JOIN platform.tenants t ON t.id = m.tenant_id
      WHERE lower(u.email) = lower(p_email)
        AND (p_tenant_id IS NULL OR m.tenant_id = p_tenant_id)
      ORDER BY (p_tenant_id IS NOT NULL) DESC, m.is_default DESC, t.name
      LIMIT 1;
    $$;

    CREATE FUNCTION audit.append_event(
      p_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_action text,
      p_entity_type text,
      p_entity_id uuid,
      p_before_state jsonb,
      p_after_state jsonb,
      p_reason text,
      p_correlation_id uuid,
      p_request_id uuid
    )
    RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, audit, public
    AS $$
    DECLARE
      v_stream_date date := (now() AT TIME ZONE 'UTC')::date;
      v_occurred_at timestamptz := clock_timestamp();
      v_record_number bigint;
      v_previous_hash text;
      v_entry_hash text;
      v_canonical text;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id::text THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TENANT_CONTEXT_REQUIRED';
      END IF;

      INSERT INTO audit.audit_streams (tenant_id, stream_date)
      VALUES (p_tenant_id, v_stream_date)
      ON CONFLICT (tenant_id, stream_date) DO NOTHING;

      SELECT record_count, last_hash
      INTO v_record_number, v_previous_hash
      FROM audit.audit_streams
      WHERE tenant_id = p_tenant_id AND stream_date = v_stream_date
      FOR UPDATE;

      v_record_number := v_record_number + 1;
      v_canonical := jsonb_build_array(
        p_id, p_tenant_id, p_actor_id, p_action, p_entity_type, p_entity_id,
        p_before_state, p_after_state, p_reason, p_correlation_id, p_request_id,
        v_occurred_at, v_record_number
      )::text;
      v_entry_hash := encode(public.digest(v_canonical || v_previous_hash, 'sha256'), 'hex');

      INSERT INTO audit.audit_events (
        id, tenant_id, actor_id, action, entity_type, entity_id,
        before_state, after_state, reason, correlation_id, request_id,
        occurred_at, stream_date, record_number, previous_hash, entry_hash
      ) VALUES (
        p_id, p_tenant_id, p_actor_id, p_action, p_entity_type, p_entity_id,
        p_before_state, p_after_state, p_reason, p_correlation_id, p_request_id,
        v_occurred_at, v_stream_date, v_record_number, v_previous_hash, v_entry_hash
      );

      UPDATE audit.audit_streams
      SET record_count = v_record_number, last_hash = v_entry_hash, updated_at = now()
      WHERE tenant_id = p_tenant_id AND stream_date = v_stream_date;

      RETURN p_id;
    END;
    $$;

    CREATE FUNCTION finance.journal_json(p_entry_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY INVOKER
    SET search_path = pg_catalog, finance
    AS $$
      SELECT jsonb_build_object(
        'id', e.id,
        'tenantId', e.tenant_id,
        'entryNumber', e.entry_number,
        'fiscalYear', e.fiscal_year,
        'businessDate', e.business_date::text,
        'description', e.description,
        'currency', e.currency::text,
        'reversesEntryId', e.reverses_entry_id,
        'createdBy', e.created_by,
        'createdAt', to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'lines', COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id', l.id,
              'lineNumber', l.line_number,
              'accountId', l.account_id,
              'debit', l.debit::text,
              'credit', l.credit::text,
              'description', l.description
            ) ORDER BY l.line_number
          ) FILTER (WHERE l.id IS NOT NULL),
          '[]'::jsonb
        )
      )
      FROM finance.journal_entries e
      LEFT JOIN finance.journal_lines l ON l.entry_id = e.id
      WHERE e.id = p_entry_id
      GROUP BY e.id;
    $$;

    CREATE FUNCTION finance.post_journal(
      p_entry_id uuid,
      p_audit_event_id uuid,
      p_outbox_event_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_idempotency_key text,
      p_request_hash text,
      p_business_date date,
      p_description text,
      p_currency character(3),
      p_lines jsonb,
      p_reverses_entry_id uuid,
      p_reason text,
      p_correlation_id uuid,
      p_request_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, finance, audit, events, public
    AS $$
    DECLARE
      v_existing_hash text;
      v_existing_response jsonb;
      v_period_status text;
      v_fiscal_year integer;
      v_entry_number bigint;
      v_line_count integer;
      v_debits numeric(20,6);
      v_credits numeric(20,6);
      v_original_currency character(3);
      v_invalid_reversal boolean;
      v_response jsonb;
      v_action text;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id::text THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TENANT_CONTEXT_REQUIRED';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM platform.tenant_memberships
        WHERE tenant_id = p_tenant_id AND user_id = p_actor_id
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ACTOR_NOT_MEMBER';
      END IF;

      INSERT INTO platform.idempotency_records (
        tenant_id, actor_id, idempotency_key, request_hash
      ) VALUES (
        p_tenant_id, p_actor_id, p_idempotency_key, p_request_hash
      ) ON CONFLICT (tenant_id, actor_id, idempotency_key) DO NOTHING;

      SELECT request_hash, response
      INTO v_existing_hash, v_existing_response
      FROM platform.idempotency_records
      WHERE tenant_id = p_tenant_id
        AND actor_id = p_actor_id
        AND idempotency_key = p_idempotency_key
      FOR UPDATE;

      IF v_existing_hash IS DISTINCT FROM p_request_hash THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'IDEMPOTENCY_CONFLICT';
      END IF;

      IF v_existing_response IS NOT NULL THEN
        RETURN jsonb_set(v_existing_response, '{idempotentReplay}', 'true'::jsonb);
      END IF;

      SELECT status, fiscal_year
      INTO v_period_status, v_fiscal_year
      FROM finance.fiscal_periods
      WHERE tenant_id = p_tenant_id
        AND p_business_date BETWEEN start_date AND end_date
      ORDER BY start_date DESC
      LIMIT 1
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PERIOD_NOT_FOUND';
      END IF;

      IF v_period_status <> 'open' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CLOSED_PERIOD';
      END IF;

      IF p_currency <> (SELECT base_currency FROM platform.tenants WHERE id = p_tenant_id) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_CURRENCY';
      END IF;

      IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_LINES';
      END IF;

      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_lines) AS element(line)
        WHERE jsonb_typeof(line -> 'debit') IS DISTINCT FROM 'string'
          OR jsonb_typeof(line -> 'credit') IS DISTINCT FROM 'string'
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_LINES';
      END IF;

      SELECT count(*), COALESCE(sum(x.debit), 0), COALESCE(sum(x.credit), 0)
      INTO v_line_count, v_debits, v_credits
      FROM jsonb_to_recordset(p_lines)
        AS x(account_id uuid, debit numeric, credit numeric, description text);

      IF v_line_count < 2 OR v_line_count > 100 THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_LINES';
      END IF;

      IF v_debits <= 0 OR v_debits <> v_credits THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'UNBALANCED_JOURNAL';
      END IF;

      IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_lines)
          AS x(account_id uuid, debit numeric, credit numeric, description text)
        WHERE NOT ((x.debit > 0 AND x.credit = 0) OR (x.credit > 0 AND x.debit = 0))
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_LINES';
      END IF;

      IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_lines)
          AS x(account_id uuid, debit numeric, credit numeric, description text)
        LEFT JOIN finance.accounts a
          ON a.tenant_id = p_tenant_id AND a.id = x.account_id
        WHERE a.id IS NULL OR a.is_active = false
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_ACCOUNT';
      END IF;

      IF p_reverses_entry_id IS NOT NULL THEN
        SELECT currency INTO v_original_currency
        FROM finance.journal_entries
        WHERE tenant_id = p_tenant_id AND id = p_reverses_entry_id
        FOR UPDATE;

        IF NOT FOUND THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'JOURNAL_NOT_FOUND';
        END IF;

        IF EXISTS (
          SELECT 1 FROM finance.journal_entries
          WHERE tenant_id = p_tenant_id AND reverses_entry_id = p_reverses_entry_id
        ) THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'JOURNAL_ALREADY_REVERSED';
        END IF;

        IF p_currency <> v_original_currency THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_REVERSAL';
        END IF;

        WITH original AS (
          SELECT account_id, sum(debit) AS debit, sum(credit) AS credit
          FROM finance.journal_lines
          WHERE tenant_id = p_tenant_id AND entry_id = p_reverses_entry_id
          GROUP BY account_id
        ), reversal AS (
          SELECT x.account_id, sum(x.debit) AS debit, sum(x.credit) AS credit
          FROM jsonb_to_recordset(p_lines)
            AS x(account_id uuid, debit numeric, credit numeric, description text)
          GROUP BY x.account_id
        ), differences AS (
          SELECT
            COALESCE(o.credit, 0) AS expected_debit,
            COALESCE(o.debit, 0) AS expected_credit,
            COALESCE(r.debit, 0) AS actual_debit,
            COALESCE(r.credit, 0) AS actual_credit
          FROM original o
          FULL OUTER JOIN reversal r ON r.account_id = o.account_id
        )
        SELECT EXISTS (
          SELECT 1 FROM differences
          WHERE expected_debit <> actual_debit OR expected_credit <> actual_credit
        ) INTO v_invalid_reversal;

        IF v_invalid_reversal THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_REVERSAL';
        END IF;
      END IF;

      UPDATE finance.numbering_series
      SET next_number = next_number + 1
      WHERE tenant_id = p_tenant_id
        AND series = 'journal'
        AND fiscal_year = v_fiscal_year
      RETURNING next_number - 1 INTO v_entry_number;

      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PERIOD_NOT_FOUND';
      END IF;

      INSERT INTO finance.journal_entries (
        id, tenant_id, entry_number, fiscal_year, business_date,
        description, currency, reverses_entry_id, created_by
      ) VALUES (
        p_entry_id, p_tenant_id, v_entry_number, v_fiscal_year, p_business_date,
        p_description, p_currency, p_reverses_entry_id, p_actor_id
      );

      WITH input_lines AS (
        SELECT (row_number() OVER ())::integer AS line_number, x.*
        FROM jsonb_to_recordset(p_lines)
          AS x(account_id uuid, debit numeric, credit numeric, description text)
      )
      INSERT INTO finance.journal_lines (
        id, tenant_id, entry_id, line_number, account_id, debit, credit, description
      )
      SELECT
        public.gen_random_uuid(), p_tenant_id, p_entry_id, line_number,
        account_id, debit, credit, description
      FROM input_lines;

      v_action := CASE
        WHEN p_reverses_entry_id IS NULL THEN 'finance.journal.posted'
        ELSE 'finance.journal.reversed'
      END;

      PERFORM audit.append_event(
        p_audit_event_id,
        p_tenant_id,
        p_actor_id,
        v_action,
        'journal_entry',
        p_entry_id,
        CASE WHEN p_reverses_entry_id IS NULL THEN NULL ELSE finance.journal_json(p_reverses_entry_id) END,
        finance.journal_json(p_entry_id),
        COALESCE(p_reason, p_description),
        p_correlation_id,
        p_request_id
      );

      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, v_action, 1, 'journal_entry', p_entry_id,
        finance.journal_json(p_entry_id), clock_timestamp(), p_correlation_id, p_request_id
      );

      v_response := jsonb_build_object(
        'journal', finance.journal_json(p_entry_id),
        'auditEventId', p_audit_event_id,
        'outboxEventId', p_outbox_event_id,
        'idempotentReplay', false
      );

      UPDATE platform.idempotency_records
      SET response = v_response
      WHERE tenant_id = p_tenant_id
        AND actor_id = p_actor_id
        AND idempotency_key = p_idempotency_key;

      RETURN v_response;
    END;
    $$;

    CREATE FUNCTION audit.verify_tenant(p_tenant_id uuid)
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, audit, public
    AS $$
    DECLARE
      v_stream record;
      v_event record;
      v_running_hash text;
      v_expected_hash text;
      v_canonical text;
      v_checked_events bigint := 0;
      v_checked_streams bigint := 0;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id::text THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TENANT_CONTEXT_REQUIRED';
      END IF;

      FOR v_stream IN
        SELECT * FROM audit.audit_streams
        WHERE tenant_id = p_tenant_id
        ORDER BY stream_date
      LOOP
        v_running_hash := '';
        FOR v_event IN
          SELECT * FROM audit.audit_events
          WHERE tenant_id = p_tenant_id AND stream_date = v_stream.stream_date
          ORDER BY record_number
        LOOP
          IF v_event.previous_hash IS DISTINCT FROM v_running_hash THEN
            RETURN jsonb_build_object(
              'valid', false, 'checkedEvents', v_checked_events,
              'checkedStreams', v_checked_streams, 'eventId', v_event.id,
              'reason', 'PREVIOUS_HASH_MISMATCH'
            );
          END IF;

          v_canonical := jsonb_build_array(
            v_event.id, v_event.tenant_id, v_event.actor_id, v_event.action,
            v_event.entity_type, v_event.entity_id, v_event.before_state,
            v_event.after_state, v_event.reason, v_event.correlation_id,
            v_event.request_id, v_event.occurred_at, v_event.record_number
          )::text;
          v_expected_hash := encode(public.digest(v_canonical || v_running_hash, 'sha256'), 'hex');

          IF v_event.entry_hash IS DISTINCT FROM v_expected_hash THEN
            RETURN jsonb_build_object(
              'valid', false, 'checkedEvents', v_checked_events,
              'checkedStreams', v_checked_streams, 'eventId', v_event.id,
              'reason', 'ENTRY_HASH_MISMATCH'
            );
          END IF;

          v_running_hash := v_event.entry_hash;
          v_checked_events := v_checked_events + 1;
        END LOOP;

        IF v_stream.record_count <> (
          SELECT count(*) FROM audit.audit_events
          WHERE tenant_id = p_tenant_id AND stream_date = v_stream.stream_date
        ) OR v_stream.last_hash IS DISTINCT FROM v_running_hash THEN
          RETURN jsonb_build_object(
            'valid', false, 'checkedEvents', v_checked_events,
            'checkedStreams', v_checked_streams, 'reason', 'STREAM_HEAD_MISMATCH'
          );
        END IF;

        v_checked_streams := v_checked_streams + 1;
      END LOOP;

      RETURN jsonb_build_object(
        'valid', true,
        'checkedEvents', v_checked_events,
        'checkedStreams', v_checked_streams
      );
    END;
    $$;

    CREATE FUNCTION events.claim_outbox_batch(p_limit integer)
    RETURNS SETOF events.outbox
    LANGUAGE sql SECURITY DEFINER
    SET search_path = pg_catalog, events
    AS $$
      SELECT * FROM events.outbox
      WHERE published_at IS NULL
      ORDER BY occurred_at, id
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED;
    $$;

    CREATE FUNCTION events.mark_outbox_published(p_event_id uuid)
    RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, events
    AS $$
    BEGIN
      UPDATE events.outbox
      SET published_at = now()
      WHERE id = p_event_id AND published_at IS NULL;

      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'OUTBOX_EVENT_NOT_FOUND';
      END IF;

      RETURN p_event_id;
    END;
    $$;

    REVOKE ALL ON SCHEMA platform, finance, audit, events FROM PUBLIC;
    REVOKE ALL ON ALL TABLES IN SCHEMA platform, finance, audit, events FROM PUBLIC;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA platform, finance, audit, events FROM PUBLIC;

    GRANT USAGE ON SCHEMA platform, finance, audit TO erp_app;
    GRANT USAGE ON SCHEMA events TO erp_worker;

    GRANT SELECT ON finance.accounts TO erp_app;
    GRANT SELECT ON finance.fiscal_periods TO erp_app;
    GRANT SELECT ON finance.journal_entries TO erp_app;
    GRANT SELECT ON finance.journal_lines TO erp_app;
    GRANT SELECT ON audit.audit_events TO erp_app;

    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA platform TO erp_app;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA finance TO erp_app;
    GRANT EXECUTE ON FUNCTION audit.verify_tenant(uuid) TO erp_app;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA events TO erp_worker;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    DROP SCHEMA events CASCADE;
    DROP SCHEMA audit CASCADE;
    DROP SCHEMA finance CASCADE;
    DROP SCHEMA platform CASCADE;

    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_worker') THEN
        DROP ROLE erp_worker;
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_app') THEN
        DROP ROLE erp_app;
      END IF;
    END
    $$;
  `);
}
