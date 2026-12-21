import type { MigrationBuilder } from 'node-pg-migrate';

// Replace only the calculations in 012, preserving its grants and posting checks.
const edits: [string, string, string][] = [
  [
    'sales',
    `      SELECT COALESCE(sum(round(l.quantity * l.unit_price, 6)), 0),
             COALESCE(sum(CASE WHEN v_tax_rate IS NOT NULL
               THEN round(round(l.quantity * l.unit_price, 6) * v_tax_rate * 0.01, 6)
               ELSE 0 END), 0)
      INTO v_subtotal, v_tax
      FROM adjustments.net_shipments l
      WHERE l.tenant_id = p_tenant_id AND l.shipment_id = p_shipment_id;`,
    `      SELECT COALESCE(sum(round(l.quantity * l.unit_price, 6)), 0),
             COALESCE(sum(round(round(l.quantity*l.unit_price,6)*tx.pct*0.01,6)),0)
      INTO v_subtotal, v_tax
      FROM adjustments.net_shipments l
      CROSS JOIN LATERAL taxes.line_rate(p_tenant_id,p_business_date,l.id,p_tax_code_id) tx
      WHERE l.tenant_id=p_tenant_id AND l.shipment_id=p_shipment_id AND l.quantity>0;
      IF coalesce(nullif(current_setting('erp.line_taxes',true),'')::jsonb,'{}') <> '{}'::jsonb THEN
        IF p_tax_code_id IS NULL OR EXISTS (
          SELECT FROM jsonb_object_keys(current_setting('erp.line_taxes')::jsonb) k
          WHERE NOT EXISTS (SELECT FROM adjustments.net_shipments l WHERE l.tenant_id=p_tenant_id
            AND l.shipment_id=p_shipment_id AND l.id=k::uuid AND l.quantity>0)
        ) THEN RAISE EXCEPTION 'INVALID_TAX_CODE'; END IF;
        v_tax_code_id := NULL; v_tax_rate := NULL; v_tax_code := 'MIXED';
      END IF;`,
  ],
  [
    'sales',
    `             v_tax_code_id, v_tax_code, v_tax_rate,
             CASE WHEN v_tax_rate IS NULL THEN 0
               ELSE round(round(l.quantity * l.unit_price, 6) * v_tax_rate * 0.01, 6) END
      FROM adjustments.net_shipments l`,
    `             tx.code_id,tx.label,tx.pct,coalesce(round(round(l.quantity*l.unit_price,6)*tx.pct*0.01,6),0)
      FROM adjustments.net_shipments l
      CROSS JOIN LATERAL taxes.line_rate(p_tenant_id,p_business_date,l.id,p_tax_code_id) tx`,
  ],
  [
    'sales',
    `      IF v_tax_code_id IS NOT NULL THEN
        INSERT INTO taxes.tax_ledger (
          id, tenant_id, direction, source_type, source_id, source_label, party,
          business_date, currency, tax_code_id, tax_code, tax_rate,
          taxable_amount, tax_amount, journal_entry_id, created_by
        ) VALUES (
          public.gen_random_uuid(), p_tenant_id, 'output', 'sales_invoice', p_invoice_id,
          v_fiscal_year::text || '-' || v_invoice_number::text, v_shipment.customer_name,
          p_business_date, trim(v_shipment.currency), v_tax_code_id, v_tax_code, v_tax_rate,
          v_subtotal, v_tax, v_journal_entry_id, p_actor_id
        );
      END IF;`,
    `      IF p_tax_code_id IS NOT NULL THEN
        INSERT INTO taxes.tax_ledger (
          id, tenant_id, direction, source_type, source_id, source_label, party,
          business_date, currency, tax_code_id, tax_code, tax_rate,
          taxable_amount, tax_amount, journal_entry_id, created_by
        )
        SELECT public.gen_random_uuid(), p_tenant_id, 'output', 'sales_invoice', p_invoice_id,
          v_fiscal_year::text || '-' || v_invoice_number::text, v_shipment.customer_name,
          p_business_date, trim(v_shipment.currency),
          li.tax_code_id,li.tax_code,li.tax_rate,sum(round(li.quantity*li.unit_price,6)),
          sum(li.tax_amount),v_journal_entry_id,p_actor_id
        FROM sales.invoice_lines li WHERE li.tenant_id=p_tenant_id AND li.invoice_id=p_invoice_id
        GROUP BY li.tax_code_id,li.tax_code,li.tax_rate;
      END IF;`,
  ],
  [
    'procurement',
    `      SELECT COALESCE(sum(round(quantity * unit_cost, 6)) FILTER (WHERE item_id IS NOT NULL AND warehouse_id IS NOT NULL), 0),
             COALESCE(sum(round(quantity * unit_cost, 6)) FILTER (WHERE item_id IS NULL OR warehouse_id IS NULL), 0),
             COALESCE(sum(round(round(quantity * unit_cost,6) * v_tax_rate * 0.01,6)),0)
      INTO v_stock, v_nonstock, v_tax FROM adjustments.net_receipts
      WHERE tenant_id = p_tenant_id AND receipt_id = p_receipt_id;`,
    `      SELECT COALESCE(sum(round(quantity * unit_cost, 6)) FILTER (WHERE item_id IS NOT NULL AND warehouse_id IS NOT NULL), 0),
             COALESCE(sum(round(quantity * unit_cost, 6)) FILTER (WHERE item_id IS NULL OR warehouse_id IS NULL), 0),
             COALESCE(sum(round(round(l.quantity*l.unit_cost,6)*tx.pct*0.01,6)),0)
      INTO v_stock, v_nonstock, v_tax
      FROM adjustments.net_receipts l
      CROSS JOIN LATERAL taxes.line_rate(p_tenant_id,p_business_date,l.id,p_tax_code_id) tx
      WHERE l.tenant_id=p_tenant_id AND l.receipt_id=p_receipt_id AND l.quantity>0;
      IF coalesce(nullif(current_setting('erp.line_taxes',true),'')::jsonb,'{}') <> '{}'::jsonb THEN
        IF p_tax_code_id IS NULL OR EXISTS (
          SELECT FROM jsonb_object_keys(current_setting('erp.line_taxes')::jsonb) k
          WHERE NOT EXISTS (SELECT FROM adjustments.net_receipts l WHERE l.tenant_id=p_tenant_id
            AND l.receipt_id=p_receipt_id AND l.id=k::uuid AND l.quantity>0)
        ) THEN RAISE EXCEPTION 'INVALID_TAX_CODE'; END IF;
        v_tax_code_id := NULL; v_tax_rate := NULL; v_tax_code := 'MIXED';
      END IF;`,
  ],
  [
    'procurement',
    `             v_tax_code_id,v_tax_code,v_tax_rate,coalesce(round(round(l.quantity*l.unit_cost,6)*v_tax_rate*0.01,6),0)
      FROM adjustments.net_receipts l`,
    `             tx.code_id,tx.label,tx.pct,coalesce(round(round(l.quantity*l.unit_cost,6)*tx.pct*0.01,6),0)
      FROM adjustments.net_receipts l
      CROSS JOIN LATERAL taxes.line_rate(p_tenant_id,p_business_date,l.id,p_tax_code_id) tx`,
  ],
  [
    'procurement',
    `      IF v_tax_code_id IS NOT NULL THEN
        INSERT INTO taxes.tax_ledger (
          id,tenant_id,direction,source_type,source_id,source_label,party,
          business_date,currency,tax_code_id,tax_code,tax_rate,taxable_amount,tax_amount,journal_entry_id,created_by
        ) VALUES (
          gen_random_uuid(),p_tenant_id,'input','purchase_invoice',p_invoice_id,trim(p_supplier_reference),
          v_goods_receipt.supplier_name,p_business_date,v_goods_receipt.currency,v_tax_code_id,
          v_tax_code,v_tax_rate,v_subtotal,v_tax,v_journal_entry_id,p_actor_id
        );
      END IF;`,
    `      IF p_tax_code_id IS NOT NULL THEN
        INSERT INTO taxes.tax_ledger (
          id,tenant_id,direction,source_type,source_id,source_label,party,
          business_date,currency,tax_code_id,tax_code,tax_rate,taxable_amount,tax_amount,journal_entry_id,created_by
        )
        SELECT gen_random_uuid(),p_tenant_id,'input','purchase_invoice',p_invoice_id,trim(p_supplier_reference),
          v_goods_receipt.supplier_name,p_business_date,v_goods_receipt.currency,
          li.tax_code_id,li.tax_code,li.tax_rate,sum(round(li.quantity*li.unit_cost,6)),
          sum(li.tax_amount),v_journal_entry_id,p_actor_id
        FROM procurement.invoice_lines li WHERE li.tenant_id=p_tenant_id AND li.invoice_id=p_invoice_id
        GROUP BY li.tax_code_id,li.tax_code,li.tax_rate;
      END IF;`,
  ],
];

