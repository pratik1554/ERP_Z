import type { MigrationBuilder } from 'node-pg-migrate';

// Phase B — master data + maintenance.
//
// Adds profile/localization fields to masters and the tenant legal profile,
// plus audited, optimistic-concurrency maintenance functions (update with an
// expected version, and activate/deactivate). Posting account codes remain the
// standard chart; remapping them to a configurable table is a later sub-phase
// because it rewrites many committed posting functions.
export async function up(pgm: MigrationBuilder): Promise<void> {
  // Profile + localization columns and update tracking.
  pgm.sql(String.raw`
    ALTER TABLE platform.tenants
      ADD COLUMN legal_name text CHECK (legal_name IS NULL OR length(trim(legal_name)) BETWEEN 1 AND 200),
      ADD COLUMN tax_id text CHECK (tax_id IS NULL OR length(trim(tax_id)) BETWEEN 1 AND 20),
      ADD COLUMN phone text CHECK (phone IS NULL OR length(trim(phone)) BETWEEN 1 AND 30),
      ADD COLUMN email text CHECK (email IS NULL OR length(trim(email)) BETWEEN 1 AND 254),
      ADD COLUMN address_line1 text CHECK (address_line1 IS NULL OR length(trim(address_line1)) BETWEEN 1 AND 200),
      ADD COLUMN address_line2 text CHECK (address_line2 IS NULL OR length(trim(address_line2)) BETWEEN 1 AND 200),
      ADD COLUMN city text CHECK (city IS NULL OR length(trim(city)) BETWEEN 1 AND 100),
      ADD COLUMN state text CHECK (state IS NULL OR length(trim(state)) BETWEEN 1 AND 100),
      ADD COLUMN postal_code text CHECK (postal_code IS NULL OR length(trim(postal_code)) BETWEEN 1 AND 20),
      ADD COLUMN country text CHECK (country IS NULL OR length(country) = 2),
      ADD COLUMN version integer NOT NULL DEFAULT 1,
      ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN updated_by uuid;

    ALTER TABLE sales.customers
      ADD COLUMN tax_id text CHECK (tax_id IS NULL OR length(trim(tax_id)) BETWEEN 1 AND 20),
      ADD COLUMN phone text CHECK (phone IS NULL OR length(trim(phone)) BETWEEN 1 AND 30),
      ADD COLUMN address_line1 text CHECK (address_line1 IS NULL OR length(trim(address_line1)) BETWEEN 1 AND 200),
      ADD COLUMN address_line2 text CHECK (address_line2 IS NULL OR length(trim(address_line2)) BETWEEN 1 AND 200),
      ADD COLUMN city text CHECK (city IS NULL OR length(trim(city)) BETWEEN 1 AND 100),
      ADD COLUMN state text CHECK (state IS NULL OR length(trim(state)) BETWEEN 1 AND 100),
      ADD COLUMN postal_code text CHECK (postal_code IS NULL OR length(trim(postal_code)) BETWEEN 1 AND 20),
      ADD COLUMN country text CHECK (country IS NULL OR length(country) = 2),
      ADD COLUMN credit_limit numeric(20,6) CHECK (credit_limit IS NULL OR credit_limit >= 0),
      ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN updated_by uuid;

    ALTER TABLE procurement.suppliers
      ADD COLUMN tax_id text CHECK (tax_id IS NULL OR length(trim(tax_id)) BETWEEN 1 AND 20),
      ADD COLUMN phone text CHECK (phone IS NULL OR length(trim(phone)) BETWEEN 1 AND 30),
      ADD COLUMN address_line1 text CHECK (address_line1 IS NULL OR length(trim(address_line1)) BETWEEN 1 AND 200),
      ADD COLUMN address_line2 text CHECK (address_line2 IS NULL OR length(trim(address_line2)) BETWEEN 1 AND 200),
      ADD COLUMN city text CHECK (city IS NULL OR length(trim(city)) BETWEEN 1 AND 100),
      ADD COLUMN state text CHECK (state IS NULL OR length(trim(state)) BETWEEN 1 AND 100),
      ADD COLUMN postal_code text CHECK (postal_code IS NULL OR length(trim(postal_code)) BETWEEN 1 AND 20),
      ADD COLUMN country text CHECK (country IS NULL OR length(country) = 2),
      ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN updated_by uuid;

    ALTER TABLE inventory.items
      ADD COLUMN description text CHECK (description IS NULL OR length(trim(description)) BETWEEN 1 AND 500),
      ADD COLUMN category text CHECK (category IS NULL OR length(trim(category)) BETWEEN 1 AND 80),
      ADD COLUMN hsn_sac text CHECK (hsn_sac IS NULL OR length(trim(hsn_sac)) BETWEEN 1 AND 20),
      ADD COLUMN barcode text CHECK (barcode IS NULL OR length(trim(barcode)) BETWEEN 1 AND 64),
      ADD COLUMN reorder_level numeric(20,6) CHECK (reorder_level IS NULL OR reorder_level >= 0),
      ADD COLUMN default_tax_code_id uuid,
      ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN updated_by uuid,
      ADD CONSTRAINT items_default_tax_code_fk
        FOREIGN KEY (tenant_id, default_tax_code_id) REFERENCES taxes.tax_codes(tenant_id, id);

    ALTER TABLE inventory.warehouses
      ADD COLUMN address_line1 text CHECK (address_line1 IS NULL OR length(trim(address_line1)) BETWEEN 1 AND 200),
      ADD COLUMN city text CHECK (city IS NULL OR length(trim(city)) BETWEEN 1 AND 100),
      ADD COLUMN state text CHECK (state IS NULL OR length(trim(state)) BETWEEN 1 AND 100),
      ADD COLUMN postal_code text CHECK (postal_code IS NULL OR length(trim(postal_code)) BETWEEN 1 AND 20),
      ADD COLUMN country text CHECK (country IS NULL OR length(country) = 2),
      ADD COLUMN phone text CHECK (phone IS NULL OR length(trim(phone)) BETWEEN 1 AND 30),
      ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN updated_by uuid;

    ALTER TABLE finance.accounts
      ADD COLUMN description text CHECK (description IS NULL OR length(trim(description)) BETWEEN 1 AND 500),
      ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN updated_by uuid;
  `);

  // Extended read models (also used by create/audit snapshots).
  pgm.sql(String.raw`
    CREATE OR REPLACE FUNCTION sales.customer_json(p_tenant_id uuid, p_customer_id uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, sales AS $$
      SELECT jsonb_build_object(
        'id', c.id, 'code', c.code, 'name', c.name, 'email', c.email,
        'paymentTermsDays', c.payment_terms_days, 'isActive', c.is_active,
        'taxId', c.tax_id, 'phone', c.phone,
        'addressLine1', c.address_line1, 'addressLine2', c.address_line2,
        'city', c.city, 'state', c.state, 'postalCode', c.postal_code, 'country', c.country,
        'creditLimit', c.credit_limit::text, 'version', c.version,
        'createdAt', to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'updatedAt', to_char(c.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ) FROM sales.customers c WHERE c.tenant_id = p_tenant_id AND c.id = p_customer_id;
    $$;

    CREATE OR REPLACE FUNCTION procurement.supplier_json(p_tenant_id uuid, p_supplier_id uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, procurement AS $$
      SELECT jsonb_build_object(
        'id', s.id, 'code', s.code, 'name', s.name, 'email', s.email,
        'paymentTermsDays', s.payment_terms_days, 'isActive', s.is_active,
        'taxId', s.tax_id, 'phone', s.phone,
        'addressLine1', s.address_line1, 'addressLine2', s.address_line2,
        'city', s.city, 'state', s.state, 'postalCode', s.postal_code, 'country', s.country,
        'version', s.version,
        'createdAt', to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'updatedAt', to_char(s.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ) FROM procurement.suppliers s WHERE s.tenant_id = p_tenant_id AND s.id = p_supplier_id;
    $$;

    CREATE OR REPLACE FUNCTION inventory.item_json(p_tenant_id uuid, p_item_id uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, inventory AS $$
      SELECT jsonb_build_object(
        'id', i.id, 'sku', i.sku, 'name', i.name, 'unit', i.unit, 'isActive', i.is_active,
        'description', i.description, 'category', i.category, 'hsnSac', i.hsn_sac,
        'barcode', i.barcode, 'reorderLevel', i.reorder_level::text,
        'defaultTaxCodeId', i.default_tax_code_id, 'version', i.version,
        'createdAt', to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'updatedAt', to_char(i.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ) FROM inventory.items i WHERE i.tenant_id = p_tenant_id AND i.id = p_item_id;
    $$;

    CREATE OR REPLACE FUNCTION inventory.warehouse_json(p_tenant_id uuid, p_warehouse_id uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, inventory AS $$
      SELECT jsonb_build_object(
        'id', w.id, 'code', w.code, 'name', w.name, 'isActive', w.is_active,
        'addressLine1', w.address_line1, 'city', w.city, 'state', w.state,
        'postalCode', w.postal_code, 'country', w.country, 'phone', w.phone, 'version', w.version,
        'createdAt', to_char(w.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'updatedAt', to_char(w.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ) FROM inventory.warehouses w WHERE w.tenant_id = p_tenant_id AND w.id = p_warehouse_id;
    $$;

    CREATE FUNCTION finance.account_json(p_tenant_id uuid, p_account_id uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, finance AS $$
      SELECT jsonb_build_object(
        'id', a.id, 'code', a.code, 'name', a.name, 'type', a.type,
        'isActive', a.is_active, 'description', a.description, 'version', a.version,
        'createdAt', to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'updatedAt', to_char(a.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ) FROM finance.accounts a WHERE a.tenant_id = p_tenant_id AND a.id = p_account_id;
    $$;
  `);

  // Customer / supplier maintenance with optimistic concurrency.
  pgm.sql(String.raw`
    CREATE FUNCTION sales.update_customer(
      p_tenant uuid, p_actor uuid, p_id uuid, p_expected_version integer,
      p_fields jsonb, p_audit uuid, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, sales, audit, events AS $$
    DECLARE v sales.customers%ROWTYPE; v_before jsonb; v_after jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'SALES_WRITE_FORBIDDEN'; END IF;
      SELECT * INTO v FROM sales.customers WHERE tenant_id=p_tenant AND id=p_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'CUSTOMER_NOT_FOUND'; END IF;
      IF v.version <> p_expected_version THEN RAISE EXCEPTION 'MASTER_VERSION_CONFLICT'; END IF;
      v_before := sales.customer_json(p_tenant, p_id);
      UPDATE sales.customers SET
        name = COALESCE(NULLIF(trim(p_fields->>'name'), ''), name),
        email = CASE WHEN p_fields ? 'email' THEN NULLIF(trim(p_fields->>'email'), '') ELSE email END,
        payment_terms_days = COALESCE((p_fields->>'paymentTermsDays')::integer, payment_terms_days),
        tax_id = CASE WHEN p_fields ? 'taxId' THEN NULLIF(trim(p_fields->>'taxId'), '') ELSE tax_id END,
        phone = CASE WHEN p_fields ? 'phone' THEN NULLIF(trim(p_fields->>'phone'), '') ELSE phone END,
        address_line1 = CASE WHEN p_fields ? 'addressLine1' THEN NULLIF(trim(p_fields->>'addressLine1'), '') ELSE address_line1 END,
        address_line2 = CASE WHEN p_fields ? 'addressLine2' THEN NULLIF(trim(p_fields->>'addressLine2'), '') ELSE address_line2 END,
        city = CASE WHEN p_fields ? 'city' THEN NULLIF(trim(p_fields->>'city'), '') ELSE city END,
        state = CASE WHEN p_fields ? 'state' THEN NULLIF(trim(p_fields->>'state'), '') ELSE state END,
        postal_code = CASE WHEN p_fields ? 'postalCode' THEN NULLIF(trim(p_fields->>'postalCode'), '') ELSE postal_code END,
        country = CASE WHEN p_fields ? 'country' THEN NULLIF(trim(p_fields->>'country'), '') ELSE country END,
        credit_limit = CASE WHEN p_fields ? 'creditLimit' THEN (p_fields->>'creditLimit')::numeric ELSE credit_limit END,
        is_active = COALESCE((p_fields->>'isActive')::boolean, is_active),
        version = version + 1, updated_at = now(), updated_by = p_actor
      WHERE tenant_id=p_tenant AND id=p_id;
      v_after := sales.customer_json(p_tenant, p_id);
      PERFORM audit.append_event(p_audit,p_tenant,p_actor,'sales.customer.updated','customer',p_id,
        v_before,v_after,'Customer updated',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'sales.customer.updated',1,'customer',p_id,v_after,clock_timestamp(),p_corr,p_req);
      RETURN v_after;
    END;
    $$;

    CREATE FUNCTION procurement.update_supplier(
      p_tenant uuid, p_actor uuid, p_id uuid, p_expected_version integer,
      p_fields jsonb, p_audit uuid, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, procurement, audit, events AS $$
    DECLARE v procurement.suppliers%ROWTYPE; v_before jsonb; v_after jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'PROCUREMENT_WRITE_FORBIDDEN'; END IF;
      SELECT * INTO v FROM procurement.suppliers WHERE tenant_id=p_tenant AND id=p_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'SUPPLIER_NOT_FOUND'; END IF;
      IF v.version <> p_expected_version THEN RAISE EXCEPTION 'MASTER_VERSION_CONFLICT'; END IF;
      v_before := procurement.supplier_json(p_tenant, p_id);
      UPDATE procurement.suppliers SET
        name = COALESCE(NULLIF(trim(p_fields->>'name'), ''), name),
        email = CASE WHEN p_fields ? 'email' THEN NULLIF(trim(p_fields->>'email'), '') ELSE email END,
        payment_terms_days = COALESCE((p_fields->>'paymentTermsDays')::integer, payment_terms_days),
        tax_id = CASE WHEN p_fields ? 'taxId' THEN NULLIF(trim(p_fields->>'taxId'), '') ELSE tax_id END,
        phone = CASE WHEN p_fields ? 'phone' THEN NULLIF(trim(p_fields->>'phone'), '') ELSE phone END,
        address_line1 = CASE WHEN p_fields ? 'addressLine1' THEN NULLIF(trim(p_fields->>'addressLine1'), '') ELSE address_line1 END,
        address_line2 = CASE WHEN p_fields ? 'addressLine2' THEN NULLIF(trim(p_fields->>'addressLine2'), '') ELSE address_line2 END,
        city = CASE WHEN p_fields ? 'city' THEN NULLIF(trim(p_fields->>'city'), '') ELSE city END,
        state = CASE WHEN p_fields ? 'state' THEN NULLIF(trim(p_fields->>'state'), '') ELSE state END,
        postal_code = CASE WHEN p_fields ? 'postalCode' THEN NULLIF(trim(p_fields->>'postalCode'), '') ELSE postal_code END,
        country = CASE WHEN p_fields ? 'country' THEN NULLIF(trim(p_fields->>'country'), '') ELSE country END,
        is_active = COALESCE((p_fields->>'isActive')::boolean, is_active),
        version = version + 1, updated_at = now(), updated_by = p_actor
      WHERE tenant_id=p_tenant AND id=p_id;
      v_after := procurement.supplier_json(p_tenant, p_id);
      PERFORM audit.append_event(p_audit,p_tenant,p_actor,'procurement.supplier.updated','supplier',p_id,
        v_before,v_after,'Supplier updated',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'procurement.supplier.updated',1,'supplier',p_id,v_after,clock_timestamp(),p_corr,p_req);
      RETURN v_after;
    END;
    $$;
  `);

  // Item / warehouse maintenance.
  pgm.sql(String.raw`
    CREATE FUNCTION inventory.update_item(
      p_tenant uuid, p_actor uuid, p_id uuid, p_expected_version integer,
      p_fields jsonb, p_audit uuid, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, inventory, audit, events AS $$
    DECLARE v inventory.items%ROWTYPE; v_before jsonb; v_after jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'INVENTORY_WRITE_FORBIDDEN'; END IF;
      SELECT * INTO v FROM inventory.items WHERE tenant_id=p_tenant AND id=p_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'ITEM_NOT_FOUND'; END IF;
      IF v.version <> p_expected_version THEN RAISE EXCEPTION 'MASTER_VERSION_CONFLICT'; END IF;
      v_before := inventory.item_json(p_tenant, p_id);
      UPDATE inventory.items SET
        name = COALESCE(NULLIF(trim(p_fields->>'name'), ''), name),
        unit = COALESCE(NULLIF(trim(p_fields->>'unit'), ''), unit),
        description = CASE WHEN p_fields ? 'description' THEN NULLIF(trim(p_fields->>'description'), '') ELSE description END,
        category = CASE WHEN p_fields ? 'category' THEN NULLIF(trim(p_fields->>'category'), '') ELSE category END,
        hsn_sac = CASE WHEN p_fields ? 'hsnSac' THEN NULLIF(trim(p_fields->>'hsnSac'), '') ELSE hsn_sac END,
        barcode = CASE WHEN p_fields ? 'barcode' THEN NULLIF(trim(p_fields->>'barcode'), '') ELSE barcode END,
        reorder_level = CASE WHEN p_fields ? 'reorderLevel' THEN (p_fields->>'reorderLevel')::numeric ELSE reorder_level END,
        default_tax_code_id = CASE WHEN p_fields ? 'defaultTaxCodeId' THEN (p_fields->>'defaultTaxCodeId')::uuid ELSE default_tax_code_id END,
        is_active = COALESCE((p_fields->>'isActive')::boolean, is_active),
        version = version + 1, updated_at = now(), updated_by = p_actor
      WHERE tenant_id=p_tenant AND id=p_id;
      v_after := inventory.item_json(p_tenant, p_id);
      PERFORM audit.append_event(p_audit,p_tenant,p_actor,'inventory.item.updated','item',p_id,
        v_before,v_after,'Item updated',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'inventory.item.updated',1,'item',p_id,v_after,clock_timestamp(),p_corr,p_req);
      RETURN v_after;
    END;
    $$;

    CREATE FUNCTION inventory.update_warehouse(
      p_tenant uuid, p_actor uuid, p_id uuid, p_expected_version integer,
      p_fields jsonb, p_audit uuid, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, inventory, audit, events AS $$
    DECLARE v inventory.warehouses%ROWTYPE; v_before jsonb; v_after jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'INVENTORY_WRITE_FORBIDDEN'; END IF;
      SELECT * INTO v FROM inventory.warehouses WHERE tenant_id=p_tenant AND id=p_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'WAREHOUSE_NOT_FOUND'; END IF;
      IF v.version <> p_expected_version THEN RAISE EXCEPTION 'MASTER_VERSION_CONFLICT'; END IF;
      v_before := inventory.warehouse_json(p_tenant, p_id);
      UPDATE inventory.warehouses SET
        name = COALESCE(NULLIF(trim(p_fields->>'name'), ''), name),
        address_line1 = CASE WHEN p_fields ? 'addressLine1' THEN NULLIF(trim(p_fields->>'addressLine1'), '') ELSE address_line1 END,
        city = CASE WHEN p_fields ? 'city' THEN NULLIF(trim(p_fields->>'city'), '') ELSE city END,
        state = CASE WHEN p_fields ? 'state' THEN NULLIF(trim(p_fields->>'state'), '') ELSE state END,
        postal_code = CASE WHEN p_fields ? 'postalCode' THEN NULLIF(trim(p_fields->>'postalCode'), '') ELSE postal_code END,
        country = CASE WHEN p_fields ? 'country' THEN NULLIF(trim(p_fields->>'country'), '') ELSE country END,
        phone = CASE WHEN p_fields ? 'phone' THEN NULLIF(trim(p_fields->>'phone'), '') ELSE phone END,
        is_active = COALESCE((p_fields->>'isActive')::boolean, is_active),
        version = version + 1, updated_at = now(), updated_by = p_actor
      WHERE tenant_id=p_tenant AND id=p_id;
      v_after := inventory.warehouse_json(p_tenant, p_id);
      PERFORM audit.append_event(p_audit,p_tenant,p_actor,'inventory.warehouse.updated','warehouse',p_id,
        v_before,v_after,'Warehouse updated',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'inventory.warehouse.updated',1,'warehouse',p_id,v_after,clock_timestamp(),p_corr,p_req);
      RETURN v_after;
    END;
    $$;
  `);

  // Chart-of-accounts maintenance (admin only; code/type are immutable) and tenant legal profile.
  pgm.sql(String.raw`
    CREATE FUNCTION finance.create_account(
      p_account_id uuid, p_tenant uuid, p_actor uuid, p_code text, p_name text,
      p_type text, p_description text, p_audit uuid, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, finance, audit, events AS $$
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role='tenant_admin') THEN RAISE EXCEPTION 'ACCOUNT_ADMIN_REQUIRED'; END IF;
      IF p_code IS NULL OR p_code !~ '^[0-9A-Za-z][0-9A-Za-z_-]{0,19}$'
        OR p_name IS NULL OR length(trim(p_name)) NOT BETWEEN 1 AND 160
        OR p_type IS NULL OR p_type NOT IN ('asset','liability','equity','revenue','expense')
        THEN RAISE EXCEPTION 'INVALID_ACCOUNT'; END IF;
      BEGIN
        INSERT INTO finance.accounts(id,tenant_id,code,name,type,description,created_by)
        VALUES(p_account_id,p_tenant,p_code,trim(p_name),p_type,NULLIF(trim(p_description),''),p_actor);
      EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'ACCOUNT_EXISTS'; END;
      PERFORM audit.append_event(p_audit,p_tenant,p_actor,'finance.account.created','account',p_account_id,
        NULL,finance.account_json(p_tenant,p_account_id),'Account created',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'finance.account.created',1,'account',p_account_id,finance.account_json(p_tenant,p_account_id),clock_timestamp(),p_corr,p_req);
      RETURN finance.account_json(p_tenant,p_account_id);
    END;
    $$;

    CREATE FUNCTION finance.update_account(
      p_tenant uuid, p_actor uuid, p_id uuid, p_expected_version integer,
      p_fields jsonb, p_audit uuid, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, finance, audit, events AS $$
    DECLARE v finance.accounts%ROWTYPE; v_before jsonb; v_after jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role='tenant_admin') THEN RAISE EXCEPTION 'ACCOUNT_ADMIN_REQUIRED'; END IF;
      SELECT * INTO v FROM finance.accounts WHERE tenant_id=p_tenant AND id=p_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
      IF v.version <> p_expected_version THEN RAISE EXCEPTION 'MASTER_VERSION_CONFLICT'; END IF;
      v_before := finance.account_json(p_tenant, p_id);
      UPDATE finance.accounts SET
        name = COALESCE(NULLIF(trim(p_fields->>'name'), ''), name),
        description = CASE WHEN p_fields ? 'description' THEN NULLIF(trim(p_fields->>'description'), '') ELSE description END,
        is_active = COALESCE((p_fields->>'isActive')::boolean, is_active),
        version = version + 1, updated_at = now(), updated_by = p_actor
      WHERE tenant_id=p_tenant AND id=p_id;
      v_after := finance.account_json(p_tenant, p_id);
      PERFORM audit.append_event(p_audit,p_tenant,p_actor,'finance.account.updated','account',p_id,
        v_before,v_after,'Account updated',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'finance.account.updated',1,'account',p_id,v_after,clock_timestamp(),p_corr,p_req);
      RETURN v_after;
    END;
    $$;

    CREATE FUNCTION platform.tenant_json(p_tenant uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
      SELECT jsonb_build_object(
        'id', t.id, 'name', t.name, 'baseCurrency', trim(t.base_currency), 'timezone', t.timezone,
        'legalName', t.legal_name, 'taxId', t.tax_id, 'phone', t.phone, 'email', t.email,
        'addressLine1', t.address_line1, 'addressLine2', t.address_line2,
        'city', t.city, 'state', t.state, 'postalCode', t.postal_code, 'country', t.country,
        'version', t.version,
        'updatedAt', to_char(t.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ) FROM platform.tenants t WHERE t.id = p_tenant;
    $$;

    CREATE FUNCTION platform.update_tenant_profile(
      p_tenant uuid, p_actor uuid, p_expected_version integer,
      p_fields jsonb, p_audit uuid, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, audit, events AS $$
    DECLARE v platform.tenants%ROWTYPE; v_before jsonb; v_after jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role='tenant_admin') THEN RAISE EXCEPTION 'TENANT_ADMIN_REQUIRED'; END IF;
      SELECT * INTO v FROM platform.tenants WHERE id=p_tenant FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'TENANT_NOT_FOUND'; END IF;
      IF v.version <> p_expected_version THEN RAISE EXCEPTION 'MASTER_VERSION_CONFLICT'; END IF;
      v_before := platform.tenant_json(p_tenant);
      UPDATE platform.tenants SET
        name = COALESCE(NULLIF(trim(p_fields->>'name'), ''), name),
        legal_name = CASE WHEN p_fields ? 'legalName' THEN NULLIF(trim(p_fields->>'legalName'), '') ELSE legal_name END,
        tax_id = CASE WHEN p_fields ? 'taxId' THEN NULLIF(trim(p_fields->>'taxId'), '') ELSE tax_id END,
        phone = CASE WHEN p_fields ? 'phone' THEN NULLIF(trim(p_fields->>'phone'), '') ELSE phone END,
        email = CASE WHEN p_fields ? 'email' THEN NULLIF(trim(p_fields->>'email'), '') ELSE email END,
        address_line1 = CASE WHEN p_fields ? 'addressLine1' THEN NULLIF(trim(p_fields->>'addressLine1'), '') ELSE address_line1 END,
        address_line2 = CASE WHEN p_fields ? 'addressLine2' THEN NULLIF(trim(p_fields->>'addressLine2'), '') ELSE address_line2 END,
        city = CASE WHEN p_fields ? 'city' THEN NULLIF(trim(p_fields->>'city'), '') ELSE city END,
        state = CASE WHEN p_fields ? 'state' THEN NULLIF(trim(p_fields->>'state'), '') ELSE state END,
        postal_code = CASE WHEN p_fields ? 'postalCode' THEN NULLIF(trim(p_fields->>'postalCode'), '') ELSE postal_code END,
        country = CASE WHEN p_fields ? 'country' THEN NULLIF(trim(p_fields->>'country'), '') ELSE country END,
        version = version + 1, updated_at = now(), updated_by = p_actor
      WHERE id=p_tenant;
      v_after := platform.tenant_json(p_tenant);
      PERFORM audit.append_event(p_audit,p_tenant,p_actor,'platform.tenant.updated','tenant',p_tenant,
        v_before,v_after,'Tenant profile updated',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'platform.tenant.updated',1,'tenant',p_tenant,v_after,clock_timestamp(),p_corr,p_req);
      RETURN v_after;
    END;
    $$;

    REVOKE ALL ON FUNCTION sales.update_customer, procurement.update_supplier,
      inventory.update_item, inventory.update_warehouse,
      finance.create_account, finance.update_account, finance.account_json,
      platform.tenant_json, platform.update_tenant_profile FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION sales.update_customer, procurement.update_supplier,
      inventory.update_item, inventory.update_warehouse,
      finance.create_account, finance.update_account,
      platform.tenant_json, platform.update_tenant_profile TO erp_app;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    DROP FUNCTION platform.update_tenant_profile, platform.tenant_json,
      finance.update_account, finance.create_account, finance.account_json,
      inventory.update_warehouse, inventory.update_item,
      procurement.update_supplier, sales.update_customer;

    CREATE OR REPLACE FUNCTION sales.customer_json(p_tenant_id uuid, p_customer_id uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, sales AS $$
      SELECT jsonb_build_object('id', c.id, 'code', c.code, 'name', c.name, 'email', c.email,
        'paymentTermsDays', c.payment_terms_days, 'isActive', c.is_active,
        'createdAt', to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
      FROM sales.customers c WHERE c.tenant_id = p_tenant_id AND c.id = p_customer_id;
    $$;
    CREATE OR REPLACE FUNCTION procurement.supplier_json(p_tenant_id uuid, p_supplier_id uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, procurement AS $$
      SELECT jsonb_build_object('id', s.id, 'code', s.code, 'name', s.name, 'email', s.email,
        'paymentTermsDays', s.payment_terms_days, 'isActive', s.is_active,
        'createdAt', to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
      FROM procurement.suppliers s WHERE s.tenant_id = p_tenant_id AND s.id = p_supplier_id;
    $$;
    CREATE OR REPLACE FUNCTION inventory.item_json(p_tenant_id uuid, p_item_id uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, inventory AS $$
      SELECT jsonb_build_object('id', i.id, 'sku', i.sku, 'name', i.name, 'unit', i.unit, 'isActive', i.is_active,
        'createdAt', to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
      FROM inventory.items i WHERE i.tenant_id = p_tenant_id AND i.id = p_item_id;
    $$;
    CREATE OR REPLACE FUNCTION inventory.warehouse_json(p_tenant_id uuid, p_warehouse_id uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, inventory AS $$
      SELECT jsonb_build_object('id', w.id, 'code', w.code, 'name', w.name, 'isActive', w.is_active,
        'createdAt', to_char(w.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
      FROM inventory.warehouses w WHERE w.tenant_id = p_tenant_id AND w.id = p_warehouse_id;
    $$;

    ALTER TABLE platform.tenants
      DROP COLUMN legal_name, DROP COLUMN tax_id, DROP COLUMN phone, DROP COLUMN email,
      DROP COLUMN address_line1, DROP COLUMN address_line2, DROP COLUMN city, DROP COLUMN state,
      DROP COLUMN postal_code, DROP COLUMN country, DROP COLUMN version,
      DROP COLUMN updated_at, DROP COLUMN updated_by;
    ALTER TABLE sales.customers
      DROP COLUMN tax_id, DROP COLUMN phone, DROP COLUMN address_line1, DROP COLUMN address_line2,
      DROP COLUMN city, DROP COLUMN state, DROP COLUMN postal_code, DROP COLUMN country,
      DROP COLUMN credit_limit, DROP COLUMN updated_at, DROP COLUMN updated_by;
    ALTER TABLE procurement.suppliers
      DROP COLUMN tax_id, DROP COLUMN phone, DROP COLUMN address_line1, DROP COLUMN address_line2,
      DROP COLUMN city, DROP COLUMN state, DROP COLUMN postal_code, DROP COLUMN country,
      DROP COLUMN updated_at, DROP COLUMN updated_by;
    ALTER TABLE inventory.items
      DROP COLUMN description, DROP COLUMN category, DROP COLUMN hsn_sac, DROP COLUMN barcode,
      DROP COLUMN reorder_level, DROP COLUMN default_tax_code_id, DROP COLUMN updated_at, DROP COLUMN updated_by;
    ALTER TABLE inventory.warehouses
      DROP COLUMN address_line1, DROP COLUMN city, DROP COLUMN state, DROP COLUMN postal_code,
      DROP COLUMN country, DROP COLUMN phone, DROP COLUMN updated_at, DROP COLUMN updated_by;
    ALTER TABLE finance.accounts
      DROP COLUMN description, DROP COLUMN updated_at, DROP COLUMN updated_by;
  `);
}