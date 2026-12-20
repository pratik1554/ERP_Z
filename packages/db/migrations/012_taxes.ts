import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  // Schema, setup tables and append-only tax ledger.
  pgm.sql(String.raw`
    CREATE SCHEMA taxes;
    REVOKE ALL ON SCHEMA taxes FROM PUBLIC;
    GRANT USAGE ON SCHEMA taxes TO erp_app;

    INSERT INTO finance.accounts (id, tenant_id, code, name, type)
    SELECT gen_random_uuid(), t.id, a.code, a.name, a.kind
    FROM platform.tenants t CROSS JOIN (VALUES
      ('1300', 'Input tax credit', 'asset'),
      ('2300', 'Output tax payable', 'liability')
    ) a(code, name, kind)
    ON CONFLICT (tenant_id, code) DO NOTHING;

    CREATE TABLE taxes.tax_codes (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      code text NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 20),
      name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
      is_active boolean NOT NULL DEFAULT true,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, id)
    );
    CREATE UNIQUE INDEX tax_codes_code_idx ON taxes.tax_codes (tenant_id, lower(code));

    CREATE TABLE taxes.tax_rates (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      tax_code_id uuid NOT NULL,
      rate numeric(9,4) NOT NULL CHECK (rate >= 0 AND rate <= 100),
      effective_from date NOT NULL,
      effective_to date,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (effective_to IS NULL OR effective_to >= effective_from),
      UNIQUE (tenant_id, id),
      UNIQUE (tenant_id, tax_code_id, effective_from),
      FOREIGN KEY (tenant_id, tax_code_id) REFERENCES taxes.tax_codes(tenant_id, id)
    );
    CREATE INDEX tax_rates_code_date_idx
      ON taxes.tax_rates (tenant_id, tax_code_id, effective_from, effective_to);

    CREATE TABLE taxes.tax_ledger (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      direction text NOT NULL CHECK (direction IN ('input', 'output')),
      source_type text NOT NULL CHECK (source_type IN
        ('sales_invoice', 'purchase_invoice', 'customer_credit', 'supplier_debit')),
      source_id uuid NOT NULL,
      source_label text NOT NULL CHECK (length(trim(source_label)) BETWEEN 1 AND 200),
      party text NOT NULL,
      business_date date NOT NULL,
      currency character(3) NOT NULL,
      tax_code_id uuid NOT NULL,
      tax_code text NOT NULL,
      tax_rate numeric(9,4) NOT NULL CHECK (tax_rate >= 0 AND tax_rate <= 100),
      taxable_amount numeric(20,6) NOT NULL,
      tax_amount numeric(20,6) NOT NULL,
      journal_entry_id uuid NOT NULL,
      reversal_of uuid,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, id),
      CHECK (
        (source_type IN ('sales_invoice', 'customer_credit') AND direction = 'output') OR
        (source_type IN ('purchase_invoice', 'supplier_debit') AND direction = 'input')
      ),
      FOREIGN KEY (tenant_id, tax_code_id) REFERENCES taxes.tax_codes(tenant_id, id),
      FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES finance.journal_entries(tenant_id, id),
      FOREIGN KEY (tenant_id, reversal_of) REFERENCES taxes.tax_ledger(tenant_id, id)
    );
    CREATE INDEX tax_ledger_tenant_date_idx
      ON taxes.tax_ledger (tenant_id, business_date, created_at, id);
    CREATE INDEX tax_ledger_rate_idx ON taxes.tax_ledger(tenant_id,tax_code_id,business_date);
    CREATE INDEX tax_ledger_source_idx
      ON taxes.tax_ledger (tenant_id, source_type, source_id);
    CREATE UNIQUE INDEX tax_ledger_reversal_idx
      ON taxes.tax_ledger (tenant_id, reversal_of) WHERE reversal_of IS NOT NULL;

    ALTER TABLE taxes.tax_codes ENABLE ROW LEVEL SECURITY;
    ALTER TABLE taxes.tax_rates ENABLE ROW LEVEL SECURITY;
    ALTER TABLE taxes.tax_ledger ENABLE ROW LEVEL SECURITY;
    CREATE POLICY tenant_isolation ON taxes.tax_codes
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON taxes.tax_rates
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON taxes.tax_ledger
      USING (tenant_id::text = current_setting('app.tenant_id', true));

    GRANT SELECT ON taxes.tax_codes, taxes.tax_rates, taxes.tax_ledger TO erp_app;


    -- Serialize effective-rate changes per tax code and reject overlapping ranges.
    CREATE FUNCTION taxes.check_rate_overlap() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, taxes AS $$
    BEGIN
      IF NEW.effective_to IS NOT NULL AND NEW.effective_to < NEW.effective_from THEN
        RAISE EXCEPTION 'TAX_RATE_RANGE';
      END IF;
      PERFORM 1 FROM taxes.tax_codes
        WHERE tenant_id = NEW.tenant_id AND id = NEW.tax_code_id FOR UPDATE;
      IF EXISTS (
        SELECT 1 FROM taxes.tax_rates r
        WHERE r.tenant_id = NEW.tenant_id AND r.tax_code_id = NEW.tax_code_id
          AND r.id <> NEW.id
          AND r.effective_from <= COALESCE(NEW.effective_to, 'infinity'::date)
          AND COALESCE(r.effective_to, 'infinity'::date) >= NEW.effective_from
      ) THEN
        RAISE EXCEPTION 'TAX_RATE_OVERLAP';
      END IF;
      RETURN NEW;
    END;
    $$;
    REVOKE ALL ON FUNCTION taxes.check_rate_overlap FROM PUBLIC;
    CREATE TRIGGER tax_rates_overlap_guard
      BEFORE INSERT OR UPDATE ON taxes.tax_rates
      FOR EACH ROW EXECUTE FUNCTION taxes.check_rate_overlap();

    CREATE FUNCTION taxes.prevent_ledger_change() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $$
    BEGIN
      RAISE EXCEPTION 'TAX_LEDGER_APPEND_ONLY';
    END;
    $$;
    REVOKE ALL ON FUNCTION taxes.prevent_ledger_change FROM PUBLIC;
    CREATE TRIGGER tax_ledger_append_only
      BEFORE UPDATE OR DELETE ON taxes.tax_ledger
      FOR EACH ROW EXECUTE FUNCTION taxes.prevent_ledger_change();

    CREATE TRIGGER tax_ledger_no_truncate BEFORE TRUNCATE ON taxes.tax_ledger
      FOR EACH STATEMENT EXECUTE FUNCTION taxes.prevent_ledger_change();

    -- Setup and invoice writers lock the same code before reading or changing its rate schedule.
    CREATE FUNCTION taxes.schedule(t uuid, actor uuid, k text, h text, code_id uuid,
      new_code text, new_name text, pct numeric, starts date, ends date, supersede boolean,
      corr uuid, req uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
    DECLARE
      previous platform.idempotency_records%ROWTYPE;
      c taxes.tax_codes%ROWTYPE;
      prior taxes.tax_rates%ROWTYPE;
      rate_id uuid := gen_random_uuid();
      payload jsonb;
    BEGIN
      IF current_setting('app.tenant_id',true) IS DISTINCT FROM t::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=t AND user_id=actor
        AND enabled AND role='tenant_admin') THEN RAISE EXCEPTION 'TAX_ADMIN_REQUIRED'; END IF;
      IF k IS NULL OR length(trim(k)) NOT BETWEEN 1 AND 128 OR h IS NULL OR starts IS NULL OR ends<starts
         OR pct IS NULL OR pct<0 OR pct>100 OR pct<>round(pct,4) THEN RAISE EXCEPTION 'TAX_RATE_RANGE'; END IF;
      INSERT INTO platform.idempotency_records(tenant_id,actor_id,idempotency_key,request_hash)
        VALUES(t,actor,k,h) ON CONFLICT DO NOTHING;
      SELECT * INTO STRICT previous FROM platform.idempotency_records
        WHERE tenant_id=t AND actor_id=actor AND idempotency_key=k FOR UPDATE;
      IF previous.request_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
      IF previous.response IS NOT NULL THEN RETURN previous.response || '{"idempotentReplay":true}'::jsonb; END IF;
      IF code_id IS NULL THEN
        IF new_code IS NULL OR new_name IS NULL OR trim(new_code) !~ '^[a-zA-Z0-9_-]{1,20}$'
          OR length(trim(new_name)) NOT BETWEEN 1 AND 160 THEN RAISE EXCEPTION 'INVALID_TAX_CODE'; END IF;
        INSERT INTO taxes.tax_codes(id,tenant_id,code,name,created_by)
          VALUES(gen_random_uuid(),t,upper(trim(new_code)),trim(new_name),actor)
          ON CONFLICT DO NOTHING RETURNING * INTO c;
        IF NOT FOUND THEN RAISE EXCEPTION 'TAX_CODE_EXISTS'; END IF;
      ELSE
        SELECT * INTO c FROM taxes.tax_codes WHERE id=code_id AND tenant_id=t AND is_active FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_TAX_CODE'; END IF;
        IF supersede THEN
          SELECT * INTO prior FROM taxes.tax_rates WHERE tenant_id=t AND tax_code_id=c.id
            AND effective_to IS NULL AND effective_from<starts FOR UPDATE;
          IF NOT FOUND THEN RAISE EXCEPTION 'TAX_RATE_RANGE'; END IF;
          IF EXISTS (SELECT 1 FROM taxes.tax_ledger WHERE tenant_id=t AND tax_code_id=c.id
            AND business_date>=starts AND source_type IN ('purchase_invoice','sales_invoice') AND reversal_of IS NULL)
            THEN RAISE EXCEPTION 'TAX_RATE_USED'; END IF;
          UPDATE taxes.tax_rates SET effective_to=starts-1 WHERE id=prior.id;
        END IF;
      END IF;
      INSERT INTO taxes.tax_rates(id,tenant_id,tax_code_id,rate,effective_from,effective_to,created_by)
        VALUES(rate_id,t,c.id,pct,starts,ends,actor);
      payload := jsonb_build_object('id',rate_id,'taxCodeId',c.id,'code',c.code,'name',c.name,
        'rate',pct::numeric(9,4)::text,'effectiveFrom',starts,'effectiveTo',ends,
        'replacedRateId',prior.id,'idempotentReplay',false);
      PERFORM audit.append_event(gen_random_uuid(),t,actor,'taxes.rate.scheduled','tax_rate',rate_id,
        to_jsonb(prior),payload,'Set tax rate for '||c.code,corr,req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,
        payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),t,'taxes.rate.scheduled',1,'tax_rate',rate_id,payload,clock_timestamp(),corr,req);
      UPDATE platform.idempotency_records SET response=payload WHERE tenant_id=t AND actor_id=actor AND idempotency_key=k;
      RETURN payload;
    END;
    $$;
    REVOKE ALL ON FUNCTION taxes.schedule FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION taxes.schedule TO erp_app;

    -- Invoice cancellation posts a reversing tax row dated on the reversal journal.
    CREATE FUNCTION taxes.reverse_invoice_tax() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, taxes, finance AS $$
    DECLARE
      v_date date;
      v_source_type text := TG_ARGV[0];
    BEGIN
      IF NEW.status = 'cancelled' AND OLD.status = 'posted'
        AND NEW.reversal_journal_entry_id IS NOT NULL THEN
        SELECT e.business_date INTO v_date FROM finance.journal_entries e
        WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.reversal_journal_entry_id;
        IF v_date IS NULL OR (NEW.tax_code_id IS NOT NULL AND v_date < NEW.business_date) THEN
          RAISE EXCEPTION 'TAX_REVERSAL_DATE';
        END IF;
        INSERT INTO taxes.tax_ledger (
          id, tenant_id, direction, source_type, source_id, source_label, party,
          business_date, currency, tax_code_id, tax_code, tax_rate,
          taxable_amount, tax_amount, journal_entry_id, reversal_of, created_by
        )
        SELECT gen_random_uuid(), l.tenant_id, l.direction, l.source_type, l.source_id,
          l.source_label, l.party, v_date, l.currency, l.tax_code_id, l.tax_code,
          l.tax_rate, -l.taxable_amount, -l.tax_amount, NEW.reversal_journal_entry_id,
          l.id, COALESCE(NEW.cancelled_by, l.created_by)
        FROM taxes.tax_ledger l
        WHERE l.tenant_id = NEW.tenant_id AND l.source_type = v_source_type
          AND l.source_id = NEW.id AND l.reversal_of IS NULL;
      END IF;
      RETURN NEW;
    END;
    $$;
    REVOKE ALL ON FUNCTION taxes.reverse_invoice_tax FROM PUBLIC;
    CREATE TRIGGER reverse_invoice_tax
      AFTER UPDATE OF status ON sales.invoices
      FOR EACH ROW EXECUTE FUNCTION taxes.reverse_invoice_tax('sales_invoice');
    CREATE TRIGGER reverse_invoice_tax
      AFTER UPDATE OF status ON procurement.invoices
      FOR EACH ROW EXECUTE FUNCTION taxes.reverse_invoice_tax('purchase_invoice');
  `);

  // Tax amounts on invoices, invoice lines and adjustments; existing rows stay untaxed.
  pgm.sql(String.raw`
    ALTER TABLE sales.invoices
      ADD COLUMN subtotal_amount numeric(20,6),
      ADD COLUMN tax_amount numeric(20,6) NOT NULL DEFAULT 0,
      ADD COLUMN tax_code_id uuid,
      ADD COLUMN tax_code text,
      ADD COLUMN tax_rate numeric(9,4);
    UPDATE sales.invoices SET subtotal_amount = total_amount WHERE subtotal_amount IS NULL;
    ALTER TABLE sales.invoices ALTER COLUMN subtotal_amount SET NOT NULL;
    ALTER TABLE sales.invoices
      ADD CONSTRAINT sales_invoices_amounts_check
        CHECK (subtotal_amount >= 0 AND tax_amount >= 0 AND total_amount = subtotal_amount + tax_amount),
      ADD CONSTRAINT sales_invoices_tax_check CHECK (
        (tax_code_id IS NULL AND tax_code IS NULL AND tax_rate IS NULL AND tax_amount = 0) OR
        (tax_code_id IS NOT NULL AND tax_code IS NOT NULL AND tax_rate IS NOT NULL
          AND tax_rate >= 0 AND tax_rate <= 100 AND tax_amount >= 0)
      ),
      ADD CONSTRAINT sales_invoices_tax_code_fk
        FOREIGN KEY (tenant_id, tax_code_id) REFERENCES taxes.tax_codes(tenant_id, id);

    ALTER TABLE sales.invoice_lines
      ADD COLUMN tax_code_id uuid,
      ADD COLUMN tax_code text,
      ADD COLUMN tax_rate numeric(9,4),
      ADD COLUMN tax_amount numeric(20,6) NOT NULL DEFAULT 0;
    ALTER TABLE sales.invoice_lines
      ADD CONSTRAINT sales_invoice_lines_tax_check CHECK (
        (tax_code_id IS NULL AND tax_code IS NULL AND tax_rate IS NULL AND tax_amount = 0) OR
        (tax_code_id IS NOT NULL AND tax_code IS NOT NULL AND tax_rate IS NOT NULL
          AND tax_rate >= 0 AND tax_rate <= 100 AND tax_amount >= 0)
      ),
      ADD CONSTRAINT sales_invoice_lines_tax_code_fk
        FOREIGN KEY (tenant_id, tax_code_id) REFERENCES taxes.tax_codes(tenant_id, id);

    ALTER TABLE procurement.invoices
      ADD COLUMN subtotal_amount numeric(20,6),
      ADD COLUMN tax_amount numeric(20,6) NOT NULL DEFAULT 0,
      ADD COLUMN tax_code_id uuid,
      ADD COLUMN tax_code text,
      ADD COLUMN tax_rate numeric(9,4);
    UPDATE procurement.invoices SET subtotal_amount = total_amount WHERE subtotal_amount IS NULL;
    ALTER TABLE procurement.invoices ALTER COLUMN subtotal_amount SET NOT NULL;
    ALTER TABLE procurement.invoices
      ADD CONSTRAINT procurement_invoices_amounts_check
        CHECK (subtotal_amount >= 0 AND tax_amount >= 0 AND total_amount = subtotal_amount + tax_amount),
      ADD CONSTRAINT procurement_invoices_tax_check CHECK (
        (tax_code_id IS NULL AND tax_code IS NULL AND tax_rate IS NULL AND tax_amount = 0) OR
        (tax_code_id IS NOT NULL AND tax_code IS NOT NULL AND tax_rate IS NOT NULL
          AND tax_rate >= 0 AND tax_rate <= 100 AND tax_amount >= 0)
      ),
      ADD CONSTRAINT procurement_invoices_tax_code_fk
        FOREIGN KEY (tenant_id, tax_code_id) REFERENCES taxes.tax_codes(tenant_id, id);

    ALTER TABLE procurement.invoice_lines
      ADD COLUMN tax_code_id uuid,
      ADD COLUMN tax_code text,
      ADD COLUMN tax_rate numeric(9,4),
      ADD COLUMN tax_amount numeric(20,6) NOT NULL DEFAULT 0;
    ALTER TABLE procurement.invoice_lines
      ADD CONSTRAINT procurement_invoice_lines_tax_check CHECK (
        (tax_code_id IS NULL AND tax_code IS NULL AND tax_rate IS NULL AND tax_amount = 0) OR
        (tax_code_id IS NOT NULL AND tax_code IS NOT NULL AND tax_rate IS NOT NULL
          AND tax_rate >= 0 AND tax_rate <= 100 AND tax_amount >= 0)
      ),
      ADD CONSTRAINT procurement_invoice_lines_tax_code_fk
        FOREIGN KEY (tenant_id, tax_code_id) REFERENCES taxes.tax_codes(tenant_id, id);

    ALTER TABLE adjustments.documents ADD COLUMN tax_amount numeric(20,6) NOT NULL DEFAULT 0;
    ALTER TABLE adjustments.documents DROP CONSTRAINT documents_check;
    ALTER TABLE adjustments.documents ADD CONSTRAINT documents_check CHECK (
      CASE WHEN kind IN ('supplier_debit','customer_credit')
        THEN quantity IS NULL AND invoice_id IS NOT NULL
          AND applied + refund_due = amount + tax_amount AND amount > 0 AND tax_amount >= 0
        ELSE quantity IS NOT NULL AND applied = 0 AND refund_due = 0 AND tax_amount = 0 END
    );
  `);

  // Views and adjustment snapshot expose effective tax on each billed line.
  pgm.sql(String.raw`
    ALTER VIEW adjustments.billed RENAME TO billed_pre_taxes;
    ALTER VIEW adjustments.available RENAME TO available_pre_taxes;
    REVOKE ALL ON adjustments.billed_pre_taxes, adjustments.available_pre_taxes FROM PUBLIC, erp_app;

    CREATE VIEW adjustments.billed WITH (security_invoker=true) AS
    SELECT i.tenant_id, 'purchase'::text AS side, i.id invoice_id,
      l.goods_receipt_line_id source_line_id, i.business_date, i.journal_entry_id,
      i.total_amount, i.supplier_reference label, round(l.quantity*l.unit_cost,6) line_total,
      trim(i.currency)::text currency, coalesce(l.tax_amount,0) line_tax,
      l.tax_code_id, l.tax_code, l.tax_rate
    FROM procurement.invoices i
    JOIN procurement.invoice_lines l ON l.tenant_id=i.tenant_id AND l.invoice_id=i.id
    WHERE i.status='posted'
    UNION ALL
    SELECT i.tenant_id, 'sales', i.id, l.shipment_line_id, i.business_date, i.journal_entry_id,
      i.total_amount, i.fiscal_year||'-'||i.invoice_number, round(l.quantity*l.unit_price,6),
      trim(i.currency)::text, coalesce(l.tax_amount,0), l.tax_code_id, l.tax_code, l.tax_rate
    FROM sales.invoices i
    JOIN sales.invoice_lines l ON l.tenant_id=i.tenant_id AND l.invoice_id=i.id
    WHERE i.status='posted';

    CREATE VIEW adjustments.available WITH (security_invoker=true) AS
    SELECT s.*, b.invoice_id, b.label, b.business_date invoice_date, b.journal_entry_id invoice_journal,
      b.total_amount, s.quantity - coalesce(r.qty,0) remaining,
      coalesce(r.qty,0) returned, coalesce(r.value,0) restored,
      b.line_total - coalesce(n.amount,0) adjustable,
      b.line_total, coalesce(b.line_tax,0) line_tax,
      b.tax_code_id, b.tax_code, b.tax_rate, b.currency,
      greatest(s.business_date,r.latest,b.business_date,n.latest) earliest
    FROM adjustments.sources s
    LEFT JOIN adjustments.billed b ON b.tenant_id=s.tenant_id AND b.side=s.side AND b.source_line_id=s.source_line_id
    LEFT JOIN LATERAL (
      SELECT sum(quantity) qty,sum(stock_value) value,max(business_date) latest
      FROM adjustments.documents d WHERE d.tenant_id=s.tenant_id AND d.source_line_id=s.source_line_id
      AND d.kind=s.side||'_return'
    ) r ON true
    LEFT JOIN LATERAL (
      SELECT sum(amount) amount,max(business_date) latest FROM adjustments.documents d
      WHERE d.tenant_id=s.tenant_id AND d.invoice_id=b.invoice_id AND d.source_line_id=s.source_line_id
        AND d.kind IN ('supplier_debit','customer_credit')
    ) n ON true;
    GRANT SELECT ON adjustments.billed, adjustments.available TO erp_app;

    ALTER FUNCTION adjustments.snapshot RENAME TO snapshot_pre_taxes;
    ALTER FUNCTION adjustments.record_document RENAME TO record_document_pre_taxes;
    ALTER FUNCTION adjustments.post RENAME TO post_pre_taxes;
    REVOKE ALL ON FUNCTION adjustments.snapshot_pre_taxes, adjustments.record_document_pre_taxes,
      adjustments.post_pre_taxes FROM PUBLIC, erp_app;

    CREATE FUNCTION adjustments.snapshot(d adjustments.documents) RETURNS jsonb
    LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
      SELECT jsonb_build_object('id',d.id,'kind',d.kind,'number',d.document_number,
        'fiscalYear',d.fiscal_year,'businessDate',d.business_date,'sourceId',d.source_id,
        'sourceLineId',d.source_line_id,'invoiceId',d.invoice_id,'returnId',d.return_id,
        'sourceLabel',d.source_label,'party',d.party,'description',d.description,'invoiceLabel',d.invoice_label,
        'quantity',d.quantity::text,'amount',d.amount::text,'taxAmount',d.tax_amount::text,
        'stockValue',d.stock_value::text,
        'applied',d.applied::text,'refundDue',d.refund_due::text,'reason',d.reason,
        'journalEntryId',d.journal_entry_id,'stockEntryId',d.stock_entry_id,'createdBy',d.created_by);
    $$;
    REVOKE ALL ON FUNCTION adjustments.snapshot(adjustments.documents) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION adjustments.snapshot(adjustments.documents) TO erp_app;

    CREATE FUNCTION adjustments.record_document(d adjustments.documents, corr uuid, req uuid)
    RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
    DECLARE payload jsonb; event_name text := 'adjustments.'||d.kind||'.posted';
    BEGIN
      d.id := gen_random_uuid();
      d.created_at := clock_timestamp();
      d.fiscal_year := extract(year from d.business_date);
      INSERT INTO finance.numbering_series(tenant_id,series,fiscal_year,next_number)
        VALUES(d.tenant_id,d.kind,d.fiscal_year,2)
        ON CONFLICT (tenant_id,series,fiscal_year) DO UPDATE
        SET next_number=finance.numbering_series.next_number+1
        RETURNING next_number-1 INTO d.document_number;
      INSERT INTO adjustments.documents (
        id,tenant_id,kind,fiscal_year,document_number,source_id,source_line_id,source_label,
        party,description,invoice_label,business_date,reason,invoice_id,return_id,stock_entry_id,
        journal_entry_id,quantity,amount,tax_amount,stock_value,applied,refund_due,created_by,created_at
      ) VALUES (
        d.id,d.tenant_id,d.kind,d.fiscal_year,d.document_number,d.source_id,d.source_line_id,
        d.source_label,d.party,d.description,d.invoice_label,d.business_date,d.reason,d.invoice_id,
        d.return_id,d.stock_entry_id,d.journal_entry_id,d.quantity,d.amount,d.tax_amount,
        d.stock_value,d.applied,d.refund_due,d.created_by,d.created_at
      );
      payload := adjustments.snapshot(d);
      PERFORM audit.append_event(gen_random_uuid(),d.tenant_id,d.created_by,event_name,d.kind,d.id,
        NULL,payload,d.reason,corr,req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,
        payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),d.tenant_id,event_name,1,d.kind,d.id,payload,clock_timestamp(),corr,req);
      RETURN payload;
    END;
    $$;
    REVOKE ALL ON FUNCTION adjustments.record_document FROM PUBLIC;
  `);

  // Returns and notes compute proportional tax relief from the original invoice line.
  pgm.sql(String.raw`
    CREATE FUNCTION adjustments.post(
      t uuid, actor uuid, k text, hash text, operation text, line_id uuid, expected_invoice uuid,
      dt date, units numeric, requested numeric, explanation text, corr uuid, req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
    DECLARE
      previous platform.idempotency_records%ROWTYPE;
      src adjustments.available%ROWTYPE;
      d adjustments.documents%ROWTYPE;
      purchase boolean := operation IN ('purchase_return','supplier_debit');
      physical boolean := operation IN ('purchase_return','sales_return');
      direction text := CASE WHEN purchase THEN 'purchase' ELSE 'sales' END;
      source uuid;
      locked_invoice uuid;
      result jsonb;
      linked jsonb;
      event jsonb;
      original numeric;
      original_journal uuid;
      bal inventory.stock_balances%ROWTYPE;
      delta numeric;
      price numeric;
      stock_no bigint;
      stock_payload jsonb;
      paid numeric;
      last_paid date;
      outstanding numeric;
      note_value numeric;
      note_kind text;
      prior_net numeric;
      prior_tax numeric;
      note_tax numeric;
      gross numeric;
      nonstock boolean;
      label text;
    BEGIN
      IF current_setting('app.tenant_id',true) IS DISTINCT FROM t::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=t AND user_id=actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'ADJUSTMENT_FORBIDDEN'; END IF;
      IF operation IS NULL OR operation NOT IN ('purchase_return','sales_return','supplier_debit','customer_credit')
        OR dt IS NULL OR explanation IS NULL OR length(trim(explanation)) NOT BETWEEN 3 AND 500
        OR k IS NULL OR length(k) NOT BETWEEN 1 AND 128 OR hash IS NULL
        OR (physical AND (units IS NULL OR units<=0 OR units>=1e14 OR units<>round(units,6) OR requested IS NOT NULL))
        OR (NOT physical AND (requested IS NULL OR requested<=0 OR requested>=1e14 OR requested<>round(requested,6)
          OR units IS NOT NULL OR expected_invoice IS NULL))
      THEN RAISE EXCEPTION 'INVALID_ADJUSTMENT'; END IF;

      INSERT INTO platform.idempotency_records(tenant_id,actor_id,idempotency_key,request_hash)
        VALUES(t,actor,k,hash) ON CONFLICT DO NOTHING;
      SELECT * INTO STRICT previous FROM platform.idempotency_records
        WHERE tenant_id=t AND actor_id=actor AND idempotency_key=k FOR UPDATE;
      IF previous.request_hash IS DISTINCT FROM hash THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
      IF previous.response IS NOT NULL THEN RETURN previous.response || '{"idempotentReplay":true}'::jsonb; END IF;

      IF purchase THEN
        SELECT r.id INTO source FROM procurement.goods_receipts r JOIN procurement.goods_receipt_lines l
          ON l.tenant_id=r.tenant_id AND l.receipt_id=r.id WHERE r.tenant_id=t AND l.id=line_id FOR UPDATE OF r;
        SELECT id INTO locked_invoice FROM procurement.invoices WHERE tenant_id=t AND receipt_id=source AND status='posted' FOR UPDATE;
      ELSE
        SELECT r.id INTO source FROM sales.shipments r JOIN sales.shipment_lines l
          ON l.tenant_id=r.tenant_id AND l.shipment_id=r.id WHERE r.tenant_id=t AND l.id=line_id FOR UPDATE OF r;
        SELECT id INTO locked_invoice FROM sales.invoices WHERE tenant_id=t AND shipment_id=source AND status='posted' FOR UPDATE;
      END IF;
      IF source IS NULL THEN RAISE EXCEPTION 'ADJUSTMENT_SOURCE_NOT_FOUND'; END IF;
      SELECT * INTO STRICT src FROM adjustments.available
        WHERE tenant_id=t AND side=direction AND source_id=source AND source_line_id=line_id;
      IF src.invoice_id IS DISTINCT FROM expected_invoice OR locked_invoice IS DISTINCT FROM expected_invoice
        THEN RAISE EXCEPTION 'ADJUSTMENT_SOURCE_CHANGED'; END IF;
      IF EXISTS (SELECT 1 FROM procurement.invoices WHERE purchase AND tenant_id=t AND receipt_id=source
        AND cancelled_on>dt) OR EXISTS (SELECT 1 FROM sales.invoices i JOIN finance.journal_entries j
        ON j.tenant_id=i.tenant_id AND j.id=i.reversal_journal_entry_id
        WHERE NOT purchase AND i.tenant_id=t AND i.shipment_id=source AND j.business_date>dt)
      THEN RAISE EXCEPTION 'ADJUSTMENT_DATE'; END IF;
      IF dt < src.earliest THEN RAISE EXCEPTION 'ADJUSTMENT_DATE'; END IF;
      IF EXISTS (SELECT 1 FROM finance.journal_entries WHERE tenant_id=t AND reverses_entry_id=src.invoice_journal)
        THEN RAISE EXCEPTION 'INVOICE_NOT_POSTED'; END IF;
      PERFORM 1 FROM finance.fiscal_periods WHERE tenant_id=t AND dt BETWEEN start_date AND end_date AND status='open' FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'CLOSED_PERIOD'; END IF;

      nonstock := src.item_id IS NULL OR src.warehouse_id IS NULL;
      d.tenant_id := t; d.created_by := actor; d.business_date := dt; d.reason := trim(explanation);
      d.kind := operation; d.source_id := source; d.source_line_id := line_id; d.invoice_id := src.invoice_id;
      d.source_label := src.fiscal_year||'-'||src.source_number||' / '||src.line_number;
      d.party := src.party; d.description := src.description; d.invoice_label := src.label;
      d.applied := 0; d.refund_due := 0; d.stock_value := 0; d.tax_amount := 0;
      label := replace(operation,'_',' ')||' against '||src.fiscal_year||'-'||src.source_number||' line '||src.line_number;
      IF physical THEN
        IF src.item_id IS NULL THEN RAISE EXCEPTION 'NOT_RETURNABLE'; END IF;
        IF units > src.remaining THEN RAISE EXCEPTION 'RETURN_EXCEEDS_SOURCE'; END IF;
        d.quantity := units;
        d.amount := round(src.remaining*src.price,6)-round((src.remaining-units)*src.price,6);
        IF NOT nonstock THEN
          SELECT abs(l.line_value),e.journal_entry_id INTO original,original_journal
          FROM platform.idempotency_records i
          JOIN inventory.stock_entries e ON e.tenant_id=i.tenant_id AND e.id=(i.response #>> '{entry,id}')::uuid
          JOIN inventory.stock_entry_lines l ON l.tenant_id=e.tenant_id AND l.entry_id=e.id
          WHERE i.tenant_id=t AND i.actor_id=src.created_by AND i.idempotency_key=
            (CASE WHEN purchase THEN 'procurement-receipt:' ELSE 'sales-shipment:' END)||source
            AND l.line_number=src.stock_line AND l.item_id=src.item_id AND l.warehouse_id=src.warehouse_id
            AND l.quantity=CASE WHEN purchase THEN src.quantity ELSE -src.quantity END;
          IF original IS NULL OR EXISTS(SELECT 1 FROM finance.journal_entries WHERE tenant_id=t AND reverses_entry_id=original_journal)
            THEN RAISE EXCEPTION 'RETURN_COST_MISSING'; END IF;
          INSERT INTO inventory.numbering_series(tenant_id,series,fiscal_year,next_number)
            VALUES(t,'stock',extract(year from dt),2)
            ON CONFLICT (tenant_id,series,fiscal_year) DO UPDATE SET next_number=inventory.numbering_series.next_number+1
            RETURNING next_number-1 INTO stock_no;
          SELECT * INTO STRICT bal FROM inventory.stock_balances
            WHERE tenant_id=t AND item_id=src.item_id AND warehouse_id=src.warehouse_id FOR UPDATE;
          IF bal.stock_value IS NULL THEN RAISE EXCEPTION 'STOCK_OPENING_REQUIRED'; END IF;
          IF dt < bal.last_movement_date THEN RAISE EXCEPTION 'STOCK_DATE_ORDER'; END IF;
          IF purchase THEN
            IF bal.quantity < units THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK'; END IF;
            d.stock_value := CASE WHEN bal.quantity=units THEN bal.stock_value
              ELSE round(bal.stock_value::numeric(60,36)*units/bal.quantity,6) END;
            price := round(bal.stock_value::numeric(60,36)/bal.quantity,6);
            delta := -units;
          ELSE
            d.stock_value := round(original::numeric(60,36)*(src.returned+units)/src.quantity,6)-src.restored;
            price := round(original::numeric(60,36)/src.quantity,6);
            delta := units;
          END IF;
          UPDATE inventory.stock_balances SET quantity=quantity+delta,
            stock_value=stock_value+CASE WHEN purchase THEN -d.stock_value ELSE d.stock_value END,
            last_movement_date=dt,updated_at=now()
            WHERE tenant_id=t AND item_id=src.item_id AND warehouse_id=src.warehouse_id;
          note_value := CASE WHEN src.invoice_id IS NULL THEN d.amount ELSE least(d.amount,src.adjustable) END;
          d.journal_entry_id := adjustments.journal(t,actor,dt,label,CASE WHEN purchase
            THEN jsonb_build_object('2100',note_value,'1200',-d.stock_value,'5200',d.stock_value-note_value)
            ELSE jsonb_build_object('1200',d.stock_value,'5000',-d.stock_value) END,corr,req);
          d.stock_entry_id := gen_random_uuid();
          INSERT INTO inventory.stock_entries(id,tenant_id,entry_number,fiscal_year,business_date,
            entry_type,description,reference,created_by,journal_entry_id)
          VALUES(d.stock_entry_id,t,stock_no,extract(year from dt),dt,CASE WHEN purchase THEN 'issue' ELSE 'receipt' END,
            label,operation||':'||source,actor,d.journal_entry_id);
          INSERT INTO inventory.stock_entry_lines(id,tenant_id,entry_id,line_number,item_id,warehouse_id,
            quantity,unit_cost,description,line_value)
          VALUES(gen_random_uuid(),t,d.stock_entry_id,1,src.item_id,src.warehouse_id,delta,price,d.reason,
            CASE WHEN purchase THEN -d.stock_value ELSE d.stock_value END);
          stock_payload := inventory.entry_json(t,d.stock_entry_id);
          PERFORM audit.append_event(gen_random_uuid(),t,actor,'inventory.stock.posted','stock_entry',d.stock_entry_id,
            NULL,stock_payload,d.reason,corr,req);
          INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,
            payload,occurred_at,correlation_id,causation_id)
          VALUES(gen_random_uuid(),t,'inventory.stock.posted',1,'stock_entry',d.stock_entry_id,stock_payload,clock_timestamp(),corr,req);
        END IF;
        event := adjustments.record_document(d,corr,req);
        note_value := CASE WHEN src.invoice_id IS NOT NULL THEN least(d.amount,src.adjustable) END;
      ELSE
        IF requested > src.adjustable THEN RAISE EXCEPTION 'NOTE_EXCEEDS_SOURCE'; END IF;
        note_value := requested;
      END IF;

      IF note_value > 0 THEN
        IF purchase THEN
          SELECT coalesce(sum(amount),0),max(business_date) INTO paid,last_paid FROM procurement.supplier_payments
            WHERE tenant_id=t AND invoice_id=src.invoice_id;
        ELSE
          SELECT coalesce(sum(amount),0),max(business_date) INTO paid,last_paid FROM sales.customer_receipts
            WHERE tenant_id=t AND invoice_id=src.invoice_id;
        END IF;
        IF dt < last_paid THEN RAISE EXCEPTION 'ADJUSTMENT_DATE'; END IF;
        note_kind := CASE WHEN purchase THEN 'supplier_debit' ELSE 'customer_credit' END;
        SELECT coalesce(sum(amount),0),coalesce(sum(tax_amount),0) INTO prior_net,prior_tax
          FROM adjustments.documents WHERE tenant_id=t AND invoice_id=src.invoice_id
            AND source_line_id=line_id AND kind=note_kind;
        IF src.tax_code_id IS NOT NULL AND src.line_total IS NOT NULL AND src.line_total > 0 THEN
          note_tax := round(src.line_tax::numeric(60,36) * (prior_net + note_value) / src.line_total, 6) - prior_tax;
        ELSE
          note_tax := 0;
        END IF;
        IF note_tax < 0 THEN note_tax := 0; END IF;
        gross := note_value + note_tax;
        SELECT coalesce(src.total_amount,0)-paid-coalesce(sum(applied),0) INTO outstanding
          FROM adjustments.documents WHERE tenant_id=t AND invoice_id=src.invoice_id AND kind=note_kind;
        IF outstanding < 0 THEN outstanding := 0; END IF;
        d.kind := note_kind;
        d.quantity := NULL; d.stock_entry_id := NULL; d.stock_value := 0;
        d.return_id := (event->>'id')::uuid; d.amount := note_value; d.tax_amount := note_tax;
        d.applied := least(gross,outstanding); d.refund_due := gross-d.applied;
        label := replace(d.kind,'_',' ')||' for invoice '||src.label;
        IF purchase THEN
          d.journal_entry_id := adjustments.journal(t,actor,dt,label,
            jsonb_build_object('2000',d.applied,'1150',d.refund_due,
              CASE WHEN nonstock THEN '5100' WHEN physical THEN '2100' ELSE '5200' END,-note_value,
              '1300',-note_tax),corr,req);
        ELSE
          d.journal_entry_id := adjustments.journal(t,actor,dt,label,
            jsonb_build_object('4000',note_value,'2300',note_tax,
              '1100',-d.applied,'2200',-d.refund_due),corr,req);
        END IF;
        linked := adjustments.record_document(d,corr,req);
        IF src.tax_code_id IS NOT NULL THEN
          INSERT INTO taxes.tax_ledger (
            id,tenant_id,direction,source_type,source_id,source_label,party,business_date,
            currency,tax_code_id,tax_code,tax_rate,taxable_amount,tax_amount,journal_entry_id,created_by
          ) VALUES (
            gen_random_uuid(),t,CASE WHEN purchase THEN 'input' ELSE 'output' END,d.kind,
            (linked->>'id')::uuid,(linked->>'fiscalYear')||'-'||(linked->>'number'),
            src.party,dt,src.currency,src.tax_code_id,src.tax_code,src.tax_rate,
            -note_value,-note_tax,d.journal_entry_id,actor
          );
        END IF;
      END IF;
      result := jsonb_build_object('document',coalesce(event,linked),'note',CASE WHEN physical THEN linked END,
        'idempotentReplay',false);
      UPDATE platform.idempotency_records SET response=result WHERE tenant_id=t AND actor_id=actor AND idempotency_key=k;
      RETURN result;
    END;
    $$;
    REVOKE ALL ON FUNCTION adjustments.post(uuid,uuid,text,text,text,uuid,uuid,date,numeric,numeric,text,uuid,uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION adjustments.post(uuid,uuid,text,text,text,uuid,uuid,date,numeric,numeric,text,uuid,uuid) TO erp_app;
  `);

  // Sales invoice read model with tax totals, line tax snapshots and ledger-based settlement.
  pgm.sql(String.raw`
    ALTER FUNCTION sales.invoice_json RENAME TO invoice_json_pre_taxes;
    REVOKE ALL ON FUNCTION sales.invoice_json_pre_taxes FROM PUBLIC, erp_app;
    CREATE FUNCTION sales.invoice_json(p_tenant_id uuid, p_invoice_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY INVOKER
    SET search_path = pg_catalog, sales
    AS $$
      SELECT jsonb_build_object(
        'id', i.id,
        'invoiceNumber', i.invoice_number,
        'fiscalYear', i.fiscal_year,
        'shipmentId', i.shipment_id,
        'salesOrderId', i.sales_order_id,
        'customerId', i.customer_id,
        'businessDate', i.business_date::text,
        'dueDate', i.due_date::text,
        'currency', trim(i.currency),
        'status', i.status,
        'subtotalAmount', i.subtotal_amount::text,
        'taxAmount', i.tax_amount::text,
        'taxCodeId', i.tax_code_id,
        'taxCode', i.tax_code,
        'taxRate', i.tax_rate::text,
        'totalAmount', i.total_amount::text,
        'amountPaid', COALESCE(paid.amount, 0)::numeric(20,6)::text,
        'amountAdjusted', coalesce(notes.amount,0)::numeric(20,6)::text,
        'refundDue', coalesce(notes.refunds,0)::numeric(20,6)::text,
        'amountOutstanding', CASE WHEN i.status = 'posted'
          THEN (i.total_amount - COALESCE(paid.amount, 0) - coalesce(notes.applied,0))::numeric(20,6)::text
          ELSE '0.000000' END,
        'journalEntryId', i.journal_entry_id,
        'reversalJournalEntryId', i.reversal_journal_entry_id,
        'createdBy', i.created_by,
        'createdAt', to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'cancelledBy', i.cancelled_by,
        'cancelledAt', CASE WHEN i.cancelled_at IS NULL THEN NULL ELSE
          to_char(i.cancelled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END,
        'cancelReason', i.cancel_reason,
        'lines', COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id', l.id,
              'lineNumber', l.line_number,
              'shipmentLineId', l.shipment_line_id,
              'itemId', l.item_id,
              'description', l.description,
              'quantity', l.quantity::text,
              'unitPrice', l.unit_price::text,
              'lineTotal', round(l.quantity * l.unit_price, 6)::text,
              'taxCodeId', l.tax_code_id,
              'taxCode', l.tax_code,
              'taxRate', l.tax_rate::text,
              'taxAmount', l.tax_amount::text
            ) ORDER BY l.line_number
          ) FILTER (WHERE l.id IS NOT NULL),
          '[]'::jsonb
        )
      )
      FROM sales.invoices i
      LEFT JOIN sales.invoice_lines l
        ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id
      LEFT JOIN (
        SELECT tenant_id, invoice_id, sum(amount) AS amount
        FROM sales.customer_receipts
        GROUP BY tenant_id, invoice_id
      ) paid ON paid.tenant_id = i.tenant_id AND paid.invoice_id = i.id
      LEFT JOIN LATERAL (
        SELECT sum(amount + tax_amount) amount,sum(applied) applied,sum(refund_due) refunds
        FROM adjustments.documents
        WHERE tenant_id=i.tenant_id AND invoice_id=i.id AND kind='customer_credit'
      ) notes ON true
      WHERE i.tenant_id = p_tenant_id AND i.id = p_invoice_id
      GROUP BY i.id, paid.amount, notes.amount, notes.applied, notes.refunds;
    $$;
    REVOKE ALL ON FUNCTION sales.invoice_json FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION sales.invoice_json TO erp_app;
  `);

  // Sales invoice posting posts output tax, resolves effective rates and records the tax ledger.
  pgm.sql(String.raw`
    ALTER FUNCTION sales.post_invoice RENAME TO post_invoice_pre_taxes;
    REVOKE ALL ON FUNCTION sales.post_invoice_pre_taxes FROM PUBLIC, erp_app;
    CREATE FUNCTION sales.post_invoice(
      p_invoice_id uuid,
      p_audit_event_id uuid,
      p_outbox_event_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_idempotency_key text,
      p_request_hash text,
      p_shipment_id uuid,
      p_business_date date,
      p_due_date date,
      p_correlation_id uuid,
      p_request_id uuid,
      p_tax_code_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, sales, finance, audit, events, public
    AS $$
    DECLARE
      v_existing_hash text;
      v_existing_response jsonb;
      v_shipment record;
      v_receivable_account_id uuid;
      v_revenue_account_id uuid;
      v_tax_account_id uuid;
      v_tax_code_id uuid;
      v_tax_code text;
      v_tax_rate numeric(9,4);
      v_subtotal numeric(20,6);
      v_tax numeric(20,6);
      v_total numeric(20,6);
      v_due_date date;
      v_fiscal_year integer;
      v_invoice_number bigint;
      v_journal_entry_id uuid := public.gen_random_uuid();
      v_journal_lines jsonb;
      v_invoice jsonb;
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

      SELECT s.id, s.order_id, o.customer_id, o.currency, c.payment_terms_days, c.name AS customer_name
      INTO v_shipment
      FROM sales.shipments s
      JOIN sales.sales_orders o
        ON o.tenant_id = s.tenant_id AND o.id = s.order_id
      JOIN sales.customers c
        ON c.tenant_id = s.tenant_id AND c.id = o.customer_id
      WHERE s.tenant_id = p_tenant_id AND s.id = p_shipment_id
      FOR UPDATE OF s;

      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SHIPMENT_NOT_FOUND';
      END IF;

      IF EXISTS (
        SELECT 1 FROM sales.invoices
        WHERE tenant_id = p_tenant_id AND shipment_id = p_shipment_id AND status = 'posted'
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SHIPMENT_ALREADY_INVOICED';
      END IF;

      IF EXISTS (SELECT 1 FROM adjustments.documents WHERE tenant_id=p_tenant_id
        AND source_id=p_shipment_id AND kind='sales_return'
        AND business_date>p_business_date) THEN RAISE EXCEPTION 'ADJUSTMENT_DATE'; END IF;
      v_due_date := COALESCE(p_due_date, p_business_date + v_shipment.payment_terms_days);
      IF v_due_date < p_business_date THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_DUE_DATE';
      END IF;

      SELECT id INTO v_receivable_account_id
      FROM finance.accounts
      WHERE tenant_id = p_tenant_id AND code = '1100' AND type='asset' AND is_active;
      SELECT id INTO v_revenue_account_id
      FROM finance.accounts
      WHERE tenant_id = p_tenant_id AND code = '4000' AND type='revenue' AND is_active;
      IF v_receivable_account_id IS NULL OR v_revenue_account_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ACCOUNT_MAPPING_MISSING';
      END IF;

      IF p_tax_code_id IS NOT NULL THEN
        SELECT code INTO v_tax_code FROM taxes.tax_codes
        WHERE tenant_id = p_tenant_id AND id = p_tax_code_id AND is_active FOR SHARE;
        IF NOT FOUND THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_TAX_CODE';
        END IF;
        SELECT rate INTO v_tax_rate FROM taxes.tax_rates
        WHERE tenant_id = p_tenant_id AND tax_code_id = p_tax_code_id
          AND effective_from <= p_business_date
          AND (effective_to IS NULL OR effective_to >= p_business_date);
        IF NOT FOUND THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TAX_RATE_MISSING';
        END IF;
        v_tax_code_id := p_tax_code_id;
      END IF;

      SELECT COALESCE(sum(round(l.quantity * l.unit_price, 6)), 0),
             COALESCE(sum(CASE WHEN v_tax_rate IS NOT NULL
               THEN round(round(l.quantity * l.unit_price, 6) * v_tax_rate * 0.01, 6)
               ELSE 0 END), 0)
      INTO v_subtotal, v_tax
      FROM adjustments.net_shipments l
      WHERE l.tenant_id = p_tenant_id AND l.shipment_id = p_shipment_id;

      IF v_subtotal <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_INVOICE_LINES';
      END IF;
      v_total := v_subtotal + v_tax;

      IF v_tax <> 0 THEN
        SELECT id INTO v_tax_account_id FROM finance.accounts
        WHERE tenant_id = p_tenant_id AND code = '2300' AND type = 'liability' AND is_active;
        IF v_tax_account_id IS NULL THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ACCOUNT_MAPPING_MISSING';
        END IF;
      END IF;

      v_fiscal_year := EXTRACT(YEAR FROM p_business_date)::integer;
      INSERT INTO sales.numbering_series (tenant_id, series, fiscal_year, next_number)
      VALUES (p_tenant_id, 'sales_invoice', v_fiscal_year, 1)
      ON CONFLICT (tenant_id, series, fiscal_year) DO NOTHING;
      UPDATE sales.numbering_series
      SET next_number = next_number + 1
      WHERE tenant_id = p_tenant_id AND series = 'sales_invoice' AND fiscal_year = v_fiscal_year
      RETURNING next_number - 1 INTO v_invoice_number;

      INSERT INTO sales.invoices (
        id, tenant_id, invoice_number, fiscal_year, shipment_id, sales_order_id,
        customer_id, business_date, due_date, currency, status,
        subtotal_amount, tax_amount, tax_code_id, tax_code, tax_rate, total_amount,
        journal_entry_id, created_by
      ) VALUES (
        p_invoice_id, p_tenant_id, v_invoice_number, v_fiscal_year, p_shipment_id,
        v_shipment.order_id, v_shipment.customer_id, p_business_date, v_due_date,
        v_shipment.currency, 'posted',
        v_subtotal, v_tax, v_tax_code_id, v_tax_code, v_tax_rate, v_total,
        v_journal_entry_id, p_actor_id
      );

      INSERT INTO sales.invoice_lines (
        id, tenant_id, invoice_id, line_number, shipment_line_id, item_id,
        description, quantity, unit_price, tax_code_id, tax_code, tax_rate, tax_amount
      )
      SELECT public.gen_random_uuid(), p_tenant_id, p_invoice_id, l.line_number,
             l.id, l.item_id, l.description, l.quantity, l.unit_price,
             v_tax_code_id, v_tax_code, v_tax_rate,
             CASE WHEN v_tax_rate IS NULL THEN 0
               ELSE round(round(l.quantity * l.unit_price, 6) * v_tax_rate * 0.01, 6) END
      FROM adjustments.net_shipments l
      WHERE l.tenant_id = p_tenant_id AND l.shipment_id = p_shipment_id
        AND l.quantity > 0
      ORDER BY l.line_number;

      v_journal_lines := jsonb_build_array(
        jsonb_build_object(
          'account_id', v_receivable_account_id,
          'debit', v_total::text,
          'credit', '0',
          'description', left(
            'Accounts receivable — invoice ' || v_fiscal_year::text || '-' || v_invoice_number::text, 500
          )
        ),
        jsonb_build_object(
          'account_id', v_revenue_account_id,
          'debit', '0',
          'credit', v_subtotal::text,
          'description', left(
            'Revenue — invoice ' || v_fiscal_year::text || '-' || v_invoice_number::text, 500
          )
        )
      );
      IF v_tax <> 0 THEN
        v_journal_lines := v_journal_lines || jsonb_build_object(
          'account_id', v_tax_account_id,
          'debit', '0',
          'credit', v_tax::text,
          'description', left(
            'Output tax — invoice ' || v_fiscal_year::text || '-' || v_invoice_number::text, 500
          )
        );
      END IF;

      PERFORM finance.post_journal(
        v_journal_entry_id,
        public.gen_random_uuid(),
        public.gen_random_uuid(),
        p_tenant_id,
        p_actor_id,
        'sales-invoice:' || p_invoice_id::text,
        encode(digest('sales-invoice:' || p_invoice_id::text, 'sha256'), 'hex'),
        p_business_date,
        left(
          'Sales invoice ' || v_fiscal_year::text || '-' || v_invoice_number::text, 500
        ),
        v_shipment.currency,
        v_journal_lines,
        NULL,
        NULL,
        p_correlation_id,
        p_request_id
      );

      IF v_tax_code_id IS NOT NULL THEN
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
      END IF;

      v_invoice := sales.invoice_json(p_tenant_id, p_invoice_id);

      PERFORM audit.append_event(
        p_audit_event_id, p_tenant_id, p_actor_id,
        'sales.invoice.posted', 'sales_invoice', p_invoice_id,
        NULL, v_invoice, 'Sales invoice posted', p_correlation_id, p_request_id
      );
      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'sales.invoice.posted', 1,
        'sales_invoice', p_invoice_id, v_invoice, clock_timestamp(),
        p_correlation_id, p_request_id
      );

      v_response := jsonb_build_object(
        'invoice', v_invoice,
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
    REVOKE ALL ON FUNCTION sales.post_invoice FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION sales.post_invoice TO erp_app;
  `);

  // Customer receipts cannot settle into the input-tax-credit asset account.
  pgm.sql(String.raw`
    ALTER FUNCTION sales.post_customer_receipt RENAME TO post_customer_receipt_pre_taxes;
    REVOKE ALL ON FUNCTION sales.post_customer_receipt_pre_taxes FROM PUBLIC, erp_app;
    CREATE FUNCTION sales.post_customer_receipt(
      p_receipt_id uuid,
      p_audit_event_id uuid,
      p_outbox_event_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_idempotency_key text,
      p_request_hash text,
      p_invoice_id uuid,
      p_business_date date,
      p_account_id uuid,
      p_amount numeric,
      p_reference text,
      p_correlation_id uuid,
      p_request_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, sales, finance, audit, events, public
    AS $$
    DECLARE
      v_existing_hash text;
      v_existing_response jsonb;
      v_invoice sales.invoices%ROWTYPE;
      v_receivable_account_id uuid;
      v_paid numeric(20,6);
      v_outstanding numeric(20,6);
      v_receipt_number bigint;
      v_fiscal_year integer;
      v_journal_entry_id uuid := public.gen_random_uuid();
      v_receipt jsonb;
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

      SELECT * INTO v_invoice
      FROM sales.invoices
      WHERE tenant_id = p_tenant_id AND id = p_invoice_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVOICE_NOT_FOUND';
      END IF;
      IF v_invoice.status <> 'posted' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVOICE_NOT_POSTED';
      END IF;

      IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_RECEIPT_AMOUNT';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM finance.accounts
        WHERE tenant_id = p_tenant_id AND id = p_account_id
          AND is_active AND type = 'asset' AND code NOT IN ('1150','1200','1300')
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_ACCOUNT';
      END IF;

      SELECT id INTO v_receivable_account_id
      FROM finance.accounts
      WHERE tenant_id = p_tenant_id AND code = '1100' AND type='asset' AND is_active;
      IF v_receivable_account_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ACCOUNT_MAPPING_MISSING';
      END IF;

      SELECT COALESCE(sum(amount), 0) INTO v_paid
      FROM sales.customer_receipts
      WHERE tenant_id = p_tenant_id AND invoice_id = p_invoice_id;
      SELECT v_invoice.total_amount - v_paid - coalesce(sum(applied),0) INTO v_outstanding
      FROM adjustments.documents WHERE tenant_id=p_tenant_id AND invoice_id=p_invoice_id AND kind='customer_credit';

      IF p_amount > v_outstanding THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'RECEIPT_OVERPAYMENT';
      END IF;

      v_fiscal_year := EXTRACT(YEAR FROM p_business_date)::integer;
      INSERT INTO sales.numbering_series (tenant_id, series, fiscal_year, next_number)
      VALUES (p_tenant_id, 'customer_receipt', v_fiscal_year, 1)
      ON CONFLICT (tenant_id, series, fiscal_year) DO NOTHING;
      UPDATE sales.numbering_series
      SET next_number = next_number + 1
      WHERE tenant_id = p_tenant_id AND series = 'customer_receipt' AND fiscal_year = v_fiscal_year
      RETURNING next_number - 1 INTO v_receipt_number;

      INSERT INTO sales.customer_receipts (
        id, tenant_id, receipt_number, fiscal_year, invoice_id, customer_id,
        business_date, account_id, amount, reference, journal_entry_id, created_by
      ) VALUES (
        p_receipt_id, p_tenant_id, v_receipt_number, v_fiscal_year, p_invoice_id,
        v_invoice.customer_id, p_business_date, p_account_id, p_amount, p_reference,
        v_journal_entry_id, p_actor_id
      );

      PERFORM finance.post_journal(
        v_journal_entry_id,
        public.gen_random_uuid(),
        public.gen_random_uuid(),
        p_tenant_id,
        p_actor_id,
        'sales-receipt:' || p_receipt_id::text,
        encode(digest('sales-receipt:' || p_receipt_id::text, 'sha256'), 'hex'),
        p_business_date,
        left(
          'Customer receipt ' || v_fiscal_year::text || '-' || v_receipt_number::text
            || ' for invoice ' || v_invoice.fiscal_year::text || '-' || v_invoice.invoice_number::text,
          500
        ),
        v_invoice.currency,
        jsonb_build_array(
          jsonb_build_object(
            'account_id', p_account_id,
            'debit', p_amount::text,
            'credit', '0',
            'description', left(
              'Customer receipt — invoice ' || v_invoice.fiscal_year::text || '-' || v_invoice.invoice_number::text,
              500
            )
          ),
          jsonb_build_object(
            'account_id', v_receivable_account_id,
            'debit', '0',
            'credit', p_amount::text,
            'description', left(
              'Accounts receivable — invoice ' || v_invoice.fiscal_year::text || '-' || v_invoice.invoice_number::text,
              500
            )
          )
        ),
        NULL,
        NULL,
        p_correlation_id,
        p_request_id
      );

      v_receipt := sales.receipt_json(p_tenant_id, p_receipt_id);

      PERFORM audit.append_event(
        p_audit_event_id, p_tenant_id, p_actor_id,
        'sales.customer_receipt.posted', 'customer_receipt', p_receipt_id,
        NULL, v_receipt, 'Customer receipt posted', p_correlation_id, p_request_id
      );
      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'sales.customer_receipt.posted', 1,
        'customer_receipt', p_receipt_id, v_receipt, clock_timestamp(),
        p_correlation_id, p_request_id
      );

      v_response := jsonb_build_object(
        'receipt', v_receipt,
        'invoiceOutstandingAmount', (v_outstanding - p_amount)::text,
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
    REVOKE ALL ON FUNCTION sales.post_customer_receipt FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION sales.post_customer_receipt TO erp_app;
  `);

  // Recoverable purchase tax stays out of inventory and receipt clearing.
  pgm.sql(String.raw`
    ALTER FUNCTION procurement.invoice_json RENAME TO invoice_json_pre_taxes;
    REVOKE ALL ON FUNCTION procurement.invoice_json_pre_taxes FROM PUBLIC, erp_app;
    CREATE FUNCTION procurement.invoice_json(p_tenant_id uuid, p_invoice_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY INVOKER
    SET search_path = pg_catalog, procurement
    AS $$
      SELECT jsonb_build_object(
        'id', i.id,
        'supplierReference', i.supplier_reference,
        'invoiceNumber', i.invoice_number,
        'fiscalYear', i.fiscal_year,
        'receiptId', i.receipt_id,
        'purchaseOrderId', i.purchase_order_id,
        'supplierId', i.supplier_id,
        'businessDate', i.business_date::text,
        'dueDate', i.due_date::text,
        'currency', trim(i.currency),
        'status', i.status,
        'subtotalAmount', i.subtotal_amount::text, 'taxAmount', i.tax_amount::text,
        'taxCodeId', i.tax_code_id, 'taxCode', i.tax_code, 'taxRate', i.tax_rate::text,
        'totalAmount', i.total_amount::text,
        'amountPaid', COALESCE(paid.amount, 0)::numeric(20,6)::text,
        'amountAdjusted', coalesce(notes.amount,0)::numeric(20,6)::text,
        'refundDue', coalesce(notes.refunds,0)::numeric(20,6)::text,
        'amountOutstanding', CASE WHEN i.status = 'posted'
          THEN (i.total_amount - COALESCE(paid.amount, 0) - coalesce(notes.applied,0))::numeric(20,6)::text
          ELSE '0.000000' END,
        'journalEntryId', i.journal_entry_id,
        'reversalJournalEntryId', i.reversal_journal_entry_id,
        'createdBy', i.created_by,
        'createdAt', to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'cancelledBy', i.cancelled_by,
        'cancelledAt', CASE WHEN i.cancelled_at IS NULL THEN NULL ELSE
          to_char(i.cancelled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END,
        'cancelReason', i.cancel_reason,
        'lines', COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id', l.id,
              'lineNumber', l.line_number,
              'receiptLineId', l.goods_receipt_line_id,
              'itemId', l.item_id,
              'description', l.description,
              'quantity', l.quantity::text,
              'unitCost', l.unit_cost::text,
              'taxCodeId', l.tax_code_id, 'taxCode', l.tax_code,
              'taxRate', l.tax_rate::text, 'taxAmount', l.tax_amount::text,
              'lineTotal', round(l.quantity * l.unit_cost, 6)::text
            ) ORDER BY l.line_number
          ) FILTER (WHERE l.id IS NOT NULL),
          '[]'::jsonb
        )
      )
      FROM procurement.invoices i
      LEFT JOIN procurement.invoice_lines l
        ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id
      LEFT JOIN (
        SELECT tenant_id, invoice_id, sum(amount) AS amount
        FROM procurement.supplier_payments
        GROUP BY tenant_id, invoice_id
      ) paid ON paid.tenant_id = i.tenant_id AND paid.invoice_id = i.id
      LEFT JOIN LATERAL (
        SELECT sum(amount + tax_amount) amount,sum(applied) applied,sum(refund_due) refunds FROM adjustments.documents
        WHERE tenant_id=i.tenant_id AND invoice_id=i.id AND kind='supplier_debit'
      ) notes ON true
      WHERE i.tenant_id = p_tenant_id AND i.id = p_invoice_id
      GROUP BY i.id, paid.amount, notes.amount, notes.applied, notes.refunds;
    $$;
    REVOKE ALL ON FUNCTION procurement.invoice_json FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION procurement.invoice_json TO erp_app;

    ALTER FUNCTION procurement.post_invoice RENAME TO post_invoice_pre_taxes;
    REVOKE ALL ON FUNCTION procurement.post_invoice_pre_taxes FROM PUBLIC, erp_app;
    CREATE FUNCTION procurement.post_invoice(
      p_invoice_id uuid,
      p_audit_event_id uuid,
      p_outbox_event_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_idempotency_key text,
      p_request_hash text,
      p_receipt_id uuid,
      p_business_date date,
      p_due_date date,
      p_supplier_reference text,
      p_correlation_id uuid,
      p_request_id uuid,
      p_tax_code_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, procurement, finance, audit, events, public
    AS $$
    DECLARE
      v_existing_hash text;
      v_existing_response jsonb;
      v_goods_receipt record;
      v_payable_account_id uuid;
      v_grni uuid;
      v_expense uuid;
      v_tax_code text;
      v_tax_rate numeric(9,4);
      v_tax_account_id uuid;
      v_tax_code_id uuid;
      v_subtotal numeric(20,6);
      v_tax numeric(20,6);
      v_stock numeric(20,6);
      v_nonstock numeric(20,6);
      v_lines jsonb := '[]'::jsonb;
      v_total numeric(20,6);
      v_due_date date;
      v_fiscal_year integer;
      v_invoice_number bigint;
      v_journal_entry_id uuid := public.gen_random_uuid();
      v_invoice jsonb;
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

      SELECT s.id, s.created_by, s.business_date, s.order_id, o.supplier_id, o.currency, c.payment_terms_days, c.name AS supplier_name
      INTO v_goods_receipt
      FROM procurement.goods_receipts s
      JOIN procurement.purchase_orders o
        ON o.tenant_id = s.tenant_id AND o.id = s.order_id
      JOIN procurement.suppliers c
        ON c.tenant_id = s.tenant_id AND c.id = o.supplier_id
      WHERE s.tenant_id = p_tenant_id AND s.id = p_receipt_id
      FOR UPDATE OF s;

      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'GOODS_RECEIPT_NOT_FOUND';
      END IF;

      IF EXISTS (
        SELECT 1 FROM procurement.invoices
        WHERE tenant_id = p_tenant_id AND receipt_id = p_receipt_id AND status = 'posted'
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'GOODS_RECEIPT_ALREADY_INVOICED';
      END IF;

      IF EXISTS (SELECT 1 FROM procurement.invoices WHERE tenant_id = p_tenant_id
        AND (receipt_id = p_receipt_id OR (supplier_id = v_goods_receipt.supplier_id
          AND lower(supplier_reference) = lower(trim(p_supplier_reference))))
        AND cancelled_on > p_business_date) THEN RAISE EXCEPTION 'AP_DATE_ORDER'; END IF;
      IF p_business_date < v_goods_receipt.business_date THEN RAISE EXCEPTION 'AP_DATE_ORDER'; END IF;
      IF p_supplier_reference IS NULL OR length(trim(p_supplier_reference)) NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'INVALID_SUPPLIER_REFERENCE';
      END IF;
      IF EXISTS (SELECT 1 FROM adjustments.documents WHERE tenant_id=p_tenant_id
        AND source_id=p_receipt_id AND kind='purchase_return'
        AND business_date>p_business_date) THEN RAISE EXCEPTION 'ADJUSTMENT_DATE'; END IF;
      v_due_date := COALESCE(p_due_date, p_business_date + v_goods_receipt.payment_terms_days);
      IF v_due_date < p_business_date THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_DUE_DATE';
      END IF;

      SELECT id INTO v_payable_account_id
      FROM finance.accounts
      WHERE tenant_id = p_tenant_id AND code = '2000' AND type = 'liability' AND is_active;
      IF p_tax_code_id IS NOT NULL THEN
        SELECT code INTO v_tax_code FROM taxes.tax_codes
        WHERE tenant_id = p_tenant_id AND id = p_tax_code_id AND is_active FOR SHARE;
        IF NOT FOUND THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_TAX_CODE';
        END IF;
        SELECT rate INTO v_tax_rate FROM taxes.tax_rates
        WHERE tenant_id = p_tenant_id AND tax_code_id = p_tax_code_id
          AND effective_from <= p_business_date
          AND (effective_to IS NULL OR effective_to >= p_business_date);
        IF NOT FOUND THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TAX_RATE_MISSING';
        END IF;
        v_tax_code_id := p_tax_code_id;
      END IF;

      SELECT COALESCE(sum(round(quantity * unit_cost, 6)) FILTER (WHERE item_id IS NOT NULL AND warehouse_id IS NOT NULL), 0),
             COALESCE(sum(round(quantity * unit_cost, 6)) FILTER (WHERE item_id IS NULL OR warehouse_id IS NULL), 0),
             COALESCE(sum(round(round(quantity * unit_cost,6) * v_tax_rate * 0.01,6)),0)
      INTO v_stock, v_nonstock, v_tax FROM adjustments.net_receipts
      WHERE tenant_id = p_tenant_id AND receipt_id = p_receipt_id;
      v_subtotal := v_stock + v_nonstock;
      v_total := v_subtotal + v_tax;
      IF v_total <= 0 THEN RAISE EXCEPTION 'INVALID_INVOICE_LINES'; END IF;
      IF v_payable_account_id IS NULL THEN RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING'; END IF;

      IF v_stock > 0 THEN
        SELECT id INTO v_grni FROM finance.accounts
        WHERE tenant_id = p_tenant_id AND code = '2100' AND type = 'liability' AND is_active;
        IF v_grni IS NULL THEN RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING'; END IF;
        -- Migration 007 posts the stock entry with a receipt-specific idempotency key.
        -- Its stored response links the actual receipt to the valuation journal from 009.
        IF NOT EXISTS (
          SELECT 1 FROM platform.idempotency_records k
          JOIN inventory.stock_entries e ON e.tenant_id = k.tenant_id
            AND e.id = (k.response #>> '{entry,id}')::uuid AND e.entry_type = 'receipt'
          JOIN finance.journal_lines l ON l.tenant_id = e.tenant_id AND l.entry_id = e.journal_entry_id
          WHERE k.tenant_id = p_tenant_id AND k.actor_id = v_goods_receipt.created_by
            AND k.idempotency_key = 'procurement-receipt:' || p_receipt_id::text
            AND l.account_id = v_grni AND l.credit = (
              SELECT sum(round(original_quantity * unit_cost,6)) FROM adjustments.net_receipts
              WHERE tenant_id=p_tenant_id AND receipt_id=p_receipt_id AND warehouse_id IS NOT NULL
            )
            AND NOT EXISTS (SELECT 1 FROM finance.journal_entries rev
              WHERE rev.tenant_id = e.tenant_id AND rev.reverses_entry_id = e.journal_entry_id)
        ) THEN RAISE EXCEPTION 'GRNI_NOT_MATCHED'; END IF;
        v_lines := v_lines || jsonb_build_object('account_id',v_grni,'debit',v_stock::text,
          'credit','0','description','Clear goods receipt ' || p_receipt_id);
      END IF;
      IF v_nonstock > 0 THEN
        SELECT id INTO v_expense FROM finance.accounts
        WHERE tenant_id = p_tenant_id AND code = '5100' AND type = 'expense' AND is_active;
        IF v_expense IS NULL THEN RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING'; END IF;
        v_lines := v_lines || jsonb_build_object('account_id',v_expense,'debit',v_nonstock::text,
          'credit','0','description','Non-stock purchases');
      END IF;
      IF v_tax > 0 THEN
        SELECT id INTO v_tax_account_id FROM finance.accounts
        WHERE tenant_id = p_tenant_id AND code = '1300' AND type = 'asset' AND is_active;
        IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING'; END IF;
        v_lines := v_lines || jsonb_build_object('account_id',v_tax_account_id,'debit',v_tax::text,
          'credit','0','description','Input tax credit');
      END IF;
      v_lines := v_lines || jsonb_build_object('account_id',v_payable_account_id,'debit','0',
        'credit',v_total::text,'description','Supplier invoice ' || p_supplier_reference);

      v_fiscal_year := EXTRACT(YEAR FROM p_business_date)::integer;
      INSERT INTO procurement.numbering_series (tenant_id, series, fiscal_year, next_number)
      VALUES (p_tenant_id, 'supplier_invoice', v_fiscal_year, 1)
      ON CONFLICT (tenant_id, series, fiscal_year) DO NOTHING;
      UPDATE procurement.numbering_series
      SET next_number = next_number + 1
      WHERE tenant_id = p_tenant_id AND series = 'supplier_invoice' AND fiscal_year = v_fiscal_year
      RETURNING next_number - 1 INTO v_invoice_number;

      INSERT INTO procurement.invoices (
        id, tenant_id, invoice_number, fiscal_year, receipt_id, purchase_order_id,
        supplier_reference, supplier_id, business_date, due_date, currency, status,
        subtotal_amount,tax_amount,tax_code_id,tax_code,tax_rate,total_amount,
        journal_entry_id, created_by
      ) VALUES (
        p_invoice_id, p_tenant_id, v_invoice_number, v_fiscal_year, p_receipt_id,
        v_goods_receipt.order_id, trim(p_supplier_reference), v_goods_receipt.supplier_id, p_business_date, v_due_date,
        v_goods_receipt.currency, 'posted', v_subtotal,v_tax,v_tax_code_id,v_tax_code,v_tax_rate,v_total, v_journal_entry_id, p_actor_id
      );

      INSERT INTO procurement.invoice_lines (
        id, tenant_id, invoice_id, line_number, goods_receipt_line_id, item_id,
        description, quantity, unit_cost, tax_code_id, tax_code, tax_rate, tax_amount
      )
      SELECT public.gen_random_uuid(), p_tenant_id, p_invoice_id, l.line_number,
             l.id, l.item_id, l.description, l.quantity, l.unit_cost,
             v_tax_code_id,v_tax_code,v_tax_rate,coalesce(round(round(l.quantity*l.unit_cost,6)*v_tax_rate*0.01,6),0)
      FROM adjustments.net_receipts l
      WHERE l.tenant_id = p_tenant_id AND l.receipt_id = p_receipt_id
        AND l.quantity > 0
      ORDER BY l.line_number;

      PERFORM finance.post_journal(
        v_journal_entry_id,
        public.gen_random_uuid(),
        public.gen_random_uuid(),
        p_tenant_id,
        p_actor_id,
        'supplier-invoice:' || p_invoice_id::text,
        encode(digest('supplier-invoice:' || p_invoice_id::text, 'sha256'), 'hex'),
        p_business_date,
        left(
          'Supplier invoice ' || v_fiscal_year::text || '-' || v_invoice_number::text, 500
        ),
        v_goods_receipt.currency,
        v_lines,
        NULL,
        NULL,
        p_correlation_id,
        p_request_id
      );

      IF v_tax_code_id IS NOT NULL THEN
        INSERT INTO taxes.tax_ledger (
          id,tenant_id,direction,source_type,source_id,source_label,party,
          business_date,currency,tax_code_id,tax_code,tax_rate,taxable_amount,tax_amount,journal_entry_id,created_by
        ) VALUES (
          gen_random_uuid(),p_tenant_id,'input','purchase_invoice',p_invoice_id,trim(p_supplier_reference),
          v_goods_receipt.supplier_name,p_business_date,v_goods_receipt.currency,v_tax_code_id,
          v_tax_code,v_tax_rate,v_subtotal,v_tax,v_journal_entry_id,p_actor_id
        );
      END IF;
      v_invoice := procurement.invoice_json(p_tenant_id, p_invoice_id);

      PERFORM audit.append_event(
        p_audit_event_id, p_tenant_id, p_actor_id,
        'procurement.invoice.posted', 'supplier_invoice', p_invoice_id,
        NULL, v_invoice, 'Supplier invoice posted', p_correlation_id, p_request_id
      );
      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'procurement.invoice.posted', 1,
        'supplier_invoice', p_invoice_id, v_invoice, clock_timestamp(),
        p_correlation_id, p_request_id
      );

      v_response := jsonb_build_object(
        'invoice', v_invoice,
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
    EXCEPTION WHEN unique_violation THEN
      IF EXISTS (SELECT 1 FROM procurement.invoices
        WHERE tenant_id = p_tenant_id AND supplier_id = v_goods_receipt.supplier_id
          AND lower(supplier_reference) = lower(trim(p_supplier_reference)) AND status = 'posted')
      THEN RAISE EXCEPTION 'SUPPLIER_REFERENCE_EXISTS'; END IF;
      RAISE;
    END;
    $$;
    REVOKE ALL ON FUNCTION procurement.post_invoice FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION procurement.post_invoice TO erp_app;

  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    -- Dropping real tax history would leave the ledger out of step with invoices.
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM taxes.tax_ledger) THEN RAISE EXCEPTION 'TAX_HISTORY_EXISTS'; END IF;
    END $$;
    DROP TRIGGER reverse_invoice_tax ON sales.invoices;
    DROP TRIGGER reverse_invoice_tax ON procurement.invoices;
    DROP FUNCTION adjustments.post;
    DROP FUNCTION adjustments.record_document;
    DROP FUNCTION adjustments.snapshot;
    DROP VIEW adjustments.available;
    DROP VIEW adjustments.billed;
    ALTER VIEW adjustments.billed_pre_taxes RENAME TO billed;
    ALTER VIEW adjustments.available_pre_taxes RENAME TO available;
    GRANT SELECT ON adjustments.billed, adjustments.available TO erp_app;
    ALTER FUNCTION adjustments.snapshot_pre_taxes RENAME TO snapshot;
    ALTER FUNCTION adjustments.record_document_pre_taxes RENAME TO record_document;
    ALTER FUNCTION adjustments.post_pre_taxes RENAME TO post;
    GRANT EXECUTE ON FUNCTION adjustments.snapshot, adjustments.post TO erp_app;
    ALTER TABLE adjustments.documents DROP CONSTRAINT documents_check, DROP COLUMN tax_amount;
    ALTER TABLE adjustments.documents ADD CONSTRAINT documents_check CHECK (
      CASE WHEN kind IN ('supplier_debit','customer_credit')
        THEN quantity IS NULL AND invoice_id IS NOT NULL AND applied + refund_due = amount AND amount > 0
        ELSE quantity IS NOT NULL AND applied = 0 AND refund_due = 0 END);
    DROP FUNCTION sales.post_customer_receipt;
    ALTER FUNCTION sales.post_customer_receipt_pre_taxes RENAME TO post_customer_receipt;
    GRANT EXECUTE ON FUNCTION sales.post_customer_receipt TO erp_app;
  `);
  for (const domain of ['sales', 'procurement']) {
    pgm.sql(`
      DROP FUNCTION ${domain}.post_invoice;
      DROP FUNCTION ${domain}.invoice_json;
      ALTER FUNCTION ${domain}.post_invoice_pre_taxes RENAME TO post_invoice;
      ALTER FUNCTION ${domain}.invoice_json_pre_taxes RENAME TO invoice_json;
      GRANT EXECUTE ON FUNCTION ${domain}.post_invoice, ${domain}.invoice_json TO erp_app;
      ALTER TABLE ${domain}.invoice_lines DROP COLUMN tax_amount, DROP COLUMN tax_code_id, DROP COLUMN tax_code, DROP COLUMN tax_rate;
      ALTER TABLE ${domain}.invoices DROP COLUMN subtotal_amount, DROP COLUMN tax_amount, DROP COLUMN tax_code_id, DROP COLUMN tax_code, DROP COLUMN tax_rate;
    `);
  }
  pgm.sql('DROP SCHEMA taxes CASCADE');
}