function change(pgm: MigrationBuilder, up: boolean) {
  for (const [schema, before, after] of edits) {
    pgm.sql(`
      DO $patch$
      DECLARE body text; a text := $a$${up ? before : after}$a$; b text := $b$${up ? after : before}$b$;
      BEGIN
        SELECT replace(pg_get_functiondef(p.oid),chr(13),'') INTO STRICT body
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='${schema}' AND p.proname='post_invoice';
        IF array_length(string_to_array(body,a),1) IS DISTINCT FROM 2 THEN
          RAISE EXCEPTION 'Unexpected ${schema}.post_invoice definition';
        END IF;
        EXECUTE replace(body,a,b);
      END $patch$;
    `);
  }
  for (const schema of ['sales', 'procurement']) {
    pgm.sql(`ALTER TABLE ${schema}.invoices DROP CONSTRAINT ${schema}_invoices_tax_check,
      ADD CONSTRAINT ${schema}_invoices_tax_check CHECK (
        (tax_code_id IS NULL AND tax_code IS NULL AND tax_rate IS NULL AND tax_amount=0)
        OR (tax_code_id IS NOT NULL AND tax_code IS NOT NULL AND tax_rate IS NOT NULL AND tax_rate BETWEEN 0 AND 100)
        ${up ? "OR (tax_code_id IS NULL AND tax_code IS NOT NULL AND tax_code='MIXED' AND tax_rate IS NULL)" : ''}
      );`);
  }
}

