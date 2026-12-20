import type { MigrationBuilder } from 'node-pg-migrate';

// Sales invoicing, customer receipts and AR aging.
//
// An invoice is created from exactly one shipment and copies its lines and
// prices. Posting writes a journal (debit receivable account 1100, credit
// revenue account 4000) in the same transaction through finance.post_journal.
// A customer receipt pays (part of) one invoice and writes a journal (debit
// the chosen cash/bank asset account, credit 1100). Cancelling an invoice
// reverses its journal and is only allowed while no receipt exists.
// Standard account codes 1100/4000 must exist and be active for the tenant.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    CREATE TABLE sales.invoices (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      invoice_number bigint NOT NULL CHECK (invoice_number > 0),
      fiscal_year integer NOT NULL,
      shipment_id uuid NOT NULL,
      sales_order_id uuid NOT NULL,
      customer_id uuid NOT NULL,
      business_date date NOT NULL,
      due_date date NOT NULL,
      currency character(3) NOT NULL,
      status text NOT NULL CHECK (status IN ('posted', 'cancelled')),
      total_amount numeric(20,6) NOT NULL CHECK (total_amount >= 0),
      journal_entry_id uuid NOT NULL,
      reversal_journal_entry_id uuid,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      cancelled_by uuid,
      cancelled_at timestamptz,
      cancel_reason text,
      CHECK (due_date >= business_date),
      UNIQUE (tenant_id, invoice_number, fiscal_year),
      UNIQUE (tenant_id, id),
      FOREIGN KEY (tenant_id, shipment_id)
        REFERENCES sales.shipments(tenant_id, id),
      FOREIGN KEY (tenant_id, sales_order_id)
        REFERENCES sales.sales_orders(tenant_id, id),
      FOREIGN KEY (tenant_id, customer_id)
        REFERENCES sales.customers(tenant_id, id)
    );

    CREATE UNIQUE INDEX invoices_posted_shipment_idx
      ON sales.invoices (tenant_id, shipment_id) WHERE status = 'posted';

    CREATE TABLE sales.invoice_lines (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      invoice_id uuid NOT NULL,
      line_number integer NOT NULL CHECK (line_number > 0),
      shipment_line_id uuid NOT NULL,
      item_id uuid,
      description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 500),
      quantity numeric(20,6) NOT NULL CHECK (quantity > 0),
      unit_price numeric(20,6) NOT NULL CHECK (unit_price >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (invoice_id, line_number),
      FOREIGN KEY (tenant_id, invoice_id)
        REFERENCES sales.invoices(tenant_id, id)
    );

    CREATE TABLE sales.customer_receipts (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      receipt_number bigint NOT NULL CHECK (receipt_number > 0),
      fiscal_year integer NOT NULL,
      invoice_id uuid NOT NULL,
      customer_id uuid NOT NULL,
      business_date date NOT NULL,
      account_id uuid NOT NULL,
      amount numeric(20,6) NOT NULL CHECK (amount > 0),
      reference text CHECK (reference IS NULL OR length(reference) <= 100),
      journal_entry_id uuid NOT NULL,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, receipt_number, fiscal_year),
      UNIQUE (tenant_id, id),
      FOREIGN KEY (tenant_id, invoice_id)
        REFERENCES sales.invoices(tenant_id, id),
      FOREIGN KEY (tenant_id, customer_id)
        REFERENCES sales.customers(tenant_id, id)
    );

    CREATE INDEX invoices_tenant_date_idx
      ON sales.invoices (tenant_id, business_date DESC, invoice_number DESC);
    CREATE INDEX invoices_customer_due_idx
      ON sales.invoices (tenant_id, customer_id, due_date)
      WHERE status = 'posted';
    CREATE INDEX invoice_lines_invoice_idx
      ON sales.invoice_lines (tenant_id, invoice_id, line_number);
    CREATE INDEX customer_receipts_tenant_date_idx
      ON sales.customer_receipts (tenant_id, business_date DESC, receipt_number DESC);
    CREATE INDEX customer_receipts_invoice_idx
      ON sales.customer_receipts (tenant_id, invoice_id);

    ALTER TABLE sales.invoices ENABLE ROW LEVEL SECURITY;
    ALTER TABLE sales.invoice_lines ENABLE ROW LEVEL SECURITY;
    ALTER TABLE sales.customer_receipts ENABLE ROW LEVEL SECURITY;

    CREATE POLICY tenant_isolation ON sales.invoices
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON sales.invoice_lines
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON sales.customer_receipts
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));

    CREATE FUNCTION sales.invoice_json(p_tenant_id uuid, p_invoice_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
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
              'shipmentLineId', l.shipment_line_id,
              'itemId', l.item_id,
              'description', l.description,
              'quantity', l.quantity::text,
              'unitPrice', l.unit_price::text,
              'lineTotal', round(l.quantity * l.unit_price, 6)::text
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
      WHERE i.tenant_id = p_tenant_id AND i.id = p_invoice_id
      GROUP BY i.id, paid.amount;
    $$;

    CREATE FUNCTION sales.receipt_json(p_tenant_id uuid, p_receipt_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, sales
    AS $$
      SELECT jsonb_build_object(
        'id', r.id,
        'receiptNumber', r.receipt_number,
        'fiscalYear', r.fiscal_year,
        'invoiceId', r.invoice_id,
        'customerId', r.customer_id,
        'businessDate', r.business_date::text,
        'accountId', r.account_id,
        'amount', r.amount::text,
        'reference', r.reference,
        'journalEntryId', r.journal_entry_id,
        'createdBy', r.created_by,
        'createdAt', to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      )
      FROM sales.customer_receipts r
      WHERE r.tenant_id = p_tenant_id AND r.id = p_receipt_id;
    $$;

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
      p_request_id uuid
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

      SELECT s.id, s.order_id, o.customer_id, o.currency, c.payment_terms_days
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

      v_due_date := COALESCE(p_due_date, p_business_date + v_shipment.payment_terms_days);
      IF v_due_date < p_business_date THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_DUE_DATE';
      END IF;

      SELECT id INTO v_receivable_account_id
      FROM finance.accounts
      WHERE tenant_id = p_tenant_id AND code = '1100' AND is_active;
      SELECT id INTO v_revenue_account_id
      FROM finance.accounts
      WHERE tenant_id = p_tenant_id AND code = '4000' AND is_active;
      IF v_receivable_account_id IS NULL OR v_revenue_account_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ACCOUNT_MAPPING_MISSING';
      END IF;

      SELECT COALESCE(sum(round(l.quantity * l.unit_price, 6)), 0) INTO v_total
      FROM sales.shipment_lines l
      WHERE l.tenant_id = p_tenant_id AND l.shipment_id = p_shipment_id;

      IF v_total <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_INVOICE_LINES';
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
        customer_id, business_date, due_date, currency, status, total_amount,
        journal_entry_id, created_by
      ) VALUES (
        p_invoice_id, p_tenant_id, v_invoice_number, v_fiscal_year, p_shipment_id,
        v_shipment.order_id, v_shipment.customer_id, p_business_date, v_due_date,
        v_shipment.currency, 'posted', v_total, v_journal_entry_id, p_actor_id
      );

      INSERT INTO sales.invoice_lines (
        id, tenant_id, invoice_id, line_number, shipment_line_id, item_id,
        description, quantity, unit_price
      )
      SELECT public.gen_random_uuid(), p_tenant_id, p_invoice_id, l.line_number,
             l.id, l.item_id, l.description, l.quantity, l.unit_price
      FROM sales.shipment_lines l
      WHERE l.tenant_id = p_tenant_id AND l.shipment_id = p_shipment_id
      ORDER BY l.line_number;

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
        jsonb_build_array(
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
            'credit', v_total::text,
            'description', left(
              'Revenue — invoice ' || v_fiscal_year::text || '-' || v_invoice_number::text, 500
            )
          )
        ),
        NULL,
        NULL,
        p_correlation_id,
        p_request_id
      );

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
          AND is_active AND type = 'asset'
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVALID_ACCOUNT';
      END IF;

      SELECT id INTO v_receivable_account_id
      FROM finance.accounts
      WHERE tenant_id = p_tenant_id AND code = '1100' AND is_active;
      IF v_receivable_account_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ACCOUNT_MAPPING_MISSING';
      END IF;

      SELECT COALESCE(sum(amount), 0) INTO v_paid
      FROM sales.customer_receipts
      WHERE tenant_id = p_tenant_id AND invoice_id = p_invoice_id;
      v_outstanding := v_invoice.total_amount - v_paid;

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

    CREATE FUNCTION sales.cancel_sales_invoice(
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
    SET search_path = pg_catalog, platform, sales, finance, audit, events, public
    AS $$
    DECLARE
      v_invoice sales.invoices%ROWTYPE;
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
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SALES_WRITE_FORBIDDEN';
      END IF;

      SELECT * INTO v_invoice
      FROM sales.invoices
      WHERE tenant_id = p_tenant_id AND id = p_invoice_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVOICE_NOT_FOUND';
      END IF;
      IF v_invoice.status <> 'posted' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVOICE_NOT_CANCELLABLE';
      END IF;
      IF EXISTS (
        SELECT 1 FROM sales.customer_receipts
        WHERE tenant_id = p_tenant_id AND invoice_id = p_invoice_id
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'INVOICE_HAS_RECEIPTS';
      END IF;

      v_before := sales.invoice_json(p_tenant_id, p_invoice_id);

      SELECT jsonb_agg(
        jsonb_build_object(
          'account_id', l.account_id,
          'debit', l.credit::text,
          'credit', l.debit::text,
          'description', COALESCE(l.description, 'Sales invoice reversal')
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
        'sales-invoice-reversal:' || p_invoice_id::text,
        encode(digest('sales-invoice-reversal:' || p_invoice_id::text, 'sha256'), 'hex'),
        p_business_date,
        left(
          'Reversal of sales invoice ' || v_invoice.fiscal_year::text || '-' || v_invoice.invoice_number::text,
          500
        ),
        v_invoice.currency,
        v_reversal_lines,
        v_invoice.journal_entry_id,
        p_reason,
        p_correlation_id,
        p_request_id
      );

      UPDATE sales.invoices
      SET status = 'cancelled',
          reversal_journal_entry_id = v_reversal_entry_id,
          cancelled_by = p_actor_id,
          cancelled_at = clock_timestamp(),
          cancel_reason = p_reason
      WHERE tenant_id = p_tenant_id AND id = p_invoice_id;

      v_after := sales.invoice_json(p_tenant_id, p_invoice_id);

      PERFORM audit.append_event(
        p_audit_event_id, p_tenant_id, p_actor_id,
        'sales.invoice.cancelled', 'sales_invoice', p_invoice_id,
        v_before, v_after, p_reason, p_correlation_id, p_request_id
      );
      INSERT INTO events.outbox (
        id, tenant_id, event_type, event_version, aggregate_type, aggregate_id,
        payload, occurred_at, correlation_id, causation_id
      ) VALUES (
        p_outbox_event_id, p_tenant_id, 'sales.invoice.cancelled', 1,
        'sales_invoice', p_invoice_id, v_after, clock_timestamp(),
        p_correlation_id, p_request_id
      );

      RETURN v_after;
    END;
    $$;

    REVOKE ALL ON sales.invoices, sales.invoice_lines, sales.customer_receipts FROM PUBLIC;
    REVOKE ALL ON FUNCTION sales.invoice_json(uuid, uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION sales.receipt_json(uuid, uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION sales.post_invoice(uuid, uuid, uuid, uuid, uuid, text, text, uuid, date, date, uuid, uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION sales.post_customer_receipt(uuid, uuid, uuid, uuid, uuid, text, text, uuid, date, uuid, numeric, text, uuid, uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION sales.cancel_sales_invoice(uuid, uuid, uuid, date, text, uuid, uuid, uuid, uuid) FROM PUBLIC;

    GRANT SELECT ON sales.invoices, sales.invoice_lines, sales.customer_receipts TO erp_app;
    GRANT EXECUTE ON FUNCTION sales.invoice_json(uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION sales.receipt_json(uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION sales.post_invoice(uuid, uuid, uuid, uuid, uuid, text, text, uuid, date, date, uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION sales.post_customer_receipt(uuid, uuid, uuid, uuid, uuid, text, text, uuid, date, uuid, numeric, text, uuid, uuid) TO erp_app;
    GRANT EXECUTE ON FUNCTION sales.cancel_sales_invoice(uuid, uuid, uuid, date, text, uuid, uuid, uuid, uuid) TO erp_app;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    DROP TABLE IF EXISTS sales.customer_receipts CASCADE;
    DROP TABLE IF EXISTS sales.invoice_lines CASCADE;
    DROP TABLE IF EXISTS sales.invoices CASCADE;
  `);
}
