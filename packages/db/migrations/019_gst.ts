import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder) {
  pgm.sql(`
    ALTER TABLE taxes.tax_ledger ADD COLUMN supplier_state text, ADD COLUMN supply_state text,
      ADD CONSTRAINT gst_states CHECK ((supplier_state IS NULL AND supply_state IS NULL)
        OR (currency='INR' AND supplier_state IS NOT NULL AND supply_state IS NOT NULL
            AND supplier_state ~ '^[0-9]{2}$' AND supply_state ~ '^[0-9]{2}$'));
    CREATE FUNCTION taxes.snapshot_gst() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
    DECLARE info jsonb;
    BEGIN
      IF NEW.reversal_of IS NOT NULL THEN
        IF EXISTS (SELECT FROM taxes.tax_ledger WHERE tenant_id=NEW.tenant_id
            AND id=NEW.reversal_of AND business_date>NEW.business_date) THEN
          RAISE EXCEPTION 'TAX_REVERSAL_DATE';
        END IF;
        SELECT supplier_state,supply_state INTO STRICT NEW.supplier_state,NEW.supply_state
        FROM taxes.tax_ledger WHERE tenant_id=NEW.tenant_id AND id=NEW.reversal_of;
      ELSIF NEW.source_type IN ('customer_credit','supplier_debit') THEN
        SELECT t.supplier_state,t.supply_state INTO STRICT NEW.supplier_state,NEW.supply_state
        FROM adjustments.documents d JOIN taxes.tax_ledger t
          ON t.tenant_id=d.tenant_id AND t.source_id=d.invoice_id AND t.tax_code_id=NEW.tax_code_id
        WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.source_id AND t.reversal_of IS NULL
          AND t.source_type IN ('sales_invoice','purchase_invoice');
      ELSE
        info := nullif(current_setting('erp.gst',true),'')::jsonb;
        IF info IS NOT NULL AND NEW.currency<>'INR' THEN RAISE EXCEPTION 'INVALID_TAX_CODE'; END IF;
        NEW.supplier_state := info->>'supplier';
        NEW.supply_state := info->>'place';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER snapshot_gst BEFORE INSERT ON taxes.tax_ledger
    FOR EACH ROW EXECUTE FUNCTION taxes.snapshot_gst();
  `);
}
export function down(pgm: MigrationBuilder) {
  pgm.sql(`
    DO $$ BEGIN
      IF EXISTS (SELECT FROM taxes.tax_ledger WHERE supply_state IS NOT NULL) THEN
        RAISE EXCEPTION 'GST_HISTORY_EXISTS';
      END IF;
    END $$;
    DROP TRIGGER snapshot_gst ON taxes.tax_ledger;
    DROP FUNCTION taxes.snapshot_gst();
    ALTER TABLE taxes.tax_ledger DROP COLUMN supplier_state,DROP COLUMN supply_state;
  `);
}