export function up(pgm: MigrationBuilder) {
  pgm.sql(`
    CREATE FUNCTION taxes.line_rate(t uuid, dt date, line_id uuid, fallback uuid)
    RETURNS TABLE(code_id uuid,label text,pct numeric) LANGUAGE plpgsql SET search_path=pg_catalog AS $$
    BEGIN
      code_id := coalesce((nullif(current_setting('erp.line_taxes',true),'')::jsonb->>line_id::text)::uuid,fallback);
      IF code_id IS NOT NULL THEN
        SELECT c.code INTO label FROM taxes.tax_codes c WHERE c.tenant_id=t AND c.id=code_id AND c.is_active FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_TAX_CODE'; END IF;
        SELECT r.rate INTO pct FROM taxes.tax_rates r WHERE r.tenant_id=t AND r.tax_code_id=code_id
          AND r.effective_from<=dt AND (r.effective_to IS NULL OR r.effective_to>=dt);
        IF NOT FOUND THEN RAISE EXCEPTION 'TAX_RATE_MISSING'; END IF;
      END IF;
      RETURN NEXT;
    END $$;
    REVOKE ALL ON FUNCTION taxes.line_rate(uuid,date,uuid,uuid) FROM PUBLIC;
  `);
  change(pgm, true);
}

export function down(pgm: MigrationBuilder) {
  change(pgm, false);
  pgm.sql('DROP FUNCTION taxes.line_rate(uuid,date,uuid,uuid)');
}
