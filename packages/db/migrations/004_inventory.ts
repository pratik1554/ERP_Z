import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    CREATE SCHEMA inventory;

    CREATE TABLE inventory.warehouses (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      code text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'),
      name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      created_by uuid NOT NULL,
      version integer NOT NULL DEFAULT 1,
      UNIQUE (tenant_id, code),
      UNIQUE (tenant_id, id)
    );

    CREATE TABLE inventory.items (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      sku text NOT NULL CHECK (sku ~ '^[A-Z0-9][A-Z0-9._-]{0,31}$'),
      name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
      unit text NOT NULL CHECK (length(trim(unit)) BETWEEN 1 AND 20),
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      created_by uuid NOT NULL,
      version integer NOT NULL DEFAULT 1,
      UNIQUE (tenant_id, sku),
      UNIQUE (tenant_id, id)
    );

    CREATE TABLE inventory.numbering_series (
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      series text NOT NULL,
      fiscal_year integer NOT NULL,
      next_number bigint NOT NULL CHECK (next_number > 0),
      PRIMARY KEY (tenant_id, series, fiscal_year)
    );

    CREATE TABLE inventory.stock_entries (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      entry_number bigint NOT NULL CHECK (entry_number > 0),
      fiscal_year integer NOT NULL,
      business_date date NOT NULL,
      entry_type text NOT NULL CHECK (entry_type IN ('receipt', 'issue', 'transfer')),
      description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 500),
      reference text CHECK (reference IS NULL OR length(reference) <= 100),
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, entry_number, fiscal_year),
      UNIQUE (tenant_id, id)
    );

    CREATE TABLE inventory.stock_entry_lines (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      entry_id uuid NOT NULL,
      line_number integer NOT NULL CHECK (line_number > 0),
      item_id uuid NOT NULL,
      warehouse_id uuid NOT NULL,
      quantity numeric(20,6) NOT NULL CHECK (quantity <> 0),
      unit_cost numeric(20,6) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
      description text,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (entry_id, line_number),
      FOREIGN KEY (tenant_id, entry_id)
        REFERENCES inventory.stock_entries(tenant_id, id),
      FOREIGN KEY (tenant_id, item_id)
        REFERENCES inventory.items(tenant_id, id),
      FOREIGN KEY (tenant_id, warehouse_id)
        REFERENCES inventory.warehouses(tenant_id, id)
    );

    CREATE TABLE inventory.stock_balances (
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      item_id uuid NOT NULL,
      warehouse_id uuid NOT NULL,
      quantity numeric(20,6) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id, item_id, warehouse_id),
      FOREIGN KEY (tenant_id, item_id)
        REFERENCES inventory.items(tenant_id, id),
      FOREIGN KEY (tenant_id, warehouse_id)
        REFERENCES inventory.warehouses(tenant_id, id)
    );

    CREATE INDEX stock_entries_tenant_date_idx
      ON inventory.stock_entries (tenant_id, business_date DESC, entry_number DESC);
    CREATE INDEX stock_entry_lines_entry_idx
      ON inventory.stock_entry_lines (tenant_id, entry_id, line_number);
    CREATE INDEX stock_entry_lines_item_idx
      ON inventory.stock_entry_lines (tenant_id, item_id, warehouse_id);

    ALTER TABLE inventory.warehouses ENABLE ROW LEVEL SECURITY;
    ALTER TABLE inventory.items ENABLE ROW LEVEL SECURITY;
    ALTER TABLE inventory.numbering_series ENABLE ROW LEVEL SECURITY;
    ALTER TABLE inventory.stock_entries ENABLE ROW LEVEL SECURITY;
    ALTER TABLE inventory.stock_entry_lines ENABLE ROW LEVEL SECURITY;
    ALTER TABLE inventory.stock_balances ENABLE ROW LEVEL SECURITY;

    CREATE POLICY tenant_isolation ON inventory.warehouses
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON inventory.items
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON inventory.numbering_series
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON inventory.stock_entries
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON inventory.stock_entry_lines
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON inventory.stock_balances
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));

    CREATE FUNCTION inventory.warehouse_json(p_tenant_id uuid, p_warehouse_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, inventory
    AS $$
      SELECT jsonb_build_object(
        'id', w.id,
        'code', w.code,
        'name', w.name,
        'isActive', w.is_active,
        'createdAt', to_char(w.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      )
      FROM inventory.warehouses w
      WHERE w.tenant_id = p_tenant_id AND w.id = p_warehouse_id;
    $$;

    CREATE FUNCTION inventory.item_json(p_tenant_id uuid, p_item_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, inventory
    AS $$
      SELECT jsonb_build_object(
        'id', i.id,
        'sku', i.sku,
        'name', i.name,
        'unit', i.unit,
        'isActive', i.is_active,
        'createdAt', to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      )
      FROM inventory.items i
      WHERE i.tenant_id = p_tenant_id AND i.id = p_item_id;
    $$;

    CREATE FUNCTION inventory.entry_json(p_tenant_id uuid, p_entry_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, inventory
    AS $$
      SELECT jsonb_build_object(
        'id', e.id,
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

    CREATE FUNCTION inventory.create_warehouse(
      p_warehouse_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_code text,
      p_name text,
      p_audit_event_id uuid,
      p_correlation_id uuid,
      p_request_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, inventory, audit, events
    AS $$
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

      BEGIN
        INSERT INTO inventory.warehouses (id, tenant_id, code, name, created_by)
        VALUES (p_warehouse_id, p_tenant_id, p_code, p_name, p_actor_id);
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'WAREHOUSE_EXISTS';
      END;

      PERFORM audit.append_event(
        p_audit_event_id,
        p_tenant_id,
        p_actor_id,
        'inventory.warehouse.created',
        'warehouse',
        p_warehouse_id,
        NULL,
        inventory.warehouse_json(p_tenant_id, p_warehouse_id),
        'Warehouse created',
        p_correlation_id,
        p_request_id
      );

      RETURN inventory.warehouse_json(p_tenant_id, p_warehouse_id);
    END;
    $$;

    CREATE FUNCTION inventory.create_item(
      p_item_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_sku text,
      p_name text,
      p_unit text,
      p_audit_event_id uuid,
      p_correlation_id uuid,
      p_request_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, inventory, audit, events
    AS $$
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

      BEGIN
        INSERT INTO inventory.items (id, tenant_id, sku, name, unit, created_by)
        VALUES (p_item_id, p_tenant_id, p_sku, p_name, p_unit, p_actor_id);
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ITEM_EXISTS';
      END;

      PERFORM audit.append_event(
        p_audit_event_id,
        p_tenant_id,
        p_actor_id,
        'inventory.item.created',
        'item',
        p_item_id,
        NULL,
        inventory.item_json(p_tenant_id, p_item_id),
        'Item created',
        p_correlation_id,
        p_request_id
      );

      RETURN inventory.item_json(p_tenant_id, p_item_id);
    END;
    $$;

    CREATE FUNCTION inventory.post_stock_entry(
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
      v_line_count integer;
      v_delta record;
      v_balance numeric(20,6);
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

      SELECT count(*) INTO v_line_count
      FROM jsonb_to_recordset(p_lines)
        AS x(item_id uuid, warehouse_id uuid, to_warehouse_id uuid,
             quantity numeric, unit_cost numeric, description text);

      IF v_line_count < 1 OR v_line_count > 100 THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_STOCK_LINES';
      END IF;

      IF EXISTS (
        SELECT 1 FROM jsonb_to_recordset(p_lines)
          AS x(item_id uuid, warehouse_id uuid, to_warehouse_id uuid,
               quantity numeric, unit_cost numeric, description text)
        WHERE x.quantity <= 0 OR x.unit_cost < 0
          OR x.item_id IS NULL OR x.warehouse_id IS NULL
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_STOCK_LINES';
      END IF;

      IF p_entry_type = 'transfer' AND EXISTS (
        SELECT 1 FROM jsonb_to_recordset(p_lines)
          AS x(item_id uuid, warehouse_id uuid, to_warehouse_id uuid,
               quantity numeric, unit_cost numeric, description text)
        WHERE x.to_warehouse_id IS NULL OR x.to_warehouse_id = x.warehouse_id
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_STOCK_LINES';
      END IF;

      IF p_entry_type <> 'transfer' AND EXISTS (
        SELECT 1 FROM jsonb_to_recordset(p_lines)
          AS x(item_id uuid, warehouse_id uuid, to_warehouse_id uuid,
               quantity numeric, unit_cost numeric, description text)
        WHERE x.to_warehouse_id IS NOT NULL
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_STOCK_LINES';
      END IF;

      IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_lines)
          AS x(item_id uuid, warehouse_id uuid, to_warehouse_id uuid,
               quantity numeric, unit_cost numeric, description text)
        LEFT JOIN inventory.items i
          ON i.tenant_id = p_tenant_id AND i.id = x.item_id
        WHERE i.id IS NULL OR i.is_active = false
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_ITEM';
      END IF;

      IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_lines)
          AS x(item_id uuid, warehouse_id uuid, to_warehouse_id uuid,
               quantity numeric, unit_cost numeric, description text)
        LEFT JOIN inventory.warehouses w
          ON w.tenant_id = p_tenant_id AND w.id = x.warehouse_id
        WHERE w.id IS NULL OR w.is_active = false
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_WAREHOUSE';
      END IF;

      IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_lines)
          AS x(item_id uuid, warehouse_id uuid, to_warehouse_id uuid,
               quantity numeric, unit_cost numeric, description text)
        LEFT JOIN inventory.warehouses w
          ON w.tenant_id = p_tenant_id AND w.id = x.to_warehouse_id
        WHERE x.to_warehouse_id IS NOT NULL AND (w.id IS NULL OR w.is_active = false)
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
        SELECT x.*, row_number() OVER () AS rn
        FROM jsonb_to_recordset(p_lines)
          AS x(item_id uuid, warehouse_id uuid, to_warehouse_id uuid,
               quantity numeric, unit_cost numeric, description text)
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

      PERFORM audit.append_event(
        p_audit_event_id,
        p_tenant_id,
        p_actor_id,
        'inventory.stock.posted',
        'stock_entry',
        p_entry_id,
        NULL,
        inventory.entry_json(p_tenant_id, p_entry_id),
        p_description,
        p_correlation_id,
        p_request_id
      );

      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'inventory.stock.posted', 1, 'stock_entry', p_entry_id,
        inventory.entry_json(p_tenant_id, p_entry_id), clock_timestamp(),
        p_correlation_id, p_request_id
      );

      v_response := jsonb_build_object(
        'entry', inventory.entry_json(p_tenant_id, p_entry_id),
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

    REVOKE ALL ON SCHEMA inventory FROM PUBLIC;
    REVOKE ALL ON ALL TABLES IN SCHEMA inventory FROM PUBLIC;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA inventory FROM PUBLIC;

    GRANT USAGE ON SCHEMA inventory TO erp_app;
    GRANT SELECT ON inventory.warehouses, inventory.items,
      inventory.stock_entries, inventory.stock_entry_lines,
      inventory.stock_balances TO erp_app;
    GRANT EXECUTE ON FUNCTION inventory.create_warehouse(uuid, uuid, uuid, text, text, uuid, uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION inventory.create_item(uuid, uuid, uuid, text, text, text, uuid, uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION inventory.post_stock_entry(uuid, uuid, uuid, uuid, uuid, text, text, date, text, text, text, jsonb, uuid, uuid) TO erp_app;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    DROP SCHEMA IF EXISTS inventory CASCADE;
  `);
}
