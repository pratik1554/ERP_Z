import type { MigrationBuilder } from 'node-pg-migrate';

// Manufacturing slice: versioned BOMs and production orders. Starting an order
// issues components from inventory into work-in-progress (1210); completing it
// receipts finished goods at the consumed WIP value (scrap share written off to
// purchase price variance 5200). Stock balances always move with the ledger.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    CREATE SCHEMA manufacturing;
    REVOKE ALL ON SCHEMA manufacturing FROM PUBLIC;
    GRANT USAGE ON SCHEMA manufacturing TO erp_app;

    INSERT INTO finance.accounts (id, tenant_id, code, name, type)
    SELECT gen_random_uuid(), t.id, '1210', 'Work in progress', 'asset'
    FROM platform.tenants t
    ON CONFLICT (tenant_id, code) DO NOTHING;

    CREATE TABLE manufacturing.numbering_series (
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      series text NOT NULL,
      fiscal_year integer NOT NULL,
      next_number bigint NOT NULL CHECK (next_number > 0),
      PRIMARY KEY (tenant_id, series, fiscal_year)
    );

    CREATE TABLE manufacturing.bom_headers (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      finished_item_id uuid NOT NULL,
      output_quantity numeric(20,6) NOT NULL CHECK (output_quantity > 0),
      version_no integer NOT NULL CHECK (version_no > 0),
      is_active boolean NOT NULL DEFAULT true,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      version integer NOT NULL DEFAULT 1,
      UNIQUE (tenant_id, id),
      UNIQUE (tenant_id, finished_item_id, version_no),
      FOREIGN KEY (tenant_id, finished_item_id) REFERENCES inventory.items(tenant_id, id)
    );

    CREATE TABLE manufacturing.bom_lines (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      bom_id uuid NOT NULL,
      line_number integer NOT NULL CHECK (line_number > 0),
      component_item_id uuid NOT NULL,
      quantity numeric(20,6) NOT NULL CHECK (quantity > 0),
      warehouse_id uuid,
      UNIQUE (bom_id, line_number),
      UNIQUE (tenant_id, id),
      FOREIGN KEY (tenant_id, bom_id) REFERENCES manufacturing.bom_headers(tenant_id, id),
      FOREIGN KEY (tenant_id, component_item_id) REFERENCES inventory.items(tenant_id, id),
      FOREIGN KEY (tenant_id, warehouse_id) REFERENCES inventory.warehouses(tenant_id, id)
    );

    CREATE TABLE manufacturing.production_orders (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      order_number bigint NOT NULL CHECK (order_number > 0),
      fiscal_year integer NOT NULL,
      bom_id uuid NOT NULL,
      finished_item_id uuid NOT NULL,
      quantity numeric(20,6) NOT NULL CHECK (quantity > 0),
      warehouse_id uuid NOT NULL,
      planned_date date NOT NULL,
      started_on date,
      completed_on date,
      good_quantity numeric(20,6) CHECK (good_quantity IS NULL OR good_quantity > 0),
      scrap_quantity numeric(20,6) CHECK (scrap_quantity IS NULL OR scrap_quantity >= 0),
      status text NOT NULL DEFAULT 'planned'
        CHECK (status IN ('planned', 'in_progress', 'completed', 'cancelled')),
      wip_value numeric(20,6) NOT NULL DEFAULT 0 CHECK (wip_value >= 0),
      issue_entry_id uuid,
      complete_entry_id uuid,
      journal_issue_id uuid,
      journal_complete_id uuid,
      cancel_reason text,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      version integer NOT NULL DEFAULT 1,
      UNIQUE (tenant_id, order_number, fiscal_year),
      UNIQUE (tenant_id, id),
      FOREIGN KEY (tenant_id, bom_id) REFERENCES manufacturing.bom_headers(tenant_id, id),
      FOREIGN KEY (tenant_id, finished_item_id) REFERENCES inventory.items(tenant_id, id),
      FOREIGN KEY (tenant_id, warehouse_id) REFERENCES inventory.warehouses(tenant_id, id),
      FOREIGN KEY (tenant_id, issue_entry_id) REFERENCES inventory.stock_entries(tenant_id, id),
      FOREIGN KEY (tenant_id, complete_entry_id) REFERENCES inventory.stock_entries(tenant_id, id),
      FOREIGN KEY (tenant_id, journal_issue_id) REFERENCES finance.journal_entries(tenant_id, id),
      FOREIGN KEY (tenant_id, journal_complete_id) REFERENCES finance.journal_entries(tenant_id, id),
      CHECK (completed_on IS NULL OR started_on IS NOT NULL)
    );
    CREATE INDEX production_orders_tenant_date_idx
      ON manufacturing.production_orders (tenant_id, planned_date DESC, order_number DESC);
    CREATE INDEX bom_lines_bom_idx ON manufacturing.bom_lines (tenant_id, bom_id, line_number);
    CREATE UNIQUE INDEX bom_headers_one_active_idx
      ON manufacturing.bom_headers (tenant_id, finished_item_id) WHERE is_active;

    ALTER TABLE manufacturing.numbering_series ENABLE ROW LEVEL SECURITY;
    ALTER TABLE manufacturing.bom_headers ENABLE ROW LEVEL SECURITY;
    ALTER TABLE manufacturing.bom_lines ENABLE ROW LEVEL SECURITY;
    ALTER TABLE manufacturing.production_orders ENABLE ROW LEVEL SECURITY;
    CREATE POLICY tenant_isolation ON manufacturing.numbering_series
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON manufacturing.bom_headers
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON manufacturing.bom_lines
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON manufacturing.production_orders
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    GRANT SELECT ON manufacturing.numbering_series, manufacturing.bom_headers,
      manufacturing.bom_lines, manufacturing.production_orders TO erp_app;
  `);

  pgm.sql(String.raw`
    CREATE FUNCTION manufacturing.bom_json(p_tenant uuid, p_bom uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, manufacturing, inventory AS $$
      SELECT jsonb_build_object(
        'id', b.id, 'finishedItemId', b.finished_item_id, 'finishedSku', fi.sku,
        'finishedName', fi.name, 'outputQuantity', b.output_quantity::text,
        'versionNo', b.version_no, 'isActive', b.is_active, 'version', b.version,
        'createdAt', to_char(b.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id', l.id, 'lineNumber', l.line_number, 'componentItemId', l.component_item_id,
          'componentSku', ci.sku, 'componentName', ci.name, 'quantity', l.quantity::text,
          'warehouseId', l.warehouse_id) ORDER BY l.line_number)
          FROM manufacturing.bom_lines l JOIN inventory.items ci
            ON ci.tenant_id = l.tenant_id AND ci.id = l.component_item_id
          WHERE l.tenant_id = b.tenant_id AND l.bom_id = b.id), '[]'::jsonb)
      ) FROM manufacturing.bom_headers b
      JOIN inventory.items fi ON fi.tenant_id = b.tenant_id AND fi.id = b.finished_item_id
      WHERE b.tenant_id = p_tenant AND b.id = p_bom;
    $$;

    CREATE FUNCTION manufacturing.create_bom(
      p_id uuid, p_tenant uuid, p_actor uuid, p_finished uuid, p_output numeric,
      p_lines jsonb, p_audit uuid, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, manufacturing, inventory, audit, events AS $$
    DECLARE v_version integer;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'MANUFACTURING_WRITE_FORBIDDEN'; END IF;
      IF p_output IS NULL OR p_output <= 0 OR p_output >= 1e14 OR p_output <> round(p_output,6)
        OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND 100
        THEN RAISE EXCEPTION 'INVALID_BOM_LINES'; END IF;
      -- Serialise version assignment per finished item.
      PERFORM 1 FROM inventory.items WHERE tenant_id=p_tenant AND id=p_finished AND is_active FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_BOM_LINES'; END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) x
        WHERE NOT EXISTS (SELECT 1 FROM inventory.items i WHERE i.tenant_id=p_tenant
          AND i.id = (x->>'componentItemId')::uuid AND i.is_active)
        OR x->>'componentItemId' = p_finished::text
        OR (x->>'quantity')::numeric IS NULL OR (x->>'quantity')::numeric <= 0
        OR (x->>'quantity')::numeric >= 1e14
        OR (x->>'quantity')::numeric <> round((x->>'quantity')::numeric,6)
        OR ((x->>'warehouseId') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM inventory.warehouses w
          WHERE w.tenant_id=p_tenant AND w.id = (x->>'warehouseId')::uuid AND w.is_active)))
        THEN RAISE EXCEPTION 'INVALID_BOM_LINES'; END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) x
        GROUP BY (x->>'componentItemId'), coalesce(x->>'warehouseId','') HAVING count(*) > 1)
        THEN RAISE EXCEPTION 'INVALID_BOM_LINES'; END IF;
      -- Only the newest version is active; older versions stay readable and
      -- can still be started by orders that were already planned against them.
      UPDATE manufacturing.bom_headers SET is_active=false, version=version+1
        WHERE tenant_id=p_tenant AND finished_item_id=p_finished AND is_active;
      SELECT coalesce(max(version_no),0) + 1 INTO v_version FROM manufacturing.bom_headers
        WHERE tenant_id=p_tenant AND finished_item_id=p_finished;
      INSERT INTO manufacturing.bom_headers(id,tenant_id,finished_item_id,output_quantity,version_no,created_by)
      VALUES(p_id,p_tenant,p_finished,p_output,v_version,p_actor);
      INSERT INTO manufacturing.bom_lines(id,tenant_id,bom_id,line_number,component_item_id,quantity,warehouse_id)
      SELECT gen_random_uuid(), p_tenant, p_id, ord::integer,
             (x->>'componentItemId')::uuid, (x->>'quantity')::numeric, NULLIF(x->>'warehouseId','')::uuid
      FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t(x, ord);
      PERFORM audit.append_event(p_audit,p_tenant,p_actor,'manufacturing.bom.created','bom',p_id,
        NULL,manufacturing.bom_json(p_tenant,p_id),'BOM created',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'manufacturing.bom.created',1,'bom',p_id,manufacturing.bom_json(p_tenant,p_id),clock_timestamp(),p_corr,p_req);
      RETURN manufacturing.bom_json(p_tenant,p_id);
    END;
    $$;

    CREATE FUNCTION manufacturing.order_json(p_tenant uuid, p_order uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, manufacturing, inventory AS $$
      SELECT jsonb_build_object(
        'id', o.id, 'orderNumber', o.order_number, 'fiscalYear', o.fiscal_year,
        'bomId', o.bom_id, 'finishedItemId', o.finished_item_id, 'finishedSku', fi.sku,
        'finishedName', fi.name, 'quantity', o.quantity::text, 'warehouseId', o.warehouse_id,
        'plannedDate', o.planned_date::text, 'startedOn', o.started_on::text,
        'completedOn', o.completed_on::text, 'goodQuantity', o.good_quantity::text,
        'scrapQuantity', o.scrap_quantity::text, 'status', o.status,
        'wipValue', o.wip_value::text, 'issueEntryId', o.issue_entry_id,
        'completeEntryId', o.complete_entry_id, 'journalIssueId', o.journal_issue_id,
        'journalCompleteId', o.journal_complete_id, 'cancelReason', o.cancel_reason,
        'createdBy', o.created_by, 'version', o.version,
        'createdAt', to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ) FROM manufacturing.production_orders o
      JOIN inventory.items fi ON fi.tenant_id = o.tenant_id AND fi.id = o.finished_item_id
      WHERE o.tenant_id = p_tenant AND o.id = p_order;
    $$;

    CREATE FUNCTION manufacturing.create_production_order(
      p_id uuid, p_tenant uuid, p_actor uuid, p_bom uuid, p_quantity numeric,
      p_warehouse uuid, p_planned date, p_audit uuid, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, manufacturing, inventory, audit, events AS $$
    DECLARE v_bom manufacturing.bom_headers%ROWTYPE; v_year integer; v_number bigint;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'MANUFACTURING_WRITE_FORBIDDEN'; END IF;
      SELECT * INTO v_bom FROM manufacturing.bom_headers
        WHERE tenant_id=p_tenant AND id=p_bom AND is_active FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'BOM_NOT_FOUND'; END IF;
      IF p_quantity IS NULL OR p_quantity <= 0 OR p_quantity >= 1e14 OR p_quantity <> round(p_quantity,6)
        OR p_planned IS NULL
        OR NOT EXISTS (SELECT 1 FROM inventory.warehouses WHERE tenant_id=p_tenant AND id=p_warehouse AND is_active)
        THEN RAISE EXCEPTION 'INVALID_PRODUCTION_ORDER'; END IF;
      IF NOT EXISTS (SELECT 1 FROM inventory.items WHERE tenant_id=p_tenant AND id=v_bom.finished_item_id AND is_active)
        THEN RAISE EXCEPTION 'INVALID_ITEM'; END IF;
      v_year := extract(year from p_planned)::integer;
      INSERT INTO manufacturing.numbering_series(tenant_id,series,fiscal_year,next_number)
      VALUES(p_tenant,'production_order',v_year,2)
      ON CONFLICT (tenant_id,series,fiscal_year) DO UPDATE SET next_number=manufacturing.numbering_series.next_number+1
      RETURNING next_number-1 INTO v_number;
      INSERT INTO manufacturing.production_orders(id,tenant_id,order_number,fiscal_year,bom_id,finished_item_id,quantity,warehouse_id,planned_date,created_by)
      VALUES(p_id,p_tenant,v_number,v_year,p_bom,v_bom.finished_item_id,p_quantity,p_warehouse,p_planned,p_actor);
      PERFORM audit.append_event(p_audit,p_tenant,p_actor,'manufacturing.order.created','production_order',p_id,
        NULL,manufacturing.order_json(p_tenant,p_id),'Production order created',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'manufacturing.order.created',1,'production_order',p_id,manufacturing.order_json(p_tenant,p_id),clock_timestamp(),p_corr,p_req);
      RETURN manufacturing.order_json(p_tenant,p_id);
    END;
    $$;
  `);

  // Issue components to WIP, receipt finished goods, cancel planned orders.
  pgm.sql(String.raw`
    CREATE FUNCTION manufacturing.start_production(
      p_tenant uuid, p_actor uuid, p_id uuid, p_date date, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, manufacturing, inventory, finance, audit, events, public AS $$
    DECLARE
      v manufacturing.production_orders%ROWTYPE;
      v_bom manufacturing.bom_headers%ROWTYPE;
      v_line manufacturing.bom_lines%ROWTYPE;
      v_bal inventory.stock_balances%ROWTYPE;
      v_key record; v_period text;
      v_wh uuid; v_needed numeric; v_value numeric; v_unit numeric; v_total numeric := 0;
      v_entry uuid := gen_random_uuid(); v_number bigint; v_journal uuid; v_after jsonb;
      v_inventory uuid; v_wip uuid; v_currency character(3);
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'MANUFACTURING_WRITE_FORBIDDEN'; END IF;
      SELECT * INTO v FROM manufacturing.production_orders WHERE tenant_id=p_tenant AND id=p_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTION_ORDER_NOT_FOUND'; END IF;
      IF v.status <> 'planned' THEN RAISE EXCEPTION 'PRODUCTION_NOT_PLANNED'; END IF;
      IF p_date IS NULL THEN RAISE EXCEPTION 'INVALID_PRODUCTION_ORDER'; END IF;
      IF NOT EXISTS (SELECT 1 FROM inventory.items WHERE tenant_id=p_tenant AND id=v.finished_item_id AND is_active)
        OR EXISTS (SELECT 1 FROM manufacturing.bom_lines l
          JOIN inventory.items i ON i.tenant_id=l.tenant_id AND i.id=l.component_item_id
          WHERE l.tenant_id=p_tenant AND l.bom_id=v.bom_id AND NOT i.is_active)
        THEN RAISE EXCEPTION 'INVALID_ITEM'; END IF;
      IF NOT EXISTS (SELECT 1 FROM inventory.warehouses WHERE tenant_id=p_tenant AND id=v.warehouse_id AND is_active)
        OR EXISTS (SELECT 1 FROM manufacturing.bom_lines l
          LEFT JOIN inventory.warehouses w ON w.tenant_id=p_tenant AND w.id=coalesce(l.warehouse_id, v.warehouse_id)
          WHERE l.tenant_id=p_tenant AND l.bom_id=v.bom_id AND (w.id IS NULL OR NOT w.is_active))
        THEN RAISE EXCEPTION 'INVALID_WAREHOUSE'; END IF;
      SELECT status INTO v_period FROM finance.fiscal_periods
        WHERE tenant_id=p_tenant AND p_date BETWEEN start_date AND end_date FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'PERIOD_NOT_FOUND'; END IF;
      IF v_period <> 'open' THEN RAISE EXCEPTION 'CLOSED_PERIOD'; END IF;
      SELECT * INTO v_bom FROM manufacturing.bom_headers WHERE tenant_id=p_tenant AND id=v.bom_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'BOM_NOT_FOUND'; END IF;
      IF NOT EXISTS (SELECT 1 FROM manufacturing.bom_lines WHERE tenant_id=p_tenant AND bom_id=v.bom_id)
        THEN RAISE EXCEPTION 'INVALID_BOM_LINES'; END IF;
      -- Lock component balances in a stable order so concurrent starts and
      -- stock entries cannot deadlock each other.
      FOR v_key IN
        SELECT DISTINCT l.component_item_id AS item_id, coalesce(l.warehouse_id, v.warehouse_id) AS warehouse_id
        FROM manufacturing.bom_lines l
        WHERE l.tenant_id=p_tenant AND l.bom_id=v.bom_id
        ORDER BY 1, 2
      LOOP
        SELECT * INTO v_bal FROM inventory.stock_balances
          WHERE tenant_id=p_tenant AND item_id=v_key.item_id AND warehouse_id=v_key.warehouse_id FOR UPDATE;
        IF NOT FOUND OR v_bal.stock_value IS NULL THEN RAISE EXCEPTION 'STOCK_OPENING_REQUIRED'; END IF;
        IF p_date < v_bal.last_movement_date THEN RAISE EXCEPTION 'STOCK_DATE_ORDER'; END IF;
      END LOOP;
      INSERT INTO inventory.numbering_series(tenant_id,series,fiscal_year,next_number)
      VALUES(p_tenant,'stock',extract(year from p_date)::integer,2)
      ON CONFLICT (tenant_id,series,fiscal_year) DO UPDATE SET next_number=inventory.numbering_series.next_number+1
      RETURNING next_number-1 INTO v_number;
      INSERT INTO inventory.stock_entries(id,tenant_id,entry_number,fiscal_year,business_date,entry_type,description,reference,created_by)
      VALUES(v_entry,p_tenant,v_number,extract(year from p_date)::integer,p_date,'issue',
        'Production issue for order ' || v.fiscal_year || '-' || v.order_number,
        'production:' || v.id, p_actor);
      FOR v_line IN SELECT * FROM manufacturing.bom_lines WHERE tenant_id=p_tenant AND bom_id=v.bom_id ORDER BY line_number LOOP
        v_wh := coalesce(v_line.warehouse_id, v.warehouse_id);
        v_needed := round(v_line.quantity * v.quantity / v_bom.output_quantity, 6);
        IF v_needed <= 0 THEN RAISE EXCEPTION 'INVALID_BOM_LINES'; END IF;
        SELECT * INTO v_bal FROM inventory.stock_balances
          WHERE tenant_id=p_tenant AND item_id=v_line.component_item_id AND warehouse_id=v_wh;
        IF NOT FOUND OR v_bal.stock_value IS NULL THEN RAISE EXCEPTION 'STOCK_OPENING_REQUIRED'; END IF;
        IF p_date < v_bal.last_movement_date THEN RAISE EXCEPTION 'STOCK_DATE_ORDER'; END IF;
        IF v_bal.quantity < v_needed THEN RAISE EXCEPTION 'INSUFFICIENT_COMPONENTS'; END IF;
        v_value := CASE WHEN v_bal.quantity = v_needed THEN v_bal.stock_value
          ELSE round(v_bal.stock_value::numeric(60,36) * v_needed / v_bal.quantity, 6) END;
        IF v_bal.quantity > v_needed
          AND (v_bal.stock_value - v_value) >= 1e14 * (v_bal.quantity - v_needed) THEN
          RAISE EXCEPTION 'STOCK_VALUE_RANGE';
        END IF;
        v_unit := round(v_value::numeric(60,36) / v_needed, 6);
        UPDATE inventory.stock_balances SET quantity = quantity - v_needed,
          stock_value = stock_value - v_value, last_movement_date = p_date, updated_at = now()
          WHERE tenant_id=p_tenant AND item_id=v_line.component_item_id AND warehouse_id=v_wh;
        INSERT INTO inventory.stock_entry_lines(id,tenant_id,entry_id,line_number,item_id,warehouse_id,quantity,unit_cost,description,line_value)
        VALUES(gen_random_uuid(),p_tenant,v_entry,v_line.line_number,v_line.component_item_id,v_wh,-v_needed,v_unit,'Production component',-v_value);
        v_total := v_total + v_value;
      END LOOP;
      IF v_total >= 1e14 THEN RAISE EXCEPTION 'STOCK_VALUE_RANGE'; END IF;
      IF v_total > 0 THEN
        SELECT id INTO v_inventory FROM finance.accounts WHERE tenant_id=p_tenant AND code='1200' AND type='asset' AND is_active;
        SELECT id INTO v_wip FROM finance.accounts WHERE tenant_id=p_tenant AND code='1210' AND type='asset' AND is_active;
        IF v_inventory IS NULL OR v_wip IS NULL THEN RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING'; END IF;
        SELECT base_currency INTO v_currency FROM platform.tenants WHERE id=p_tenant;
        v_journal := gen_random_uuid();
        PERFORM finance.post_journal(v_journal, gen_random_uuid(), gen_random_uuid(), p_tenant, p_actor,
          'manufacturing-issue:' || v.id::text, encode(public.digest('manufacturing-issue:' || v.id::text,'sha256'),'hex'),
          p_date, 'Production issue ' || v.fiscal_year || '-' || v.order_number, v_currency,
          jsonb_build_array(
            jsonb_build_object('account_id',v_wip,'debit',v_total::text,'credit','0','description','Components to WIP'),
            jsonb_build_object('account_id',v_inventory,'debit','0','credit',v_total::text,'description','Components issued from inventory')
          ), NULL, NULL, p_corr, p_req);
        UPDATE inventory.stock_entries SET journal_entry_id=v_journal WHERE tenant_id=p_tenant AND id=v_entry;
      END IF;
      UPDATE manufacturing.production_orders SET status='in_progress', started_on=p_date,
        wip_value=v_total, issue_entry_id=v_entry, journal_issue_id=v_journal, version=version+1
        WHERE tenant_id=p_tenant AND id=p_id;
      v_after := manufacturing.order_json(p_tenant,p_id);
      PERFORM audit.append_event(gen_random_uuid(),p_tenant,p_actor,'manufacturing.order.started','production_order',p_id,
        NULL,v_after,'Production started',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'manufacturing.order.started',1,'production_order',p_id,v_after,clock_timestamp(),p_corr,p_req);
      RETURN v_after;
    END;
    $$;

    CREATE FUNCTION manufacturing.complete_production(
      p_tenant uuid, p_actor uuid, p_id uuid, p_date date, p_good numeric, p_scrap numeric,
      p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, manufacturing, inventory, finance, audit, events, public AS $$
    DECLARE
      v manufacturing.production_orders%ROWTYPE;
      v_bal inventory.stock_balances%ROWTYPE;
      v_period text;
      v_finished numeric; v_variance numeric; v_total numeric;
      v_entry uuid := gen_random_uuid(); v_number bigint; v_journal uuid; v_after jsonb;
      v_inventory uuid; v_wip uuid; v_variance_acct uuid; v_currency character(3); v_lines jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'MANUFACTURING_WRITE_FORBIDDEN'; END IF;
      SELECT * INTO v FROM manufacturing.production_orders WHERE tenant_id=p_tenant AND id=p_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTION_ORDER_NOT_FOUND'; END IF;
      IF v.status <> 'in_progress' THEN RAISE EXCEPTION 'PRODUCTION_NOT_IN_PROGRESS'; END IF;
      -- The order is issued for its full quantity and completes once, so good
      -- plus scrap must account for every unit issued to WIP.
      IF p_good IS NULL OR p_good <= 0 OR p_good >= 1e14 OR p_good <> round(p_good,6)
        OR p_scrap IS NULL OR p_scrap < 0 OR p_scrap >= 1e14 OR p_scrap <> round(p_scrap,6)
        OR p_date IS NULL OR p_date < v.started_on
        OR p_good + p_scrap <> v.quantity THEN RAISE EXCEPTION 'INVALID_COMPLETION'; END IF;
      IF NOT EXISTS (SELECT 1 FROM inventory.items WHERE tenant_id=p_tenant AND id=v.finished_item_id AND is_active)
        THEN RAISE EXCEPTION 'INVALID_ITEM'; END IF;
      IF NOT EXISTS (SELECT 1 FROM inventory.warehouses WHERE tenant_id=p_tenant AND id=v.warehouse_id AND is_active)
        THEN RAISE EXCEPTION 'INVALID_WAREHOUSE'; END IF;
      SELECT status INTO v_period FROM finance.fiscal_periods
        WHERE tenant_id=p_tenant AND p_date BETWEEN start_date AND end_date FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'PERIOD_NOT_FOUND'; END IF;
      IF v_period <> 'open' THEN RAISE EXCEPTION 'CLOSED_PERIOD'; END IF;
      v_total := v.wip_value;
      IF v_total >= 1e14 THEN RAISE EXCEPTION 'STOCK_VALUE_RANGE'; END IF;
      v_finished := CASE WHEN p_scrap = 0 THEN v_total
        ELSE round(v_total::numeric(60,36) * p_good / (p_good + p_scrap), 6) END;
      v_variance := v_total - v_finished;
      SELECT * INTO v_bal FROM inventory.stock_balances
        WHERE tenant_id=p_tenant AND item_id=v.finished_item_id AND warehouse_id=v.warehouse_id FOR UPDATE;
      IF FOUND THEN
        IF v_bal.stock_value IS NULL THEN RAISE EXCEPTION 'STOCK_OPENING_REQUIRED'; END IF;
        IF p_date < v_bal.last_movement_date THEN RAISE EXCEPTION 'STOCK_DATE_ORDER'; END IF;
      END IF;
      INSERT INTO inventory.numbering_series(tenant_id,series,fiscal_year,next_number)
      VALUES(p_tenant,'stock',extract(year from p_date)::integer,2)
      ON CONFLICT (tenant_id,series,fiscal_year) DO UPDATE SET next_number=inventory.numbering_series.next_number+1
      RETURNING next_number-1 INTO v_number;
      IF v_total > 0 THEN
        SELECT id INTO v_inventory FROM finance.accounts WHERE tenant_id=p_tenant AND code='1200' AND type='asset' AND is_active;
        SELECT id INTO v_wip FROM finance.accounts WHERE tenant_id=p_tenant AND code='1210' AND type='asset' AND is_active;
        SELECT id INTO v_variance_acct FROM finance.accounts WHERE tenant_id=p_tenant AND code='5200' AND type='expense' AND is_active;
        IF v_inventory IS NULL OR v_wip IS NULL OR (v_variance > 0 AND v_variance_acct IS NULL) THEN RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING'; END IF;
        SELECT base_currency INTO v_currency FROM platform.tenants WHERE id=p_tenant;
        SELECT jsonb_agg(jsonb_build_object('account_id', a.id, 'debit', greatest(x.amount,0)::text,
          'credit', greatest(-x.amount,0)::text, 'description', 'Production completion ' || v.fiscal_year || '-' || v.order_number) ORDER BY x.code)
        INTO v_lines FROM (SELECT * FROM (VALUES
          ('1200', v_finished), ('5200', v_variance), ('1210', -v_total)) AS t(code, amount) WHERE amount <> 0) x
          JOIN finance.accounts a ON a.tenant_id=p_tenant AND a.code=x.code AND a.is_active;
        v_journal := gen_random_uuid();
        PERFORM finance.post_journal(v_journal, gen_random_uuid(), gen_random_uuid(), p_tenant, p_actor,
          'manufacturing-complete:' || v.id::text, encode(public.digest('manufacturing-complete:' || v.id::text,'sha256'),'hex'),
          p_date, 'Production completion ' || v.fiscal_year || '-' || v.order_number, v_currency,
          v_lines, NULL, NULL, p_corr, p_req);
      END IF;
      INSERT INTO inventory.stock_entries(id,tenant_id,entry_number,fiscal_year,business_date,entry_type,description,reference,created_by,journal_entry_id)
      VALUES(v_entry,p_tenant,v_number,extract(year from p_date)::integer,p_date,'receipt',
        'Finished goods from order ' || v.fiscal_year || '-' || v.order_number, 'production:' || v.id, p_actor, v_journal);
      INSERT INTO inventory.stock_entry_lines(id,tenant_id,entry_id,line_number,item_id,warehouse_id,quantity,unit_cost,description,line_value)
      VALUES(gen_random_uuid(),p_tenant,v_entry,1,v.finished_item_id,v.warehouse_id,p_good,
        CASE WHEN p_good > 0 THEN round(v_finished::numeric(60,36) / p_good, 6) ELSE 0 END,
        'Finished goods', v_finished);
      INSERT INTO inventory.stock_balances(tenant_id,item_id,warehouse_id,quantity,stock_value,last_movement_date,updated_at)
      VALUES(p_tenant,v.finished_item_id,v.warehouse_id,p_good,v_finished,p_date,now())
      ON CONFLICT (tenant_id,item_id,warehouse_id) DO UPDATE SET
        quantity = inventory.stock_balances.quantity + EXCLUDED.quantity,
        stock_value = coalesce(inventory.stock_balances.stock_value,0) + EXCLUDED.stock_value,
        last_movement_date = p_date, updated_at = now();
      IF EXISTS (
        SELECT 1 FROM inventory.stock_balances b
        WHERE b.tenant_id=p_tenant AND b.item_id=v.finished_item_id AND b.warehouse_id=v.warehouse_id
          AND b.quantity > 0 AND b.stock_value >= 1e14 * b.quantity
      ) THEN RAISE EXCEPTION 'STOCK_VALUE_RANGE'; END IF;
      UPDATE manufacturing.production_orders SET status='completed', completed_on=p_date,
        good_quantity=p_good, scrap_quantity=p_scrap, complete_entry_id=v_entry,
        journal_complete_id=v_journal, version=version+1
        WHERE tenant_id=p_tenant AND id=p_id;
      v_after := manufacturing.order_json(p_tenant,p_id);
      PERFORM audit.append_event(gen_random_uuid(),p_tenant,p_actor,'manufacturing.order.completed','production_order',p_id,
        NULL,v_after,'Production completed',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'manufacturing.order.completed',1,'production_order',p_id,v_after,clock_timestamp(),p_corr,p_req);
      RETURN v_after;
    END;
    $$;

    CREATE FUNCTION manufacturing.cancel_production(
      p_tenant uuid, p_actor uuid, p_id uuid, p_reason text, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, manufacturing, audit, events AS $$
    DECLARE v manufacturing.production_orders%ROWTYPE; v_after jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'MANUFACTURING_WRITE_FORBIDDEN'; END IF;
      SELECT * INTO v FROM manufacturing.production_orders WHERE tenant_id=p_tenant AND id=p_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTION_ORDER_NOT_FOUND'; END IF;
      IF v.status <> 'planned' THEN RAISE EXCEPTION 'PRODUCTION_NOT_CANCELLABLE'; END IF;
      IF p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 3 AND 500 THEN RAISE EXCEPTION 'INVALID_PRODUCTION_ORDER'; END IF;
      UPDATE manufacturing.production_orders SET status='cancelled', cancel_reason=trim(p_reason), version=version+1
        WHERE tenant_id=p_tenant AND id=p_id;
      v_after := manufacturing.order_json(p_tenant,p_id);
      PERFORM audit.append_event(gen_random_uuid(),p_tenant,p_actor,'manufacturing.order.cancelled','production_order',p_id,
        NULL,v_after,trim(p_reason),p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'manufacturing.order.cancelled',1,'production_order',p_id,v_after,clock_timestamp(),p_corr,p_req);
      RETURN v_after;
    END;
    $$;

    REVOKE ALL ON FUNCTION manufacturing.bom_json, manufacturing.order_json,
      manufacturing.create_bom, manufacturing.create_production_order,
      manufacturing.start_production, manufacturing.complete_production,
      manufacturing.cancel_production FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION manufacturing.create_bom, manufacturing.create_production_order,
      manufacturing.start_production, manufacturing.complete_production, manufacturing.cancel_production,
      manufacturing.bom_json, manufacturing.order_json TO erp_app;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    DROP SCHEMA manufacturing CASCADE;
    DELETE FROM finance.accounts WHERE code = '1210'
      AND NOT EXISTS (SELECT 1 FROM finance.journal_lines l WHERE l.account_id = finance.accounts.id);
  `);
}