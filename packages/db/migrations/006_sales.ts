import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    CREATE SCHEMA sales;

    CREATE TABLE sales.customers (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      code text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'),
      name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
      email text,
      payment_terms_days integer NOT NULL DEFAULT 30 CHECK (payment_terms_days BETWEEN 0 AND 365),
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      created_by uuid NOT NULL,
      version integer NOT NULL DEFAULT 1,
      UNIQUE (tenant_id, code),
      UNIQUE (tenant_id, id)
    );

    CREATE TABLE sales.numbering_series (
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      series text NOT NULL,
      fiscal_year integer NOT NULL,
      next_number bigint NOT NULL CHECK (next_number > 0),
      PRIMARY KEY (tenant_id, series, fiscal_year)
    );

    CREATE TABLE sales.sales_orders (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      order_number bigint NOT NULL CHECK (order_number > 0),
      fiscal_year integer NOT NULL,
      business_date date NOT NULL,
      expected_date date,
      customer_id uuid NOT NULL,
      currency character(3) NOT NULL,
      status text NOT NULL CHECK (status IN ('draft', 'approved', 'partially_shipped', 'shipped', 'cancelled')),
      description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 500),
      total_amount numeric(20,6) NOT NULL CHECK (total_amount >= 0),
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      approved_by uuid,
      approved_at timestamptz,
      cancelled_by uuid,
      cancelled_at timestamptz,
      cancel_reason text,
      version integer NOT NULL DEFAULT 1,
      CHECK (expected_date IS NULL OR expected_date >= business_date),
      UNIQUE (tenant_id, order_number, fiscal_year),
      UNIQUE (tenant_id, id),
      FOREIGN KEY (tenant_id, customer_id)
        REFERENCES sales.customers(tenant_id, id)
    );

    CREATE TABLE sales.sales_order_lines (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      order_id uuid NOT NULL,
      line_number integer NOT NULL CHECK (line_number > 0),
      item_id uuid,
      description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 500),
      quantity numeric(20,6) NOT NULL CHECK (quantity > 0),
      unit_price numeric(20,6) NOT NULL CHECK (unit_price >= 0),
      shipped_quantity numeric(20,6) NOT NULL DEFAULT 0
        CHECK (shipped_quantity >= 0 AND shipped_quantity <= quantity),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (order_id, line_number),
      UNIQUE (tenant_id, id),
      FOREIGN KEY (tenant_id, order_id)
        REFERENCES sales.sales_orders(tenant_id, id)
    );

    CREATE TABLE sales.shipments (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      shipment_number bigint NOT NULL CHECK (shipment_number > 0),
      fiscal_year integer NOT NULL,
      order_id uuid NOT NULL,
      business_date date NOT NULL,
      notes text,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, shipment_number, fiscal_year),
      UNIQUE (tenant_id, id),
      FOREIGN KEY (tenant_id, order_id)
        REFERENCES sales.sales_orders(tenant_id, id)
    );

    CREATE TABLE sales.shipment_lines (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      shipment_id uuid NOT NULL,
      line_number integer NOT NULL CHECK (line_number > 0),
      order_line_id uuid NOT NULL,
      item_id uuid,
      description text NOT NULL,
      quantity numeric(20,6) NOT NULL CHECK (quantity > 0),
      unit_price numeric(20,6) NOT NULL CHECK (unit_price >= 0),
      warehouse_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (shipment_id, line_number),
      FOREIGN KEY (tenant_id, shipment_id)
        REFERENCES sales.shipments(tenant_id, id),
      FOREIGN KEY (tenant_id, order_line_id)
        REFERENCES sales.sales_order_lines(tenant_id, id)
    );

    CREATE INDEX sales_orders_tenant_date_idx
      ON sales.sales_orders (tenant_id, business_date DESC, order_number DESC);
    CREATE INDEX sales_order_lines_order_idx
      ON sales.sales_order_lines (tenant_id, order_id, line_number);
    CREATE INDEX shipments_tenant_date_idx
      ON sales.shipments (tenant_id, business_date DESC, shipment_number DESC);
    CREATE INDEX shipment_lines_shipment_idx
      ON sales.shipment_lines (tenant_id, shipment_id, line_number);

    ALTER TABLE sales.customers ENABLE ROW LEVEL SECURITY;
    ALTER TABLE sales.numbering_series ENABLE ROW LEVEL SECURITY;
    ALTER TABLE sales.sales_orders ENABLE ROW LEVEL SECURITY;
    ALTER TABLE sales.sales_order_lines ENABLE ROW LEVEL SECURITY;
    ALTER TABLE sales.shipments ENABLE ROW LEVEL SECURITY;
    ALTER TABLE sales.shipment_lines ENABLE ROW LEVEL SECURITY;

    CREATE POLICY tenant_isolation ON sales.customers
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON sales.numbering_series
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON sales.sales_orders
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON sales.sales_order_lines
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON sales.shipments
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON sales.shipment_lines
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));

    CREATE FUNCTION sales.customer_json(p_tenant_id uuid, p_customer_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, sales
    AS $$
      SELECT jsonb_build_object(
        'id', c.id,
        'code', c.code,
        'name', c.name,
        'email', c.email,
        'paymentTermsDays', c.payment_terms_days,
        'isActive', c.is_active,
        'createdAt', to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      )
      FROM sales.customers c
      WHERE c.tenant_id = p_tenant_id AND c.id = p_customer_id;
    $$;

    CREATE FUNCTION sales.order_json(p_tenant_id uuid, p_order_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, sales
    AS $$
      SELECT jsonb_build_object(
        'id', o.id,
        'orderNumber', o.order_number,
        'fiscalYear', o.fiscal_year,
        'businessDate', o.business_date::text,
        'expectedDate', o.expected_date::text,
        'customerId', o.customer_id,
        'currency', trim(o.currency),
        'status', o.status,
        'description', o.description,
        'totalAmount', o.total_amount::text,
        'createdBy', o.created_by,
        'createdAt', to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'approvedBy', o.approved_by,
        'approvedAt', CASE WHEN o.approved_at IS NULL THEN NULL ELSE
          to_char(o.approved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END,
        'cancelledBy', o.cancelled_by,
        'cancelledAt', CASE WHEN o.cancelled_at IS NULL THEN NULL ELSE
          to_char(o.cancelled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END,
        'cancelReason', o.cancel_reason,
        'lines', COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id', l.id,
              'lineNumber', l.line_number,
              'itemId', l.item_id,
              'description', l.description,
              'quantity', l.quantity::text,
              'unitPrice', l.unit_price::text,
              'lineTotal', round(l.quantity * l.unit_price, 6)::text,
              'shippedQuantity', l.shipped_quantity::text,
              'remainingQuantity', (l.quantity - l.shipped_quantity)::text
            ) ORDER BY l.line_number
          ) FILTER (WHERE l.id IS NOT NULL),
          '[]'::jsonb
        )
      )
      FROM sales.sales_orders o
      LEFT JOIN sales.sales_order_lines l
        ON l.tenant_id = o.tenant_id AND l.order_id = o.id
      WHERE o.tenant_id = p_tenant_id AND o.id = p_order_id
      GROUP BY o.id;
    $$;

    CREATE FUNCTION sales.shipment_json(p_tenant_id uuid, p_shipment_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, sales
    AS $$
      SELECT jsonb_build_object(
        'id', s.id,
        'shipmentNumber', s.shipment_number,
        'fiscalYear', s.fiscal_year,
        'orderId', s.order_id,
        'businessDate', s.business_date::text,
        'notes', s.notes,
        'createdBy', s.created_by,
        'createdAt', to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'lines', COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id', l.id,
              'lineNumber', l.line_number,
              'orderLineId', l.order_line_id,
              'itemId', l.item_id,
              'description', l.description,
              'quantity', l.quantity::text,
              'unitPrice', l.unit_price::text,
              'warehouseId', l.warehouse_id
            ) ORDER BY l.line_number
          ) FILTER (WHERE l.id IS NOT NULL),
          '[]'::jsonb
        )
      )
      FROM sales.shipments s
      LEFT JOIN sales.shipment_lines l
        ON l.tenant_id = s.tenant_id AND l.shipment_id = s.id
      WHERE s.tenant_id = p_tenant_id AND s.id = p_shipment_id
      GROUP BY s.id;
    $$;

    CREATE FUNCTION sales.create_customer(
      p_customer_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_code text,
      p_name text,
      p_email text,
      p_payment_terms_days integer,
      p_audit_event_id uuid,
      p_correlation_id uuid,
      p_request_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, sales, audit, events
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
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SALES_WRITE_FORBIDDEN';
      END IF;

      BEGIN
        INSERT INTO sales.customers (
          id, tenant_id, code, name, email, payment_terms_days, created_by
        ) VALUES (
          p_customer_id, p_tenant_id, p_code, p_name, p_email, p_payment_terms_days, p_actor_id
        );
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CUSTOMER_EXISTS';
      END;

      PERFORM audit.append_event(
        p_audit_event_id, p_tenant_id, p_actor_id,
        'sales.customer.created', 'customer', p_customer_id,
        NULL, sales.customer_json(p_tenant_id, p_customer_id),
        'Customer created', p_correlation_id, p_request_id
      );

      RETURN sales.customer_json(p_tenant_id, p_customer_id);
    END;
    $$;

    CREATE FUNCTION sales.create_sales_order(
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
      v_line_count integer;
      v_total numeric(20,6);
      v_fiscal_year integer;
      v_order_number bigint;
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

      SELECT count(*) INTO v_line_count
      FROM jsonb_to_recordset(p_lines)
        AS x(item_id uuid, description text, quantity numeric, unit_price numeric);
      IF v_line_count < 1 OR v_line_count > 100 THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_SALES_ORDER_LINES';
      END IF;
      IF EXISTS (
        SELECT 1 FROM jsonb_to_recordset(p_lines)
          AS x(item_id uuid, description text, quantity numeric, unit_price numeric)
        WHERE x.quantity <= 0 OR x.unit_price < 0
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_SALES_ORDER_LINES';
      END IF;

      SELECT COALESCE(sum(round(x.quantity * x.unit_price, 6)), 0)
      INTO v_total
      FROM jsonb_to_recordset(p_lines)
        AS x(item_id uuid, description text, quantity numeric, unit_price numeric);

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
             (row_number() OVER (ORDER BY input.rn))::integer,
             input.item_id, input.description, input.quantity, input.unit_price
      FROM (
        SELECT x.*, row_number() OVER () AS rn
        FROM jsonb_to_recordset(p_lines)
          AS x(item_id uuid, description text, quantity numeric, unit_price numeric)
      ) AS input;

      PERFORM audit.append_event(
        p_audit_event_id, p_tenant_id, p_actor_id,
        'sales.sales_order.created', 'sales_order', p_order_id,
        NULL, sales.order_json(p_tenant_id, p_order_id),
        p_description, p_correlation_id, p_request_id
      );
      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'sales.sales_order.created', 1,
        'sales_order', p_order_id, sales.order_json(p_tenant_id, p_order_id),
        clock_timestamp(), p_correlation_id, p_request_id
      );

      v_response := jsonb_build_object(
        'order', sales.order_json(p_tenant_id, p_order_id),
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

    CREATE FUNCTION sales.approve_sales_order(
      p_order_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_audit_event_id uuid,
      p_outbox_event_id uuid,
      p_correlation_id uuid,
      p_request_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, sales, audit, events
    AS $$
    DECLARE
      v_order sales.sales_orders%ROWTYPE;
      v_before jsonb;
      v_after jsonb;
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

      SELECT * INTO v_order FROM sales.sales_orders
      WHERE tenant_id = p_tenant_id AND id = p_order_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SALES_ORDER_NOT_FOUND';
      END IF;
      IF v_order.status <> 'draft' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SALES_ORDER_NOT_DRAFT';
      END IF;

      v_before := sales.order_json(p_tenant_id, p_order_id);
      UPDATE sales.sales_orders
      SET status = 'approved', approved_by = p_actor_id, approved_at = clock_timestamp(),
          version = version + 1
      WHERE tenant_id = p_tenant_id AND id = p_order_id;
      v_after := sales.order_json(p_tenant_id, p_order_id);

      PERFORM audit.append_event(
        p_audit_event_id, p_tenant_id, p_actor_id,
        'sales.sales_order.approved', 'sales_order', p_order_id,
        v_before, v_after, 'Sales order approved', p_correlation_id, p_request_id
      );
      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'sales.sales_order.approved', 1,
        'sales_order', p_order_id, v_after, clock_timestamp(), p_correlation_id, p_request_id
      );
      RETURN v_after;
    END;
    $$;

    CREATE FUNCTION sales.cancel_sales_order(
      p_order_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_reason text,
      p_audit_event_id uuid,
      p_outbox_event_id uuid,
      p_correlation_id uuid,
      p_request_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, sales, audit, events
    AS $$
    DECLARE
      v_order sales.sales_orders%ROWTYPE;
      v_before jsonb;
      v_after jsonb;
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

      SELECT * INTO v_order FROM sales.sales_orders
      WHERE tenant_id = p_tenant_id AND id = p_order_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SALES_ORDER_NOT_FOUND';
      END IF;
      IF v_order.status NOT IN ('draft', 'approved') THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SALES_ORDER_NOT_CANCELLABLE';
      END IF;

      v_before := sales.order_json(p_tenant_id, p_order_id);
      UPDATE sales.sales_orders
      SET status = 'cancelled', cancelled_by = p_actor_id, cancelled_at = clock_timestamp(),
          cancel_reason = p_reason, version = version + 1
      WHERE tenant_id = p_tenant_id AND id = p_order_id;
      v_after := sales.order_json(p_tenant_id, p_order_id);

      PERFORM audit.append_event(
        p_audit_event_id, p_tenant_id, p_actor_id,
        'sales.sales_order.cancelled', 'sales_order', p_order_id,
        v_before, v_after, p_reason, p_correlation_id, p_request_id
      );
      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'sales.sales_order.cancelled', 1,
        'sales_order', p_order_id, v_after, clock_timestamp(), p_correlation_id, p_request_id
      );
      RETURN v_after;
    END;
    $$;

    CREATE FUNCTION sales.ship_sales_order(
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
      v_line_count integer;
      v_distinct_count integer;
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

      SELECT count(*), count(DISTINCT order_line_id)
      INTO v_line_count, v_distinct_count
      FROM jsonb_to_recordset(p_lines)
        AS x(order_line_id uuid, quantity numeric, warehouse_id uuid);
      IF v_line_count < 1 OR v_line_count > 100 OR v_line_count <> v_distinct_count THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_SHIPMENT_LINES';
      END IF;
      IF EXISTS (
        SELECT 1 FROM jsonb_to_recordset(p_lines)
          AS x(order_line_id uuid, quantity numeric, warehouse_id uuid)
        WHERE x.quantity <= 0
      ) THEN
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
        SELECT x.order_line_id, x.quantity, x.warehouse_id
        FROM jsonb_to_recordset(p_lines)
          AS x(order_line_id uuid, quantity numeric, warehouse_id uuid)
        LEFT JOIN sales.sales_order_lines l
          ON l.tenant_id = p_tenant_id AND l.order_id = p_order_id AND l.id = x.order_line_id
        ORDER BY l.line_number NULLS LAST, x.order_line_id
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

    REVOKE ALL ON SCHEMA sales FROM PUBLIC;
    REVOKE ALL ON ALL TABLES IN SCHEMA sales FROM PUBLIC;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA sales FROM PUBLIC;

    GRANT USAGE ON SCHEMA sales TO erp_app;
    GRANT SELECT ON sales.customers, sales.sales_orders, sales.sales_order_lines,
      sales.shipments, sales.shipment_lines TO erp_app;
    GRANT EXECUTE ON FUNCTION sales.create_customer(uuid, uuid, uuid, text, text, text, integer, uuid, uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION sales.create_sales_order(uuid, uuid, uuid, uuid, uuid, text, text, date, date, uuid, character, text, jsonb, uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION sales.approve_sales_order(uuid, uuid, uuid, uuid, uuid, uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION sales.cancel_sales_order(uuid, uuid, uuid, text, uuid, uuid, uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION sales.ship_sales_order(uuid, uuid, uuid, uuid, uuid, uuid, text, text, date, text, jsonb, uuid, uuid) TO erp_app;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    DROP SCHEMA IF EXISTS sales CASCADE;
  `);
}
