import type { MigrationBuilder } from 'node-pg-migrate';

// One active supplier invoice per goods receipt. Only valued stock clears GRNI.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    INSERT INTO finance.accounts (id,tenant_id,code,name,type)
    SELECT gen_random_uuid(), id, '5100', 'Non-stock purchases', 'expense' FROM platform.tenants
    ON CONFLICT (tenant_id,code) DO NOTHING;

    CREATE TABLE procurement.invoices (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      invoice_number bigint NOT NULL CHECK (invoice_number > 0),
      fiscal_year integer NOT NULL,
      receipt_id uuid NOT NULL,
      supplier_reference text NOT NULL CHECK (length(trim(supplier_reference)) BETWEEN 1 AND 100),
      cancelled_on date,
      purchase_order_id uuid NOT NULL,
      supplier_id uuid NOT NULL,
      business_date date NOT NULL,
      due_date date NOT NULL,
      currency character(3) NOT NULL,
      status text NOT NULL CHECK (status IN ('posted', 'cancelled')),
      total_amount numeric(20,6) NOT NULL CHECK (total_amount >= 0),
      journal_entry_id uuid NOT NULL,
      FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES finance.journal_entries(tenant_id,id)
        DEFERRABLE INITIALLY DEFERRED,
      reversal_journal_entry_id uuid,
      FOREIGN KEY (tenant_id, reversal_journal_entry_id) REFERENCES finance.journal_entries(tenant_id,id),
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      cancelled_by uuid,
      cancelled_at timestamptz,
      cancel_reason text,
      CHECK (due_date >= business_date),
      UNIQUE (tenant_id, invoice_number, fiscal_year),
      UNIQUE (tenant_id, id),
      FOREIGN KEY (tenant_id, receipt_id)
        REFERENCES procurement.goods_receipts(tenant_id, id),
      FOREIGN KEY (tenant_id, purchase_order_id)
        REFERENCES procurement.purchase_orders(tenant_id, id),
      FOREIGN KEY (tenant_id, supplier_id)
        REFERENCES procurement.suppliers(tenant_id, id)
    );

    CREATE UNIQUE INDEX invoices_posted_receipt_idx
      ON procurement.invoices (tenant_id, receipt_id) WHERE status = 'posted';

    CREATE UNIQUE INDEX invoices_supplier_reference_idx
      ON procurement.invoices (tenant_id, supplier_id, lower(supplier_reference)) WHERE status = 'posted';

    CREATE TABLE procurement.invoice_lines (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      invoice_id uuid NOT NULL,
      line_number integer NOT NULL CHECK (line_number > 0),
      goods_receipt_line_id uuid NOT NULL REFERENCES procurement.goods_receipt_lines(id),
      item_id uuid,
      description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 500),
      quantity numeric(20,6) NOT NULL CHECK (quantity > 0),
      unit_cost numeric(20,6) NOT NULL CHECK (unit_cost >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (invoice_id, line_number),
      FOREIGN KEY (tenant_id, invoice_id)
        REFERENCES procurement.invoices(tenant_id, id)
    );

    CREATE TABLE procurement.supplier_payments (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      payment_number bigint NOT NULL CHECK (payment_number > 0),
      fiscal_year integer NOT NULL,
      invoice_id uuid NOT NULL,
      supplier_id uuid NOT NULL,
      business_date date NOT NULL,
      account_id uuid NOT NULL,
      FOREIGN KEY (tenant_id, account_id) REFERENCES finance.accounts(tenant_id,id),
      amount numeric(20,6) NOT NULL CHECK (amount > 0),
      reference text CHECK (reference IS NULL OR length(reference) <= 100),
      journal_entry_id uuid NOT NULL,
      FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES finance.journal_entries(tenant_id,id)
        DEFERRABLE INITIALLY DEFERRED,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, payment_number, fiscal_year),
      UNIQUE (tenant_id, id),
      FOREIGN KEY (tenant_id, invoice_id)
        REFERENCES procurement.invoices(tenant_id, id),
      FOREIGN KEY (tenant_id, supplier_id)
        REFERENCES procurement.suppliers(tenant_id, id)
    );

    CREATE INDEX invoices_tenant_date_idx
      ON procurement.invoices (tenant_id, business_date DESC, invoice_number DESC);
    CREATE INDEX invoices_supplier_due_idx
      ON procurement.invoices (tenant_id, supplier_id, due_date)
      WHERE status = 'posted';
    CREATE INDEX invoice_lines_invoice_idx
      ON procurement.invoice_lines (tenant_id, invoice_id, line_number);
    CREATE INDEX supplier_payments_tenant_date_idx
      ON procurement.supplier_payments (tenant_id, business_date DESC, payment_number DESC);
    CREATE INDEX supplier_payments_invoice_idx
      ON procurement.supplier_payments (tenant_id, invoice_id);

    ALTER TABLE procurement.invoices ENABLE ROW LEVEL SECURITY;
    ALTER TABLE procurement.invoice_lines ENABLE ROW LEVEL SECURITY;
    ALTER TABLE procurement.supplier_payments ENABLE ROW LEVEL SECURITY;

    CREATE POLICY tenant_isolation ON procurement.invoices
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON procurement.invoice_lines
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON procurement.supplier_payments
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));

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
        'totalAmount', i.total_amount::text,
        'amountPaid', COALESCE(paid.amount, 0)::numeric(20,6)::text,
        'amountOutstanding', CASE WHEN i.status = 'posted'
          THEN (i.total_amount - COALESCE(paid.amount, 0))::numeric(20,6)::text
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
      WHERE i.tenant_id = p_tenant_id AND i.id = p_invoice_id
      GROUP BY i.id, paid.amount;
    $$;

    CREATE FUNCTION procurement.payment_json(p_tenant_id uuid, p_payment_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY INVOKER
    SET search_path = pg_catalog, procurement
    AS $$
      SELECT jsonb_build_object(
        'id', r.id,
        'paymentNumber', r.payment_number,
        'fiscalYear', r.fiscal_year,
        'invoiceId', r.invoice_id,
        'supplierReference', i.supplier_reference,
        'supplierId', r.supplier_id,
        'businessDate', r.business_date::text,
        'accountId', r.account_id,
        'amount', r.amount::text,
        'reference', r.reference,
        'journalEntryId', r.journal_entry_id,
        'createdBy', r.created_by,
        'createdAt', to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      )
      FROM procurement.supplier_payments r
      JOIN procurement.invoices i ON i.tenant_id = r.tenant_id AND i.id = r.invoice_id
      WHERE r.tenant_id = p_tenant_id AND r.id = p_payment_id;
    $$;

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
      p_request_id uuid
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

      SELECT s.id, s.created_by, s.business_date, s.order_id, o.supplier_id, o.currency, c.payment_terms_days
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
      v_due_date := COALESCE(p_due_date, p_business_date + v_goods_receipt.payment_terms_days);
      IF v_due_date < p_business_date THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_DUE_DATE';
      END IF;

      SELECT id INTO v_payable_account_id
      FROM finance.accounts
      WHERE tenant_id = p_tenant_id AND code = '2000' AND type = 'liability' AND is_active;
      SELECT COALESCE(sum(round(quantity * unit_cost, 6)) FILTER (WHERE item_id IS NOT NULL AND warehouse_id IS NOT NULL), 0),
             COALESCE(sum(round(quantity * unit_cost, 6)) FILTER (WHERE item_id IS NULL OR warehouse_id IS NULL), 0)
      INTO v_stock, v_nonstock FROM procurement.goods_receipt_lines
      WHERE tenant_id = p_tenant_id AND receipt_id = p_receipt_id;
      v_total := v_stock + v_nonstock;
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
            AND l.account_id = v_grni AND l.credit = v_stock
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
        supplier_reference, supplier_id, business_date, due_date, currency, status, total_amount,
        journal_entry_id, created_by
      ) VALUES (
        p_invoice_id, p_tenant_id, v_invoice_number, v_fiscal_year, p_receipt_id,
        v_goods_receipt.order_id, trim(p_supplier_reference), v_goods_receipt.supplier_id, p_business_date, v_due_date,
        v_goods_receipt.currency, 'posted', v_total, v_journal_entry_id, p_actor_id
      );

      INSERT INTO procurement.invoice_lines (
        id, tenant_id, invoice_id, line_number, goods_receipt_line_id, item_id,
        description, quantity, unit_cost
      )
      SELECT public.gen_random_uuid(), p_tenant_id, p_invoice_id, l.line_number,
             l.id, l.item_id, l.description, l.quantity, l.unit_cost
      FROM procurement.goods_receipt_lines l
      WHERE l.tenant_id = p_tenant_id AND l.receipt_id = p_receipt_id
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

    CREATE FUNCTION procurement.post_supplier_payment(
      p_payment_id uuid,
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
    SET search_path = pg_catalog, platform, procurement, finance, audit, events, public
    AS $$
    DECLARE
      v_existing_hash text;
      v_existing_response jsonb;
      v_invoice procurement.invoices%ROWTYPE;
      v_payable_account_id uuid;
      v_paid numeric(20,6);
      v_outstanding numeric(20,6);
      v_payment_number bigint;
      v_fiscal_year integer;
      v_journal_entry_id uuid := public.gen_random_uuid();
      v_payment jsonb;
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

      SELECT * INTO v_invoice
      FROM procurement.invoices
      WHERE tenant_id = p_tenant_id AND id = p_invoice_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVOICE_NOT_FOUND';
      END IF;
      IF v_invoice.status <> 'posted' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVOICE_NOT_POSTED';
      END IF;

      IF p_business_date < v_invoice.business_date THEN RAISE EXCEPTION 'AP_DATE_ORDER'; END IF;
      IF EXISTS (SELECT 1 FROM finance.journal_entries WHERE tenant_id = p_tenant_id
        AND reverses_entry_id = v_invoice.journal_entry_id) THEN RAISE EXCEPTION 'INVOICE_NOT_POSTED'; END IF;
      IF p_amount IS NULL OR p_amount <= 0 OR p_amount >= 1e14 OR p_amount <> round(p_amount,6) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_PAYMENT_AMOUNT';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM finance.accounts
        WHERE tenant_id = p_tenant_id AND id = p_account_id
          AND is_active AND type = 'asset' AND code ~ '^10[0-9]{2}$'
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_ACCOUNT';
      END IF;

      SELECT id INTO v_payable_account_id
      FROM finance.accounts
      WHERE tenant_id = p_tenant_id AND code = '2000' AND type = 'liability' AND is_active;
      IF v_payable_account_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ACCOUNT_MAPPING_MISSING';
      END IF;

      SELECT COALESCE(sum(amount), 0) INTO v_paid
      FROM procurement.supplier_payments
      WHERE tenant_id = p_tenant_id AND invoice_id = p_invoice_id;
      v_outstanding := v_invoice.total_amount - v_paid;

      IF p_amount > v_outstanding THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PAYMENT_OVERPAYMENT';
      END IF;

      v_fiscal_year := EXTRACT(YEAR FROM p_business_date)::integer;
      INSERT INTO procurement.numbering_series (tenant_id, series, fiscal_year, next_number)
      VALUES (p_tenant_id, 'supplier_payment', v_fiscal_year, 1)
      ON CONFLICT (tenant_id, series, fiscal_year) DO NOTHING;
      UPDATE procurement.numbering_series
      SET next_number = next_number + 1
      WHERE tenant_id = p_tenant_id AND series = 'supplier_payment' AND fiscal_year = v_fiscal_year
      RETURNING next_number - 1 INTO v_payment_number;

      INSERT INTO procurement.supplier_payments (
        id, tenant_id, payment_number, fiscal_year, invoice_id, supplier_id,
        business_date, account_id, amount, reference, journal_entry_id, created_by
      ) VALUES (
        p_payment_id, p_tenant_id, v_payment_number, v_fiscal_year, p_invoice_id,
        v_invoice.supplier_id, p_business_date, p_account_id, p_amount, p_reference,
        v_journal_entry_id, p_actor_id
      );

      PERFORM finance.post_journal(
        v_journal_entry_id,
        public.gen_random_uuid(),
        public.gen_random_uuid(),
        p_tenant_id,
        p_actor_id,
        'supplier-payment:' || p_payment_id::text,
        encode(digest('supplier-payment:' || p_payment_id::text, 'sha256'), 'hex'),
        p_business_date,
        left(
          'Supplier payment ' || v_fiscal_year::text || '-' || v_payment_number::text
            || ' for invoice ' || v_invoice.fiscal_year::text || '-' || v_invoice.invoice_number::text,
          500
        ),
        v_invoice.currency,
        jsonb_build_array(
          jsonb_build_object(
            'account_id', p_account_id,
            'debit', '0',
            'credit', p_amount::text,
            'description', left(
              'Supplier payment — invoice ' || v_invoice.fiscal_year::text || '-' || v_invoice.invoice_number::text,
              500
            )
          ),
          jsonb_build_object(
            'account_id', v_payable_account_id,
            'debit', p_amount::text,
            'credit', '0',
            'description', left(
              'Accounts payable — invoice ' || v_invoice.fiscal_year::text || '-' || v_invoice.invoice_number::text,
              500
            )
          )
        ),
        NULL,
        NULL,
        p_correlation_id,
        p_request_id
      );

      v_payment := procurement.payment_json(p_tenant_id, p_payment_id);

      PERFORM audit.append_event(
        p_audit_event_id, p_tenant_id, p_actor_id,
        'procurement.supplier_payment.posted', 'supplier_payment', p_payment_id,
        NULL, v_payment, 'Supplier payment posted', p_correlation_id, p_request_id
      );
      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'procurement.supplier_payment.posted', 1,
        'supplier_payment', p_payment_id, v_payment, clock_timestamp(),
        p_correlation_id, p_request_id
      );

      v_response := jsonb_build_object(
        'payment', v_payment,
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

    CREATE FUNCTION procurement.cancel_supplier_invoice(
      p_invoice_id uuid,
      p_tenant_id uuid,
      p_actor_id uuid,
      p_business_date date,
      p_reason text,
      p_audit_event_id uuid,
      p_outbox_event_id uuid,
      p_correlation_id uuid,
      p_request_id uuid
    )
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, procurement, finance, audit, events, public
    AS $$
    DECLARE
      v_invoice procurement.invoices%ROWTYPE;
      v_before jsonb;
      v_after jsonb;
      v_reversal_entry_id uuid := public.gen_random_uuid();
      v_reversal_lines jsonb;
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

      SELECT * INTO v_invoice
      FROM procurement.invoices
      WHERE tenant_id = p_tenant_id AND id = p_invoice_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVOICE_NOT_FOUND';
      END IF;
      IF v_invoice.status <> 'posted' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVOICE_NOT_CANCELLABLE';
      END IF;
      IF EXISTS (
        SELECT 1 FROM procurement.supplier_payments
        WHERE tenant_id = p_tenant_id AND invoice_id = p_invoice_id
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVOICE_HAS_PAYMENTS';
      END IF;

      IF p_business_date < v_invoice.business_date THEN RAISE EXCEPTION 'AP_DATE_ORDER'; END IF;
      v_before := procurement.invoice_json(p_tenant_id, p_invoice_id);

      SELECT jsonb_agg(
        jsonb_build_object(
          'account_id', l.account_id,
          'debit', l.credit::text,
          'credit', l.debit::text,
          'description', COALESCE(l.description, 'Supplier invoice reversal')
        ) ORDER BY l.line_number
      )
      INTO v_reversal_lines
      FROM finance.journal_lines l
      WHERE l.tenant_id = p_tenant_id AND l.entry_id = v_invoice.journal_entry_id;

      PERFORM finance.post_journal(
        v_reversal_entry_id,
        public.gen_random_uuid(),
        public.gen_random_uuid(),
        p_tenant_id,
        p_actor_id,
        'supplier-invoice-reversal:' || p_invoice_id::text,
        encode(digest('supplier-invoice-reversal:' || p_invoice_id::text, 'sha256'), 'hex'),
        p_business_date,
        left(
          'Reversal of supplier invoice ' || v_invoice.fiscal_year::text || '-' || v_invoice.invoice_number::text,
          500
        ),
        v_invoice.currency,
        v_reversal_lines,
        v_invoice.journal_entry_id,
        p_reason,
        p_correlation_id,
        p_request_id
      );

      UPDATE procurement.invoices
      SET status = 'cancelled',
          reversal_journal_entry_id = v_reversal_entry_id,
          cancelled_on = p_business_date,
          cancelled_by = p_actor_id,
          cancelled_at = clock_timestamp(),
          cancel_reason = p_reason
      WHERE tenant_id = p_tenant_id AND id = p_invoice_id;

      v_after := procurement.invoice_json(p_tenant_id, p_invoice_id);

      PERFORM audit.append_event(
        p_audit_event_id, p_tenant_id, p_actor_id,
        'procurement.invoice.cancelled', 'supplier_invoice', p_invoice_id,
        v_before, v_after, p_reason, p_correlation_id, p_request_id
      );
      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'procurement.invoice.cancelled', 1,
        'supplier_invoice', p_invoice_id, v_after, clock_timestamp(),
        p_correlation_id, p_request_id
      );

      RETURN v_after;
    END;
    $$;

    REVOKE ALL ON procurement.invoices, procurement.invoice_lines, procurement.supplier_payments FROM PUBLIC;
    REVOKE ALL ON FUNCTION procurement.invoice_json(uuid, uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION procurement.payment_json(uuid, uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION procurement.post_invoice(uuid, uuid, uuid, uuid, uuid, text, text, uuid, date, date, text, uuid, uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION procurement.post_supplier_payment(uuid, uuid, uuid, uuid, uuid, text, text, uuid, date, uuid, numeric, text, uuid, uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION procurement.cancel_supplier_invoice(uuid, uuid, uuid, date, text, uuid, uuid, uuid, uuid) FROM PUBLIC;

    GRANT SELECT ON procurement.invoices, procurement.invoice_lines, procurement.supplier_payments TO erp_app;
    GRANT EXECUTE ON FUNCTION procurement.invoice_json(uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION procurement.payment_json(uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION procurement.post_invoice(uuid, uuid, uuid, uuid, uuid, text, text, uuid, date, date, text, uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION procurement.post_supplier_payment(uuid, uuid, uuid, uuid, uuid, text, text, uuid, date, uuid, numeric, text, uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION procurement.cancel_supplier_invoice(uuid, uuid, uuid, date, text, uuid, uuid, uuid, uuid) TO erp_app;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    DROP FUNCTION procurement.cancel_supplier_invoice;
    DROP FUNCTION procurement.post_supplier_payment;
    DROP FUNCTION procurement.post_invoice;
    DROP FUNCTION procurement.payment_json;
    DROP FUNCTION procurement.invoice_json;
    DROP TABLE IF EXISTS procurement.supplier_payments CASCADE;
    DROP TABLE IF EXISTS procurement.invoice_lines CASCADE;
    DROP TABLE IF EXISTS procurement.invoices CASCADE;
  `);
}
