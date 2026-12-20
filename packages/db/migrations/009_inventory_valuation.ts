import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    ALTER TABLE inventory.stock_balances
      ADD COLUMN stock_value numeric(20,6) CHECK (stock_value >= 0),
      ADD COLUMN last_movement_date date,
      ADD CONSTRAINT empty_stock_has_no_value CHECK (quantity > 0 OR stock_value = 0);
    -- Pre-cutover stock needs an approved opening, not an inferred historical journal.
    UPDATE inventory.stock_balances SET stock_value = 0 WHERE quantity = 0;
    ALTER TABLE inventory.stock_balances ALTER COLUMN stock_value SET DEFAULT 0;
    ALTER TABLE inventory.stock_entry_lines ADD COLUMN line_value numeric(20,6);
    ALTER TABLE inventory.stock_entries
      ADD COLUMN journal_entry_id uuid UNIQUE,
      ADD FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES finance.journal_entries(tenant_id, id);

    -- Supply standard mappings for existing tenants as well as fresh seeds.
    INSERT INTO finance.accounts (id, tenant_id, code, name, type)
    SELECT gen_random_uuid(), t.id, a.code, a.name, a.kind
    FROM platform.tenants t CROSS JOIN (VALUES
      ('1200', 'Inventory', 'asset'),
      ('2100', 'Goods received not invoiced', 'liability'),
      ('5000', 'Cost of Goods Sold', 'expense')
    ) a(code, name, kind)
    ON CONFLICT (tenant_id, code) DO NOTHING;

    -- Preserve the previous definitions for rollback without leaving a callable bypass.
    ALTER FUNCTION inventory.post_stock_entry RENAME TO post_stock_entry_008;
    REVOKE ALL ON FUNCTION inventory.post_stock_entry_008 FROM PUBLIC, erp_app;
    ALTER FUNCTION inventory.entry_json RENAME TO entry_json_008;

    CREATE FUNCTION inventory.post_value_journal(
      p_tenant uuid, p_actor uuid, p_date date, p_kind text, p_total numeric,
      p_label text, p_correlation uuid, p_request uuid
    ) RETURNS uuid LANGUAGE plpgsql
    SET search_path = pg_catalog, finance, platform
    AS $$
    DECLARE
      v_journal uuid := gen_random_uuid();
      v_inventory uuid;
      v_offset uuid;
      v_currency character(3);
      v_key text := 'inventory-journal:' || v_journal;
    BEGIN
      SELECT base_currency INTO v_currency FROM platform.tenants WHERE id = p_tenant;
      SELECT id INTO v_inventory FROM finance.accounts
      WHERE tenant_id = p_tenant AND is_active AND code = '1200' AND type = 'asset';
      SELECT id INTO v_offset FROM finance.accounts
      WHERE tenant_id = p_tenant AND is_active AND (
        (p_kind = 'issue' AND code = '5000' AND type = 'expense') OR
        (p_kind = 'receipt' AND code = '2100' AND type = 'liability') OR
        (p_kind = 'opening' AND code = '3000' AND type = 'equity')
      );
      IF v_inventory IS NULL OR v_offset IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ACCOUNT_MAPPING_MISSING';
      END IF;
      PERFORM finance.post_journal(
        v_journal, gen_random_uuid(), gen_random_uuid(), p_tenant, p_actor,
        v_key, encode(public.digest(v_key, 'sha256'), 'hex'), p_date, p_label, v_currency,
        jsonb_build_array(
          jsonb_build_object('account_id', CASE WHEN p_kind = 'issue' THEN v_offset ELSE v_inventory END,
            'debit', p_total::text, 'credit', '0', 'description', p_label),
          jsonb_build_object('account_id', CASE WHEN p_kind = 'issue' THEN v_inventory ELSE v_offset END,
            'debit', '0', 'credit', p_total::text, 'description', p_label)
        ), NULL, NULL, p_correlation, p_request
      );
      RETURN v_journal;
    END;
    $$;
    REVOKE ALL ON FUNCTION inventory.post_value_journal FROM PUBLIC;

    -- Owner-only cutover. Each pending balance can be opened once.
    CREATE FUNCTION inventory.open_balance(
      p_tenant uuid, p_actor uuid, p_item uuid, p_warehouse uuid, p_date date, p_value numeric
    ) RETURNS uuid LANGUAGE plpgsql
    SET search_path = pg_catalog, inventory
    AS $$
    DECLARE
      v_id uuid := gen_random_uuid();
      v_correlation uuid := gen_random_uuid();
      v_journal uuid;
      v_quantity numeric;
      v_payload jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text OR NOT EXISTS (
        SELECT 1 FROM platform.tenant_memberships WHERE tenant_id = p_tenant AND user_id = p_actor
        AND enabled AND role = 'tenant_admin'
      ) THEN RAISE EXCEPTION 'INVENTORY_WRITE_FORBIDDEN'; END IF;
      IF p_value IS NULL OR p_value < 0 OR p_value >= 1e14 OR p_value <> round(p_value,6)
        THEN RAISE EXCEPTION 'STOCK_VALUE_RANGE'; END IF;
      PERFORM 1 FROM finance.fiscal_periods WHERE tenant_id = p_tenant
        AND p_date BETWEEN start_date AND end_date AND status = 'open' FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'CLOSED_PERIOD'; END IF;
      UPDATE inventory.stock_balances SET stock_value = p_value, last_movement_date = p_date, updated_at = now()
      WHERE tenant_id = p_tenant AND item_id = p_item AND warehouse_id = p_warehouse
        AND stock_value IS NULL AND quantity > 0 RETURNING quantity INTO v_quantity;
      IF NOT FOUND THEN RAISE EXCEPTION 'NO_PENDING_OPENING'; END IF;
      IF p_value >= 1e14 * v_quantity THEN RAISE EXCEPTION 'STOCK_VALUE_RANGE'; END IF;
      IF p_value > 0 THEN
        v_journal := inventory.post_value_journal(p_tenant,p_actor,p_date,'opening',round(p_value,6),
          'Opening inventory ' || p_item || ' at ' || p_warehouse,v_correlation,v_id);
      END IF;
      v_payload := jsonb_build_object('itemId',p_item,'warehouseId',p_warehouse,'quantity',v_quantity::text,
        'stockValue',round(p_value,6)::text,'businessDate',p_date,'journalEntryId',v_journal);
      PERFORM audit.append_event(gen_random_uuid(),p_tenant,p_actor,'inventory.balance.opened',
        'stock_opening',v_id,NULL,v_payload,'Inventory opening',v_correlation,v_id);
      INSERT INTO events.outbox (id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,
        payload,occurred_at,correlation_id,causation_id)
      VALUES (gen_random_uuid(),p_tenant,'inventory.balance.opened',1,'stock_opening',v_id,
        v_payload,clock_timestamp(),v_correlation,v_id);
      RETURN v_journal;
    END;
    $$;
    REVOKE ALL ON FUNCTION inventory.open_balance FROM PUBLIC;

    CREATE FUNCTION inventory.entry_json(p_tenant_id uuid, p_entry_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, inventory
    AS $$
      SELECT jsonb_build_object(
        'id', e.id,
        'journalEntryId', e.journal_entry_id,
        'entryNumber', e.entry_number,
        'fiscalYear', e.fiscal_year,
        'businessDate', e.business_date::text,
        'entryType', e.entry_type,
        'description', e.description,
        'reference', e.reference,
        'createdBy', e.created_by,
        'createdAt', to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'lines', COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id', l.id,
              'lineNumber', l.line_number,
              'itemId', l.item_id,
              'warehouseId', l.warehouse_id,
              'quantity', l.quantity::text,
              'lineValue', l.line_value::text,
              'unitCost', l.unit_cost::text,
              'description', l.description
            ) ORDER BY l.line_number
          ) FILTER (WHERE l.id IS NOT NULL),
          '[]'::jsonb
        )
      )
      FROM inventory.stock_entries e
      LEFT JOIN inventory.stock_entry_lines l
        ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
      WHERE e.tenant_id = p_tenant_id AND e.id = p_entry_id
      GROUP BY e.id;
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
      v_key record;
      v_balance inventory.stock_balances%ROWTYPE;
      v_line inventory.stock_line_input;
      v_rows inventory.stock_entry_lines[] := '{}';
      v_quantity numeric;
      v_cost numeric;
      v_value numeric;
      v_total numeric := 0;
      v_journal uuid;
      v_status text;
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

      SELECT status INTO v_status FROM finance.fiscal_periods
      WHERE tenant_id = p_tenant_id AND p_business_date BETWEEN start_date AND end_date
      FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'PERIOD_NOT_FOUND'; END IF;
      IF v_status <> 'open' THEN RAISE EXCEPTION 'CLOSED_PERIOD'; END IF;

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

      -- Lock every source and destination in a stable order before costing.
      FOR v_key IN
        SELECT item_id, warehouse_id FROM unnest(v_lines)
        UNION
        SELECT item_id, to_warehouse_id FROM unnest(v_lines) WHERE to_warehouse_id IS NOT NULL
        ORDER BY 1, 2
      LOOP
        INSERT INTO inventory.stock_balances (tenant_id, item_id, warehouse_id, quantity)
        VALUES (p_tenant_id, v_key.item_id, v_key.warehouse_id, 0)
        ON CONFLICT (tenant_id, item_id, warehouse_id) DO NOTHING;
        SELECT * INTO STRICT v_balance FROM inventory.stock_balances
        WHERE tenant_id = p_tenant_id AND item_id = v_key.item_id AND warehouse_id = v_key.warehouse_id
        FOR UPDATE;
        IF v_balance.stock_value IS NULL THEN RAISE EXCEPTION 'STOCK_OPENING_REQUIRED'; END IF;
        IF p_business_date < v_balance.last_movement_date THEN RAISE EXCEPTION 'STOCK_DATE_ORDER'; END IF;
      END LOOP;

      FOREACH v_line IN ARRAY v_lines LOOP
        SELECT * INTO STRICT v_balance FROM inventory.stock_balances
        WHERE tenant_id = p_tenant_id AND item_id = v_line.item_id AND warehouse_id = v_line.warehouse_id;
        IF p_entry_type = 'receipt' THEN
          v_quantity := v_line.quantity;
          v_cost := v_line.unit_cost;
          v_value := round(v_quantity * v_cost, 6);
        ELSE
          IF v_line.quantity > v_balance.quantity THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK'; END IF;
          v_quantity := -v_line.quantity;
          -- Keep guard digits through division even at the upper end of numeric(20,6).
          v_cost := round(v_balance.stock_value::numeric(60,36) / v_balance.quantity, 6);
          -- Prorate the full carrying amount, never the rounded display cost.
          v_value := CASE WHEN v_line.quantity = v_balance.quantity THEN -v_balance.stock_value
            ELSE round(v_balance.stock_value::numeric(60,36) * v_quantity / v_balance.quantity, 6) END;
        END IF;
        v_total := v_total + abs(v_value);
        UPDATE inventory.stock_balances
        SET quantity = quantity + v_quantity, stock_value = stock_value + v_value,
            last_movement_date = p_business_date, updated_at = now()
        WHERE tenant_id = p_tenant_id AND item_id = v_line.item_id AND warehouse_id = v_line.warehouse_id;

        v_rows := array_append(v_rows, ROW(gen_random_uuid(), p_tenant_id, p_entry_id,
          cardinality(v_rows)+1, v_line.item_id, v_line.warehouse_id, v_quantity, v_cost,
          v_line.description, now(), v_value)::inventory.stock_entry_lines);
        IF p_entry_type = 'transfer' THEN
          UPDATE inventory.stock_balances
          SET quantity = quantity - v_quantity, stock_value = stock_value - v_value,
              last_movement_date = p_business_date, updated_at = now()
          WHERE tenant_id = p_tenant_id AND item_id = v_line.item_id AND warehouse_id = v_line.to_warehouse_id;
          v_rows := array_append(v_rows, ROW(gen_random_uuid(), p_tenant_id, p_entry_id,
            cardinality(v_rows)+1, v_line.item_id, v_line.to_warehouse_id, -v_quantity, v_cost,
            v_line.description, now(), -v_value)::inventory.stock_entry_lines);
        END IF;
      END LOOP;

      -- Reject unrepresentable averages (for example a large opening on a tiny quantity).
      IF EXISTS (
        SELECT 1 FROM inventory.stock_balances b
        JOIN unnest(v_rows) r ON r.item_id = b.item_id AND r.warehouse_id = b.warehouse_id
        WHERE b.tenant_id = p_tenant_id AND b.quantity > 0 AND b.stock_value >= 1e14 * b.quantity
      ) THEN RAISE EXCEPTION 'STOCK_VALUE_RANGE'; END IF;

      IF p_entry_type <> 'transfer' AND v_total > 0 THEN
        IF v_total >= 1e14 THEN RAISE EXCEPTION 'STOCK_VALUE_RANGE'; END IF;
        v_journal := inventory.post_value_journal(
          p_tenant_id, p_actor_id, p_business_date, p_entry_type, v_total,
          left('Stock ' || p_entry_type || ' ' || v_fiscal_year || '-' || v_entry_number || ' ' || p_description, 500),
          p_correlation_id, p_request_id
        );
      END IF;
      INSERT INTO inventory.stock_entries (
        id, tenant_id, entry_number, fiscal_year, business_date,
        entry_type, description, reference, created_by, journal_entry_id
      ) VALUES (
        p_entry_id, p_tenant_id, v_entry_number, v_fiscal_year, p_business_date,
        p_entry_type, p_description, p_reference, p_actor_id, v_journal
      );
      INSERT INTO inventory.stock_entry_lines SELECT * FROM unnest(v_rows);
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
    EXCEPTION WHEN numeric_value_out_of_range THEN
      RAISE EXCEPTION 'STOCK_VALUE_RANGE';
    END;
    $$;
    REVOKE ALL ON FUNCTION inventory.entry_json, inventory.post_stock_entry FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION inventory.post_stock_entry TO erp_app;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    DROP FUNCTION inventory.post_stock_entry;
    DROP FUNCTION inventory.open_balance;
    DROP FUNCTION inventory.post_value_journal;
    DROP FUNCTION inventory.entry_json;
    ALTER FUNCTION inventory.entry_json_008 RENAME TO entry_json;
    ALTER FUNCTION inventory.post_stock_entry_008 RENAME TO post_stock_entry;
    GRANT EXECUTE ON FUNCTION inventory.post_stock_entry TO erp_app;
    ALTER TABLE inventory.stock_entries DROP COLUMN journal_entry_id;
    ALTER TABLE inventory.stock_entry_lines DROP COLUMN line_value;
    ALTER TABLE inventory.stock_balances DROP COLUMN stock_value, DROP COLUMN last_movement_date;
    -- Keep accounts and posted journals, which may already have external references.
  `);
}
