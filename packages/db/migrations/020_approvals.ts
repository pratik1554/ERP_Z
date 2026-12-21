import type { MigrationBuilder } from 'node-pg-migrate';

function profile(pgm: MigrationBuilder, extended: boolean) {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION platform.tenant_json(p_tenant uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
      SELECT jsonb_build_object(
        'id', t.id, 'name', t.name, 'baseCurrency', trim(t.base_currency), 'timezone', t.timezone,
        'legalName', t.legal_name, 'taxId', t.tax_id, 'phone', t.phone, 'email', t.email,
        'addressLine1', t.address_line1, 'addressLine2', t.address_line2,
        'city', t.city, 'state', t.state, 'postalCode', t.postal_code, 'country', t.country,
        ${extended ? "'approvalThreshold', t.approval_threshold::text," : ''}
        'version', t.version,
        'updatedAt', to_char(t.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ) FROM platform.tenants t WHERE t.id = p_tenant;
    $$;

    CREATE OR REPLACE FUNCTION platform.update_tenant_profile(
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
        ${extended ? "approval_threshold = CASE WHEN p_fields ? 'approvalThreshold' THEN (p_fields->>'approvalThreshold')::numeric ELSE approval_threshold END," : ''}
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
  `);
}

export function up(pgm: MigrationBuilder) {
  pgm.sql(`
    ALTER TABLE platform.tenants ADD COLUMN approval_threshold numeric(20,6) CHECK (approval_threshold >= 0);
    CREATE FUNCTION platform.check_independent_approval() RETURNS trigger LANGUAGE plpgsql
      SET search_path=pg_catalog AS $$
    DECLARE threshold numeric;
    BEGIN
      SELECT approval_threshold INTO STRICT threshold FROM platform.tenants WHERE id=NEW.tenant_id FOR SHARE;
      IF NEW.created_by=NEW.approved_by AND NEW.total_amount>=threshold THEN
        RAISE EXCEPTION 'SECOND_APPROVER_REQUIRED';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER independent_approval BEFORE UPDATE ON sales.sales_orders
      FOR EACH ROW WHEN (OLD.approved_by IS NULL AND NEW.approved_by IS NOT NULL)
      EXECUTE FUNCTION platform.check_independent_approval();
    CREATE TRIGGER independent_approval BEFORE UPDATE ON procurement.purchase_orders
      FOR EACH ROW WHEN (OLD.approved_by IS NULL AND NEW.approved_by IS NOT NULL)
      EXECUTE FUNCTION platform.check_independent_approval();
  `);
  profile(pgm, true);
}

export function down(pgm: MigrationBuilder) {
  profile(pgm, false);
  pgm.sql(`
    DROP TRIGGER independent_approval ON procurement.purchase_orders;
    DROP TRIGGER independent_approval ON sales.sales_orders;
    DROP FUNCTION platform.check_independent_approval();
    ALTER TABLE platform.tenants DROP COLUMN approval_threshold;
  `);
}
