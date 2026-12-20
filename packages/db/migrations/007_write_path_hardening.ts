import type { MigrationBuilder } from 'node-pg-migrate';

// Write-path hardening.
// - Posting functions convert the JSON line array into typed rows once and
//   build each JSON snapshot once per transaction.
// - Audit events and checkpoints reject UPDATE, DELETE and TRUNCATE.
// - Application and worker sessions fail fast instead of waiting on locks.
// The Inventory, Procurement and Sales functions keep their new bodies when only
// this migration is rolled back; migrations 006 to 004 drop those schemas.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    CREATE TYPE finance.journal_line_input AS (
      account_id uuid,
      debit numeric,
      credit numeric,
      description text
    );

    CREATE TYPE inventory.stock_line_input AS (
      item_id uuid,
      warehouse_id uuid,
      to_warehouse_id uuid,
      quantity numeric,
      unit_cost numeric,
      description text
    );

    CREATE TYPE procurement.order_line_input AS (
      item_id uuid,
      description text,
      quantity numeric,
      unit_price numeric
    );

    CREATE TYPE procurement.receipt_line_input AS (
      order_line_id uuid,
      quantity numeric,
      warehouse_id uuid
    );

    CREATE TYPE sales.order_line_input AS (
      item_id uuid,
      description text,
      quantity numeric,
      unit_price numeric
    );

    CREATE TYPE sales.shipment_line_input AS (
      order_line_id uuid,
      quantity numeric,
      warehouse_id uuid
    );

    CREATE OR REPLACE FUNCTION finance.post_journal(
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
      v_lines finance.journal_line_input[];
      v_debits numeric(20,6);
      v_credits numeric(20,6);
      v_original_currency character(3);
      v_invalid_reversal boolean;
      v_original jsonb;
      v_journal jsonb;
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

      -- The line array is converted into typed rows once. Every check and the
      -- insert below read those rows instead of parsing the JSON again.
      IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
        OR jsonb_array_length(p_lines) < 2 OR jsonb_array_length(p_lines) > 100 THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_LINES';
      END IF;

      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_lines) AS element(line)
        WHERE jsonb_typeof(line -> 'debit') IS DISTINCT FROM 'string'
          OR jsonb_typeof(line -> 'credit') IS DISTINCT FROM 'string'
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_LINES';
      END IF;

      SELECT array_agg(
        ROW(
          (element.line ->> 'account_id')::uuid,
          (element.line ->> 'debit')::numeric,
          (element.line ->> 'credit')::numeric,
          element.line ->> 'description'
        )::finance.journal_line_input
        ORDER BY element.ordinal
      )
      INTO v_lines
      FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS element(line, ordinal);

      SELECT COALESCE(sum(u.debit), 0), COALESCE(sum(u.credit), 0)
      INTO v_debits, v_credits
      FROM unnest(v_lines) AS u;

      IF v_debits <= 0 OR v_debits <> v_credits THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'UNBALANCED_JOURNAL';
      END IF;

      IF EXISTS (
        SELECT 1 FROM unnest(v_lines) AS u
        WHERE NOT (
          (u.debit > 0 AND u.credit = 0)
          OR (u.credit > 0 AND u.debit = 0)
        )
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_LINES';
      END IF;

      IF EXISTS (
        SELECT 1 FROM unnest(v_lines) AS u
        LEFT JOIN finance.accounts a
          ON a.tenant_id = p_tenant_id AND a.id = u.account_id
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
          SELECT u.account_id AS account_id,
                 sum(u.debit) AS debit, sum(u.credit) AS credit
          FROM unnest(v_lines) AS u
          GROUP BY u.account_id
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

      INSERT INTO finance.journal_lines (
        id, tenant_id, entry_id, line_number, account_id, debit, credit, description
      )
      SELECT
        public.gen_random_uuid(), p_tenant_id, p_entry_id,
        (row_number() OVER (ORDER BY u.ordinality))::integer,
        u.account_id, u.debit, u.credit, u.description
      FROM unnest(v_lines) WITH ORDINALITY AS u;

      -- Each snapshot is built once, before the audit stream row is locked.
      v_original := CASE
        WHEN p_reverses_entry_id IS NULL THEN NULL
        ELSE finance.journal_json(p_reverses_entry_id)
      END;
      v_journal := finance.journal_json(p_entry_id);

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
        v_original,
        v_journal,
        COALESCE(p_reason, p_description),
        p_correlation_id,
        p_request_id
      );

      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, v_action, 1, 'journal_entry', p_entry_id,
        v_journal, clock_timestamp(), p_correlation_id, p_request_id
      );

      v_response := jsonb_build_object(
        'journal', v_journal,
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

    CREATE OR REPLACE FUNCTION inventory.post_stock_entry(
      p_entry_id uuid,
      p_audit_event_id uuid,
      p_outbox_event_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_idempotency_key text,
      p_request_hash text,
      p_business_date date,
      p_entry_type text,
      p_description text,
      p_reference text,
      p_lines jsonb,
      p_correlation_id uuid,
      p_request_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, inventory, audit, events, public
    AS $$
    DECLARE
      v_existing_hash text;
      v_existing_response jsonb;
      v_fiscal_year integer;
      v_entry_number bigint;
      v_lines inventory.stock_line_input[];
      v_delta record;
      v_balance numeric(20,6);
      v_entry jsonb;
      v_response jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id::text THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TENANT_CONTEXT_REQUIRED';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM platform.tenant_memberships
        WHERE tenant_id = p_tenant_id AND user_id = p_actor_id
          AND enabled AND role IN ('tenant_admin', 'accountant')
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVENTORY_WRITE_FORBIDDEN';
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

      IF p_entry_type IS NULL OR p_entry_type NOT IN ('receipt', 'issue', 'transfer') THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_STOCK_LINES';
      END IF;

      -- The line array is converted into typed rows once. Every check and the
      -- insert below read those rows instead of parsing the JSON again.
      IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
        OR jsonb_array_length(p_lines) < 1 OR jsonb_array_length(p_lines) > 100 THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_STOCK_LINES';
      END IF;

      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_lines) AS element(line)
        WHERE jsonb_typeof(line -> 'item_id') IS DISTINCT FROM 'string'
          OR jsonb_typeof(line -> 'warehouse_id') IS DISTINCT FROM 'string'
          OR jsonb_typeof(line -> 'quantity') IS DISTINCT FROM 'string'
          OR (line ->> 'quantity') !~ '^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$'
          OR jsonb_typeof(line -> 'unit_cost') IS DISTINCT FROM 'string'
          OR (line ->> 'unit_cost') !~ '^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$'
          OR (line -> 'description' IS NOT NULL AND jsonb_typeof(line -> 'description') NOT IN ('string', 'null'))
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_STOCK_LINES';
      END IF;

      SELECT array_agg(
        ROW(
          (element.line ->> 'item_id')::uuid,
          (element.line ->> 'warehouse_id')::uuid,
          (element.line ->> 'to_warehouse_id')::uuid,
          (element.line ->> 'quantity')::numeric,
          (element.line ->> 'unit_cost')::numeric,
          element.line ->> 'description'
        )::inventory.stock_line_input
        ORDER BY element.ordinal
      )
      INTO v_lines
      FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS element(line, ordinal);

      IF EXISTS (
        SELECT 1 FROM unnest(v_lines) AS u
        WHERE u.quantity <= 0 OR u.unit_cost < 0
          OR u.item_id IS NULL OR u.warehouse_id IS NULL
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_STOCK_LINES';
      END IF;

      IF p_entry_type = 'transfer' AND EXISTS (
        SELECT 1 FROM unnest(v_lines) AS u
        WHERE u.to_warehouse_id IS NULL
          OR u.to_warehouse_id = u.warehouse_id
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_STOCK_LINES';
      END IF;

      IF p_entry_type <> 'transfer' AND EXISTS (
        SELECT 1 FROM unnest(v_lines) AS u
        WHERE u.to_warehouse_id IS NOT NULL
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_STOCK_LINES';
      END IF;

      IF EXISTS (
        SELECT 1 FROM unnest(v_lines) AS u
        LEFT JOIN inventory.items i
          ON i.tenant_id = p_tenant_id AND i.id = u.item_id
        WHERE i.id IS NULL OR i.is_active = false
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_ITEM';
      END IF;

      IF EXISTS (
        SELECT 1 FROM unnest(v_lines) AS u
        LEFT JOIN inventory.warehouses w
          ON w.tenant_id = p_tenant_id AND w.id = u.warehouse_id
        WHERE w.id IS NULL OR w.is_active = false
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_WAREHOUSE';
      END IF;

      IF EXISTS (
        SELECT 1 FROM unnest(v_lines) AS u
        LEFT JOIN inventory.warehouses w
          ON w.tenant_id = p_tenant_id AND w.id = u.to_warehouse_id
        WHERE u.to_warehouse_id IS NOT NULL AND (w.id IS NULL OR w.is_active = false)
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_WAREHOUSE';
      END IF;

      v_fiscal_year := EXTRACT(YEAR FROM p_business_date)::integer;
      INSERT INTO inventory.numbering_series (tenant_id, series, fiscal_year, next_number)
      VALUES (p_tenant_id, 'stock', v_fiscal_year, 1)
      ON CONFLICT (tenant_id, series, fiscal_year) DO NOTHING;

      UPDATE inventory.numbering_series
      SET next_number = next_number + 1
      WHERE tenant_id = p_tenant_id
        AND series = 'stock'
        AND fiscal_year = v_fiscal_year
      RETURNING next_number - 1 INTO v_entry_number;

      INSERT INTO inventory.stock_entries (
        id, tenant_id, entry_number, fiscal_year, business_date,
        entry_type, description, reference, created_by
      ) VALUES (
        p_entry_id, p_tenant_id, v_entry_number, v_fiscal_year, p_business_date,
        p_entry_type, p_description, p_reference, p_actor_id
      );

      INSERT INTO inventory.stock_entry_lines (
        id, tenant_id, entry_id, line_number, item_id, warehouse_id,
        quantity, unit_cost, description
      )
      WITH input AS (
        SELECT u.ordinality AS rn,
               u.item_id AS item_id,
               u.warehouse_id AS warehouse_id,
               u.to_warehouse_id AS to_warehouse_id,
               u.quantity AS quantity,
               u.unit_cost AS unit_cost,
               u.description AS description
        FROM unnest(v_lines) WITH ORDINALITY AS u
      ), expanded AS (
        SELECT (input.rn * 2 - 1) AS ord, input.item_id, input.warehouse_id,
               CASE WHEN p_entry_type = 'receipt' THEN input.quantity ELSE -input.quantity END AS quantity,
               input.unit_cost, input.description
        FROM input
        UNION ALL
        SELECT (input.rn * 2) AS ord, input.item_id, input.to_warehouse_id,
               input.quantity, input.unit_cost, input.description
        FROM input
        WHERE p_entry_type = 'transfer'
      )
      SELECT public.gen_random_uuid(), p_tenant_id, p_entry_id,
             (row_number() OVER (ORDER BY expanded.ord))::integer,
             expanded.item_id, expanded.warehouse_id, expanded.quantity,
             expanded.unit_cost, expanded.description
      FROM expanded;

      FOR v_delta IN
        SELECT item_id, warehouse_id, sum(quantity) AS quantity
        FROM inventory.stock_entry_lines
        WHERE tenant_id = p_tenant_id AND entry_id = p_entry_id
        GROUP BY item_id, warehouse_id
        ORDER BY item_id, warehouse_id
      LOOP
        INSERT INTO inventory.stock_balances (tenant_id, item_id, warehouse_id, quantity)
        VALUES (p_tenant_id, v_delta.item_id, v_delta.warehouse_id, 0)
        ON CONFLICT (tenant_id, item_id, warehouse_id) DO NOTHING;

        SELECT quantity INTO v_balance
        FROM inventory.stock_balances
        WHERE tenant_id = p_tenant_id
          AND item_id = v_delta.item_id
          AND warehouse_id = v_delta.warehouse_id
        FOR UPDATE;

        IF v_balance + v_delta.quantity < 0 THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INSUFFICIENT_STOCK';
        END IF;

        UPDATE inventory.stock_balances
        SET quantity = quantity + v_delta.quantity, updated_at = now()
        WHERE tenant_id = p_tenant_id
          AND item_id = v_delta.item_id
          AND warehouse_id = v_delta.warehouse_id;
      END LOOP;

      -- The snapshot is built once, before the audit stream row is locked.
      v_entry := inventory.entry_json(p_tenant_id, p_entry_id);

      PERFORM audit.append_event(
        p_audit_event_id,
        p_tenant_id,
        p_actor_id,
        'inventory.stock.posted',
        'stock_entry',
        p_entry_id,
        NULL,
        v_entry,
        p_description,
        p_correlation_id,
        p_request_id
      );

      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'inventory.stock.posted', 1, 'stock_entry', p_entry_id,
        v_entry, clock_timestamp(), p_correlation_id, p_request_id
      );

      v_response := jsonb_build_object(
        'entry', v_entry,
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

    CREATE OR REPLACE FUNCTION procurement.create_purchase_order(
      p_order_id uuid,
      p_audit_event_id uuid,
      p_outbox_event_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_idempotency_key text,
      p_request_hash text,
      p_business_date date,
      p_expected_date date,
      p_supplier_id uuid,
      p_currency character(3),
      p_description text,
      p_lines jsonb,
      p_correlation_id uuid,
      p_request_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, procurement, audit, events, public
    AS $$
    DECLARE
      v_existing_hash text;
      v_existing_response jsonb;
      v_supplier record;
      v_lines procurement.order_line_input[];
      v_total numeric(20,6);
      v_fiscal_year integer;
      v_order_number bigint;
      v_order jsonb;
      v_response jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id::text THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TENANT_CONTEXT_REQUIRED';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM platform.tenant_memberships
        WHERE tenant_id = p_tenant_id AND user_id = p_actor_id
          AND enabled AND role IN ('tenant_admin', 'accountant')
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PROCUREMENT_WRITE_FORBIDDEN';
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

      SELECT id, is_active INTO v_supplier
      FROM procurement.suppliers
      WHERE tenant_id = p_tenant_id AND id = p_supplier_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SUPPLIER_NOT_FOUND';
      END IF;
      IF v_supplier.is_active = false THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SUPPLIER_INACTIVE';
      END IF;

      IF p_currency IS DISTINCT FROM (
        SELECT base_currency FROM platform.tenants WHERE id = p_tenant_id
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_CURRENCY';
      END IF;

      IF p_expected_date IS NOT NULL AND p_expected_date < p_business_date THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_EXPECTED_DATE';
      END IF;

      -- The line array is converted into typed rows once. Every check and the
      -- insert below read those rows instead of parsing the JSON again.
      IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
        OR jsonb_array_length(p_lines) < 1 OR jsonb_array_length(p_lines) > 100 THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_PURCHASE_ORDER_LINES';
      END IF;

      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_lines) AS element(line)
        WHERE jsonb_typeof(line -> 'description') IS DISTINCT FROM 'string'
          OR length(trim(line ->> 'description')) NOT BETWEEN 1 AND 500
          OR jsonb_typeof(line -> 'quantity') IS DISTINCT FROM 'string'
          OR (line ->> 'quantity') !~ '^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$'
          OR jsonb_typeof(line -> 'unit_price') IS DISTINCT FROM 'string'
          OR (line ->> 'unit_price') !~ '^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$'
          OR (line -> 'item_id' IS NOT NULL
              AND jsonb_typeof(line -> 'item_id') NOT IN ('string', 'null'))
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_PURCHASE_ORDER_LINES';
      END IF;

      SELECT array_agg(
        ROW(
          (element.line ->> 'item_id')::uuid,
          element.line ->> 'description',
          (element.line ->> 'quantity')::numeric,
          (element.line ->> 'unit_price')::numeric
        )::procurement.order_line_input
        ORDER BY element.ordinal
      )
      INTO v_lines
      FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS element(line, ordinal);

      IF EXISTS (
        SELECT 1 FROM unnest(v_lines) AS u
        WHERE u.quantity <= 0 OR u.unit_price < 0
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_PURCHASE_ORDER_LINES';
      END IF;

      SELECT COALESCE(sum(round(u.quantity * u.unit_price, 6)), 0)
      INTO v_total
      FROM unnest(v_lines) AS u;

      v_fiscal_year := EXTRACT(YEAR FROM p_business_date)::integer;
      INSERT INTO procurement.numbering_series (tenant_id, series, fiscal_year, next_number)
      VALUES (p_tenant_id, 'purchase_order', v_fiscal_year, 1)
      ON CONFLICT (tenant_id, series, fiscal_year) DO NOTHING;

      UPDATE procurement.numbering_series
      SET next_number = next_number + 1
      WHERE tenant_id = p_tenant_id
        AND series = 'purchase_order'
        AND fiscal_year = v_fiscal_year
      RETURNING next_number - 1 INTO v_order_number;

      INSERT INTO procurement.purchase_orders (
        id, tenant_id, order_number, fiscal_year, business_date, expected_date,
        supplier_id, currency, status, description, total_amount, created_by
      ) VALUES (
        p_order_id, p_tenant_id, v_order_number, v_fiscal_year, p_business_date,
        p_expected_date, p_supplier_id, p_currency, 'draft', p_description,
        v_total, p_actor_id
      );

      INSERT INTO procurement.purchase_order_lines (
        id, tenant_id, order_id, line_number, item_id, description,
        quantity, unit_price
      )
      SELECT public.gen_random_uuid(), p_tenant_id, p_order_id,
             (row_number() OVER (ORDER BY u.ordinality))::integer,
             u.item_id, u.description,
             u.quantity, u.unit_price
      FROM unnest(v_lines) WITH ORDINALITY AS u;

      -- The snapshot is built once, before the audit stream row is locked.
      v_order := procurement.order_json(p_tenant_id, p_order_id);

      PERFORM audit.append_event(
        p_audit_event_id,
        p_tenant_id,
        p_actor_id,
        'procurement.purchase_order.created',
        'purchase_order',
        p_order_id,
        NULL,
        v_order,
        p_description,
        p_correlation_id,
        p_request_id
      );

      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'procurement.purchase_order.created', 1,
        'purchase_order', p_order_id, v_order,
        clock_timestamp(), p_correlation_id, p_request_id
      );

      v_response := jsonb_build_object(
        'order', v_order,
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

    CREATE OR REPLACE FUNCTION procurement.receive_purchase_order(
      p_receipt_id uuid,
      p_audit_event_id uuid,
      p_outbox_event_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_order_id uuid,
      p_idempotency_key text,
      p_request_hash text,
      p_business_date date,
      p_notes text,
      p_lines jsonb,
      p_correlation_id uuid,
      p_request_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, procurement, audit, events, public
    AS $$
    DECLARE
      v_existing_hash text;
      v_existing_response jsonb;
      v_order procurement.purchase_orders%ROWTYPE;
      v_line procurement.purchase_order_lines%ROWTYPE;
      v_input record;
      v_lines procurement.receipt_line_input[];
      v_receipt_number bigint;
      v_fiscal_year integer;
      v_line_number integer := 0;
      v_status text;
      v_receipt_json jsonb;
      v_payload jsonb;
      v_response jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id::text THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TENANT_CONTEXT_REQUIRED';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM platform.tenant_memberships
        WHERE tenant_id = p_tenant_id AND user_id = p_actor_id
          AND enabled AND role IN ('tenant_admin', 'accountant')
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PROCUREMENT_WRITE_FORBIDDEN';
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

      SELECT * INTO v_order
      FROM procurement.purchase_orders
      WHERE tenant_id = p_tenant_id AND id = p_order_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PURCHASE_ORDER_NOT_FOUND';
      END IF;

      IF v_order.status = 'draft' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PURCHASE_ORDER_NOT_APPROVED';
      END IF;

      IF v_order.status NOT IN ('approved', 'partially_received') THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PURCHASE_ORDER_NOT_RECEIVABLE';
      END IF;

      -- The line array is converted into typed rows once. Every check and the
      -- loop below read those rows instead of parsing the JSON again.
      IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
        OR jsonb_array_length(p_lines) < 1 OR jsonb_array_length(p_lines) > 100 THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_RECEIPT_LINES';
      END IF;

      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_lines) AS element(line)
        WHERE jsonb_typeof(line -> 'order_line_id') IS DISTINCT FROM 'string'
          OR jsonb_typeof(line -> 'quantity') IS DISTINCT FROM 'string'
          OR (line ->> 'quantity') !~ '^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$'
          OR (line -> 'warehouse_id' IS NOT NULL
              AND jsonb_typeof(line -> 'warehouse_id') NOT IN ('string', 'null'))
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_RECEIPT_LINES';
      END IF;

      SELECT array_agg(
        ROW(
          (element.line ->> 'order_line_id')::uuid,
          (element.line ->> 'quantity')::numeric,
          (element.line ->> 'warehouse_id')::uuid
        )::procurement.receipt_line_input
        ORDER BY element.ordinal
      )
      INTO v_lines
      FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS element(line, ordinal);

      IF EXISTS (
        SELECT 1 FROM unnest(v_lines) AS u
        WHERE u.quantity <= 0
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_RECEIPT_LINES';
      END IF;

      IF (SELECT count(DISTINCT u.order_line_id) FROM unnest(v_lines) AS u)
        <> cardinality(v_lines) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_RECEIPT_LINES';
      END IF;

      v_fiscal_year := EXTRACT(YEAR FROM p_business_date)::integer;
      INSERT INTO procurement.numbering_series (tenant_id, series, fiscal_year, next_number)
      VALUES (p_tenant_id, 'goods_receipt', v_fiscal_year, 1)
      ON CONFLICT (tenant_id, series, fiscal_year) DO NOTHING;

      UPDATE procurement.numbering_series
      SET next_number = next_number + 1
      WHERE tenant_id = p_tenant_id
        AND series = 'goods_receipt'
        AND fiscal_year = v_fiscal_year
      RETURNING next_number - 1 INTO v_receipt_number;

      INSERT INTO procurement.goods_receipts (
        id, tenant_id, receipt_number, fiscal_year, order_id,
        business_date, notes, created_by
      ) VALUES (
        p_receipt_id, p_tenant_id, v_receipt_number, v_fiscal_year, p_order_id,
        p_business_date, p_notes, p_actor_id
      );

      FOR v_input IN
        SELECT u.order_line_id AS order_line_id,
               u.quantity AS quantity,
               u.warehouse_id AS warehouse_id
        FROM unnest(v_lines) WITH ORDINALITY AS u
        LEFT JOIN procurement.purchase_order_lines l
          ON l.tenant_id = p_tenant_id
         AND l.order_id = p_order_id
         AND l.id = u.order_line_id
        ORDER BY l.line_number NULLS LAST, u.order_line_id, u.ordinality
      LOOP
        SELECT * INTO v_line
        FROM procurement.purchase_order_lines
        WHERE tenant_id = p_tenant_id
          AND order_id = p_order_id
          AND id = v_input.order_line_id
        FOR UPDATE;

        IF NOT FOUND THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_RECEIPT_LINES';
        END IF;

        IF v_line.received_quantity + v_input.quantity > v_line.quantity THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'OVER_RECEIPT';
        END IF;

        IF v_input.warehouse_id IS NOT NULL AND v_line.item_id IS NULL THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_RECEIPT_LINES';
        END IF;

        UPDATE procurement.purchase_order_lines
        SET received_quantity = received_quantity + v_input.quantity
        WHERE tenant_id = p_tenant_id AND id = v_line.id;

        v_line_number := v_line_number + 1;
        INSERT INTO procurement.goods_receipt_lines (
          id, tenant_id, receipt_id, line_number, order_line_id,
          item_id, description, quantity, unit_cost, warehouse_id
        ) VALUES (
          public.gen_random_uuid(), p_tenant_id, p_receipt_id, v_line_number,
          v_line.id, v_line.item_id, v_line.description, v_input.quantity,
          v_line.unit_price, v_input.warehouse_id
        );
      END LOOP;

      IF EXISTS (
        SELECT 1 FROM procurement.goods_receipt_lines
        WHERE tenant_id = p_tenant_id AND receipt_id = p_receipt_id
          AND item_id IS NOT NULL AND warehouse_id IS NOT NULL
      ) THEN
        PERFORM inventory.post_stock_entry(
          public.gen_random_uuid(),
          public.gen_random_uuid(),
          public.gen_random_uuid(),
          p_tenant_id,
          p_actor_id,
          'procurement-receipt:' || p_receipt_id::text,
          encode(digest('procurement-receipt:' || p_receipt_id::text, 'sha256'), 'hex'),
          p_business_date,
          'receipt',
          left(
            'Goods receipt ' || v_receipt_number::text || ' for PO '
              || v_order.fiscal_year::text || '-' || v_order.order_number::text,
            500
          ),
          left('PO-' || v_order.fiscal_year::text || '-' || v_order.order_number::text, 100),
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'item_id', l.item_id,
                'warehouse_id', l.warehouse_id,
                'to_warehouse_id', NULL,
                'quantity', l.quantity::text,
                'unit_cost', l.unit_cost::text,
                'description', l.description
              ) ORDER BY l.line_number
            )
            FROM procurement.goods_receipt_lines l
            WHERE l.tenant_id = p_tenant_id
              AND l.receipt_id = p_receipt_id
              AND l.item_id IS NOT NULL
              AND l.warehouse_id IS NOT NULL
          ),
          p_correlation_id,
          p_request_id
        );
      END IF;

      SELECT CASE WHEN EXISTS (
        SELECT 1 FROM procurement.purchase_order_lines
        WHERE tenant_id = p_tenant_id AND order_id = p_order_id
          AND received_quantity < quantity
      ) THEN 'partially_received' ELSE 'received' END
      INTO v_status;

      UPDATE procurement.purchase_orders
      SET status = v_status, version = version + 1
      WHERE tenant_id = p_tenant_id AND id = p_order_id;

      v_receipt_json := procurement.receipt_json(p_tenant_id, p_receipt_id);
      v_payload := jsonb_build_object(
        'receipt', v_receipt_json,
        'orderStatus', v_status,
        'orderId', p_order_id
      );

      PERFORM audit.append_event(
        p_audit_event_id,
        p_tenant_id,
        p_actor_id,
        'procurement.goods_receipt.posted',
        'goods_receipt',
        p_receipt_id,
        NULL,
        v_payload,
        COALESCE(p_notes, 'Goods receipt posted'),
        p_correlation_id,
        p_request_id
      );

      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'procurement.goods_receipt.posted', 1,
        'goods_receipt', p_receipt_id, v_payload,
        clock_timestamp(), p_correlation_id, p_request_id
      );

      v_response := jsonb_build_object(
        'receipt', v_receipt_json,
        'orderStatus', v_status,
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

    CREATE OR REPLACE FUNCTION sales.create_sales_order(
      p_order_id uuid,
      p_audit_event_id uuid,
      p_outbox_event_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_idempotency_key text,
      p_request_hash text,
      p_business_date date,
      p_expected_date date,
      p_customer_id uuid,
      p_currency character(3),
      p_description text,
      p_lines jsonb,
      p_correlation_id uuid,
      p_request_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, sales, audit, events, public
    AS $$
    DECLARE
      v_existing_hash text;
      v_existing_response jsonb;
      v_customer record;
      v_lines sales.order_line_input[];
      v_total numeric(20,6);
      v_fiscal_year integer;
      v_order_number bigint;
      v_order jsonb;
      v_response jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id::text THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TENANT_CONTEXT_REQUIRED';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM platform.tenant_memberships
        WHERE tenant_id = p_tenant_id AND user_id = p_actor_id
          AND enabled AND role IN ('tenant_admin', 'accountant')
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SALES_WRITE_FORBIDDEN';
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

      SELECT id, is_active INTO v_customer
      FROM sales.customers
      WHERE tenant_id = p_tenant_id AND id = p_customer_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CUSTOMER_NOT_FOUND';
      END IF;
      IF v_customer.is_active = false THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CUSTOMER_INACTIVE';
      END IF;

      IF p_currency IS DISTINCT FROM (
        SELECT base_currency FROM platform.tenants WHERE id = p_tenant_id
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_CURRENCY';
      END IF;
      IF p_expected_date IS NOT NULL AND p_expected_date < p_business_date THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_EXPECTED_DATE';
      END IF;

      -- The line array is converted into typed rows once. Every check and the
      -- insert below read those rows instead of parsing the JSON again.
      IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
        OR jsonb_array_length(p_lines) < 1 OR jsonb_array_length(p_lines) > 100 THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_SALES_ORDER_LINES';
      END IF;
      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_lines) AS element(line)
        WHERE jsonb_typeof(line -> 'description') IS DISTINCT FROM 'string'
          OR length(trim(line ->> 'description')) NOT BETWEEN 1 AND 500
          OR jsonb_typeof(line -> 'quantity') IS DISTINCT FROM 'string'
          OR (line ->> 'quantity') !~ '^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$'
          OR jsonb_typeof(line -> 'unit_price') IS DISTINCT FROM 'string'
          OR (line ->> 'unit_price') !~ '^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$'
          OR (line -> 'item_id' IS NOT NULL
              AND jsonb_typeof(line -> 'item_id') NOT IN ('string', 'null'))
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_SALES_ORDER_LINES';
      END IF;

      SELECT array_agg(
        ROW(
          (element.line ->> 'item_id')::uuid,
          element.line ->> 'description',
          (element.line ->> 'quantity')::numeric,
          (element.line ->> 'unit_price')::numeric
        )::sales.order_line_input
        ORDER BY element.ordinal
      )
      INTO v_lines
      FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS element(line, ordinal);
      IF EXISTS (
        SELECT 1 FROM unnest(v_lines) AS u
        WHERE u.quantity <= 0 OR u.unit_price < 0
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_SALES_ORDER_LINES';
      END IF;

      SELECT COALESCE(sum(round(u.quantity * u.unit_price, 6)), 0)
      INTO v_total
      FROM unnest(v_lines) AS u;

      v_fiscal_year := EXTRACT(YEAR FROM p_business_date)::integer;
      INSERT INTO sales.numbering_series (tenant_id, series, fiscal_year, next_number)
      VALUES (p_tenant_id, 'sales_order', v_fiscal_year, 1)
      ON CONFLICT (tenant_id, series, fiscal_year) DO NOTHING;
      UPDATE sales.numbering_series
      SET next_number = next_number + 1
      WHERE tenant_id = p_tenant_id AND series = 'sales_order' AND fiscal_year = v_fiscal_year
      RETURNING next_number - 1 INTO v_order_number;

      INSERT INTO sales.sales_orders (
        id, tenant_id, order_number, fiscal_year, business_date, expected_date,
        customer_id, currency, status, description, total_amount, created_by
      ) VALUES (
        p_order_id, p_tenant_id, v_order_number, v_fiscal_year, p_business_date,
        p_expected_date, p_customer_id, p_currency, 'draft', p_description,
        v_total, p_actor_id
      );

      INSERT INTO sales.sales_order_lines (
        id, tenant_id, order_id, line_number, item_id, description, quantity, unit_price
      )
      SELECT public.gen_random_uuid(), p_tenant_id, p_order_id,
             (row_number() OVER (ORDER BY u.ordinality))::integer,
             u.item_id, u.description, u.quantity, u.unit_price
      FROM unnest(v_lines) WITH ORDINALITY AS u;

      -- The snapshot is built once, before the audit stream row is locked.
      v_order := sales.order_json(p_tenant_id, p_order_id);

      PERFORM audit.append_event(
        p_audit_event_id, p_tenant_id, p_actor_id,
        'sales.sales_order.created', 'sales_order', p_order_id,
        NULL, v_order,
        p_description, p_correlation_id, p_request_id
      );
      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'sales.sales_order.created', 1,
        'sales_order', p_order_id, v_order,
        clock_timestamp(), p_correlation_id, p_request_id
      );

      v_response := jsonb_build_object(
        'order', v_order,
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

    CREATE OR REPLACE FUNCTION sales.ship_sales_order(
      p_shipment_id uuid,
      p_audit_event_id uuid,
      p_outbox_event_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_order_id uuid,
      p_idempotency_key text,
      p_request_hash text,
      p_business_date date,
      p_notes text,
      p_lines jsonb,
      p_correlation_id uuid,
      p_request_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, sales, audit, events, public
    AS $$
    DECLARE
      v_existing_hash text;
      v_existing_response jsonb;
      v_order sales.sales_orders%ROWTYPE;
      v_line sales.sales_order_lines%ROWTYPE;
      v_input record;
      v_lines sales.shipment_line_input[];
      v_shipment_number bigint;
      v_fiscal_year integer;
      v_line_number integer := 0;
      v_status text;
      v_shipment_json jsonb;
      v_payload jsonb;
      v_response jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id::text THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TENANT_CONTEXT_REQUIRED';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM platform.tenant_memberships
        WHERE tenant_id = p_tenant_id AND user_id = p_actor_id
          AND enabled AND role IN ('tenant_admin', 'accountant')
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SALES_WRITE_FORBIDDEN';
      END IF;

      INSERT INTO platform.idempotency_records (
        tenant_id, actor_id, idempotency_key, request_hash
      ) VALUES (
        p_tenant_id, p_actor_id, p_idempotency_key, p_request_hash
      ) ON CONFLICT (tenant_id, actor_id, idempotency_key) DO NOTHING;
      SELECT request_hash, response
      INTO v_existing_hash, v_existing_response
      FROM platform.idempotency_records
      WHERE tenant_id = p_tenant_id AND actor_id = p_actor_id
        AND idempotency_key = p_idempotency_key
      FOR UPDATE;
      IF v_existing_hash IS DISTINCT FROM p_request_hash THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'IDEMPOTENCY_CONFLICT';
      END IF;
      IF v_existing_response IS NOT NULL THEN
        RETURN jsonb_set(v_existing_response, '{idempotentReplay}', 'true'::jsonb);
      END IF;

      SELECT * INTO v_order FROM sales.sales_orders
      WHERE tenant_id = p_tenant_id AND id = p_order_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SALES_ORDER_NOT_FOUND';
      END IF;
      IF v_order.status = 'draft' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SALES_ORDER_NOT_APPROVED';
      END IF;
      IF v_order.status NOT IN ('approved', 'partially_shipped') THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SALES_ORDER_NOT_SHIPPABLE';
      END IF;

      -- The line array is converted into typed rows once. Every check and the
      -- loop below read those rows instead of parsing the JSON again.
      IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
        OR jsonb_array_length(p_lines) < 1 OR jsonb_array_length(p_lines) > 100 THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_SHIPMENT_LINES';
      END IF;
      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_lines) AS element(line)
        WHERE jsonb_typeof(line -> 'order_line_id') IS DISTINCT FROM 'string'
          OR jsonb_typeof(line -> 'quantity') IS DISTINCT FROM 'string'
          OR (line ->> 'quantity') !~ '^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$'
          OR (line -> 'warehouse_id' IS NOT NULL
              AND jsonb_typeof(line -> 'warehouse_id') NOT IN ('string', 'null'))
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_SHIPMENT_LINES';
      END IF;

      SELECT array_agg(
        ROW(
          (element.line ->> 'order_line_id')::uuid,
          (element.line ->> 'quantity')::numeric,
          (element.line ->> 'warehouse_id')::uuid
        )::sales.shipment_line_input
        ORDER BY element.ordinal
      )
      INTO v_lines
      FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS element(line, ordinal);
      IF EXISTS (
        SELECT 1 FROM unnest(v_lines) AS u
        WHERE u.quantity <= 0
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_SHIPMENT_LINES';
      END IF;
      IF (SELECT count(DISTINCT u.order_line_id) FROM unnest(v_lines) AS u)
        <> cardinality(v_lines) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_SHIPMENT_LINES';
      END IF;

      v_fiscal_year := EXTRACT(YEAR FROM p_business_date)::integer;
      INSERT INTO sales.numbering_series (tenant_id, series, fiscal_year, next_number)
      VALUES (p_tenant_id, 'shipment', v_fiscal_year, 1)
      ON CONFLICT (tenant_id, series, fiscal_year) DO NOTHING;
      UPDATE sales.numbering_series
      SET next_number = next_number + 1
      WHERE tenant_id = p_tenant_id AND series = 'shipment' AND fiscal_year = v_fiscal_year
      RETURNING next_number - 1 INTO v_shipment_number;

      INSERT INTO sales.shipments (
        id, tenant_id, shipment_number, fiscal_year, order_id, business_date, notes, created_by
      ) VALUES (
        p_shipment_id, p_tenant_id, v_shipment_number, v_fiscal_year, p_order_id,
        p_business_date, p_notes, p_actor_id
      );

      FOR v_input IN
        SELECT u.order_line_id AS order_line_id,
               u.quantity AS quantity,
               u.warehouse_id AS warehouse_id
        FROM unnest(v_lines) WITH ORDINALITY AS u
        LEFT JOIN sales.sales_order_lines l
          ON l.tenant_id = p_tenant_id AND l.order_id = p_order_id AND l.id = u.order_line_id
        ORDER BY l.line_number NULLS LAST, u.order_line_id, u.ordinality
      LOOP
        SELECT * INTO v_line FROM sales.sales_order_lines
        WHERE tenant_id = p_tenant_id AND order_id = p_order_id AND id = v_input.order_line_id
        FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_SHIPMENT_LINES';
        END IF;
        IF v_line.shipped_quantity + v_input.quantity > v_line.quantity THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'OVER_SHIPMENT';
        END IF;
        IF v_input.warehouse_id IS NOT NULL AND v_line.item_id IS NULL THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_SHIPMENT_LINES';
        END IF;

        UPDATE sales.sales_order_lines
        SET shipped_quantity = shipped_quantity + v_input.quantity
        WHERE tenant_id = p_tenant_id AND id = v_line.id;
        v_line_number := v_line_number + 1;
        INSERT INTO sales.shipment_lines (
          id, tenant_id, shipment_id, line_number, order_line_id,
          item_id, description, quantity, unit_price, warehouse_id
        ) VALUES (
          public.gen_random_uuid(), p_tenant_id, p_shipment_id, v_line_number,
          v_line.id, v_line.item_id, v_line.description, v_input.quantity,
          v_line.unit_price, v_input.warehouse_id
        );
      END LOOP;

      IF EXISTS (
        SELECT 1 FROM sales.shipment_lines
        WHERE tenant_id = p_tenant_id AND shipment_id = p_shipment_id
          AND item_id IS NOT NULL AND warehouse_id IS NOT NULL
      ) THEN
        PERFORM inventory.post_stock_entry(
          public.gen_random_uuid(), public.gen_random_uuid(), public.gen_random_uuid(),
          p_tenant_id, p_actor_id,
          'sales-shipment:' || p_shipment_id::text,
          encode(digest('sales-shipment:' || p_shipment_id::text, 'sha256'), 'hex'),
          p_business_date, 'issue',
          left(
            'Sales shipment ' || v_shipment_number::text || ' for SO '
              || v_order.fiscal_year::text || '-' || v_order.order_number::text,
            500
          ),
          left('SO-' || v_order.fiscal_year::text || '-' || v_order.order_number::text, 100),
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'item_id', l.item_id,
                'warehouse_id', l.warehouse_id,
                'to_warehouse_id', NULL,
                'quantity', l.quantity::text,
                'unit_cost', '0',
                'description', l.description
              ) ORDER BY l.line_number
            )
            FROM sales.shipment_lines l
            WHERE l.tenant_id = p_tenant_id AND l.shipment_id = p_shipment_id
              AND l.item_id IS NOT NULL AND l.warehouse_id IS NOT NULL
          ),
          p_correlation_id, p_request_id
        );
      END IF;

      SELECT CASE WHEN EXISTS (
        SELECT 1 FROM sales.sales_order_lines
        WHERE tenant_id = p_tenant_id AND order_id = p_order_id AND shipped_quantity < quantity
      ) THEN 'partially_shipped' ELSE 'shipped' END
      INTO v_status;
      UPDATE sales.sales_orders
      SET status = v_status, version = version + 1
      WHERE tenant_id = p_tenant_id AND id = p_order_id;

      v_shipment_json := sales.shipment_json(p_tenant_id, p_shipment_id);
      v_payload := jsonb_build_object(
        'shipment', v_shipment_json,
        'orderStatus', v_status,
        'orderId', p_order_id
      );
      PERFORM audit.append_event(
        p_audit_event_id, p_tenant_id, p_actor_id,
        'sales.shipment.posted', 'shipment', p_shipment_id,
        NULL, v_payload, COALESCE(p_notes, 'Shipment posted'), p_correlation_id, p_request_id
      );
      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'sales.shipment.posted', 1,
        'shipment', p_shipment_id, v_payload, clock_timestamp(), p_correlation_id, p_request_id
      );

      v_response := jsonb_build_object(
        'shipment', v_shipment_json,
        'orderStatus', v_status,
        'auditEventId', p_audit_event_id,
        'outboxEventId', p_outbox_event_id,
        'idempotentReplay', false
      );
      UPDATE platform.idempotency_records
      SET response = v_response
      WHERE tenant_id = p_tenant_id AND actor_id = p_actor_id
        AND idempotency_key = p_idempotency_key;
      RETURN v_response;
    END;
    $$;

    CREATE FUNCTION audit.events_are_append_only()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'AUDIT_EVENTS_APPEND_ONLY';
    END;
    $$;

    CREATE TRIGGER audit_events_append_only
      BEFORE UPDATE OR DELETE ON audit.audit_events
      FOR EACH ROW EXECUTE FUNCTION audit.events_are_append_only();

    CREATE TRIGGER audit_events_no_truncate
      BEFORE TRUNCATE ON audit.audit_events
      FOR EACH STATEMENT EXECUTE FUNCTION audit.events_are_append_only();

    CREATE TRIGGER audit_checkpoints_no_truncate
      BEFORE TRUNCATE ON audit.checkpoints
      FOR EACH STATEMENT EXECUTE FUNCTION audit.checkpoints_are_append_only();

    ALTER ROLE erp_app SET lock_timeout = '5s';
    ALTER ROLE erp_app SET statement_timeout = '60s';
    ALTER ROLE erp_app SET idle_in_transaction_session_timeout = '30s';
    ALTER ROLE erp_worker SET lock_timeout = '5s';
    ALTER ROLE erp_worker SET statement_timeout = '60s';
    ALTER ROLE erp_worker SET idle_in_transaction_session_timeout = '30s';

    REVOKE ALL ON FUNCTION audit.events_are_append_only() FROM PUBLIC;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    ALTER ROLE erp_app RESET lock_timeout;
    ALTER ROLE erp_app RESET statement_timeout;
    ALTER ROLE erp_app RESET idle_in_transaction_session_timeout;
    ALTER ROLE erp_worker RESET lock_timeout;
    ALTER ROLE erp_worker RESET statement_timeout;
    ALTER ROLE erp_worker RESET idle_in_transaction_session_timeout;

    DROP TRIGGER IF EXISTS audit_checkpoints_no_truncate ON audit.checkpoints;
    DROP TRIGGER IF EXISTS audit_events_no_truncate ON audit.audit_events;
    DROP TRIGGER IF EXISTS audit_events_append_only ON audit.audit_events;
    DROP FUNCTION IF EXISTS audit.events_are_append_only();

    CREATE OR REPLACE FUNCTION finance.post_journal(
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

    DROP TYPE IF EXISTS finance.journal_line_input;
  `);
}
