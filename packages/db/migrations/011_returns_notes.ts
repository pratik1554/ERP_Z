import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    CREATE SCHEMA adjustments;
    REVOKE ALL ON SCHEMA adjustments FROM PUBLIC;
    GRANT USAGE ON SCHEMA adjustments TO erp_app;

    INSERT INTO finance.accounts(id,tenant_id,code,name,type)
    SELECT gen_random_uuid(),t.id,a.code,a.name,a.kind
    FROM platform.tenants t CROSS JOIN (VALUES
      ('1150','Supplier refunds receivable','asset'),
      ('2200','Customer refunds payable','liability'),
      ('5200','Purchase price variance','expense')
    ) a(code,name,kind) ON CONFLICT (tenant_id,code) DO NOTHING;

    CREATE TABLE adjustments.documents (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      kind text NOT NULL CHECK (kind IN ('purchase_return','sales_return','supplier_debit','customer_credit')),
      fiscal_year int NOT NULL, document_number bigint NOT NULL,
      source_id uuid NOT NULL, source_line_id uuid NOT NULL,
      source_label text NOT NULL, party text NOT NULL, description text NOT NULL, invoice_label text,
      business_date date NOT NULL, reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 500),
      invoice_id uuid, return_id uuid, stock_entry_id uuid, journal_entry_id uuid,
      quantity numeric(20,6) CHECK (quantity > 0),
      amount numeric(20,6) NOT NULL CHECK (amount >= 0),
      stock_value numeric(20,6) NOT NULL DEFAULT 0 CHECK (stock_value >= 0),
      applied numeric(20,6) NOT NULL DEFAULT 0 CHECK (applied >= 0),
      refund_due numeric(20,6) NOT NULL DEFAULT 0 CHECK (refund_due >= 0),
      created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id,id), UNIQUE (tenant_id,kind,fiscal_year,document_number),
      UNIQUE (tenant_id,return_id),
      CHECK (CASE WHEN kind IN ('supplier_debit','customer_credit')
        THEN quantity IS NULL AND invoice_id IS NOT NULL AND applied + refund_due = amount AND amount > 0
        ELSE quantity IS NOT NULL AND applied = 0 AND refund_due = 0 END),
      FOREIGN KEY (tenant_id,return_id) REFERENCES adjustments.documents(tenant_id,id),
      FOREIGN KEY (tenant_id,stock_entry_id) REFERENCES inventory.stock_entries(tenant_id,id),
      FOREIGN KEY (tenant_id,journal_entry_id) REFERENCES finance.journal_entries(tenant_id,id)
    );
    CREATE INDEX adjustments_source ON adjustments.documents(tenant_id,kind,source_line_id);
    CREATE INDEX adjustments_invoice ON adjustments.documents(tenant_id,invoice_id,kind,business_date);
    ALTER TABLE adjustments.documents ENABLE ROW LEVEL SECURITY;
    CREATE POLICY tenant_isolation ON adjustments.documents
      USING (tenant_id::text = current_setting('app.tenant_id',true));
    GRANT SELECT ON adjustments.documents TO erp_app;

    -- Stock postings omit non-warehouse lines, so their ordinal differs from the document line number.
    CREATE VIEW adjustments.sources WITH (security_invoker=true) AS
    SELECT r.tenant_id, 'purchase'::text AS side, r.id source_id, l.id source_line_id,
      r.fiscal_year, r.receipt_number AS source_number, r.business_date, r.created_by, s.name party,
      l.line_number,l.description,l.quantity,l.unit_cost price,l.item_id,l.warehouse_id,
      count(l.warehouse_id) OVER (PARTITION BY r.id ORDER BY l.line_number) stock_line
    FROM procurement.goods_receipts r
    JOIN procurement.goods_receipt_lines l ON l.tenant_id=r.tenant_id AND l.receipt_id=r.id
    JOIN procurement.purchase_orders o ON o.tenant_id=r.tenant_id AND o.id=r.order_id
    JOIN procurement.suppliers s ON s.tenant_id=o.tenant_id AND s.id=o.supplier_id
    UNION ALL
    SELECT r.tenant_id,'sales',r.id,l.id,r.fiscal_year,r.shipment_number,r.business_date,r.created_by,c.name,
      l.line_number,l.description,l.quantity,l.unit_price,l.item_id,l.warehouse_id,
      count(l.warehouse_id) OVER (PARTITION BY r.id ORDER BY l.line_number)
    FROM sales.shipments r
    JOIN sales.shipment_lines l ON l.tenant_id=r.tenant_id AND l.shipment_id=r.id
    JOIN sales.sales_orders o ON o.tenant_id=r.tenant_id AND o.id=r.order_id
    JOIN sales.customers c ON c.tenant_id=o.tenant_id AND c.id=o.customer_id;

    CREATE VIEW adjustments.billed WITH (security_invoker=true) AS
    SELECT i.tenant_id,'purchase'::text side,i.id invoice_id,l.goods_receipt_line_id source_line_id,
      i.business_date,i.journal_entry_id,i.total_amount,i.supplier_reference label,round(l.quantity*l.unit_cost,6) line_total
    FROM procurement.invoices i JOIN procurement.invoice_lines l ON l.tenant_id=i.tenant_id AND l.invoice_id=i.id
    WHERE i.status='posted'
    UNION ALL
    SELECT i.tenant_id,'sales',i.id,l.shipment_line_id,i.business_date,i.journal_entry_id,i.total_amount,
      i.fiscal_year||'-'||i.invoice_number,round(l.quantity*l.unit_price,6)
    FROM sales.invoices i JOIN sales.invoice_lines l ON l.tenant_id=i.tenant_id AND l.invoice_id=i.id
    WHERE i.status='posted';

    CREATE VIEW adjustments.available WITH (security_invoker=true) AS
    SELECT s.*,b.invoice_id,b.label,b.business_date invoice_date,b.journal_entry_id invoice_journal,
      b.total_amount, s.quantity - coalesce(r.qty,0) remaining,
      coalesce(r.qty,0) returned,coalesce(r.value,0) restored,
      b.line_total - coalesce(n.amount,0) adjustable, greatest(s.business_date,r.latest,b.business_date,n.latest) earliest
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
    GRANT SELECT ON adjustments.sources, adjustments.billed, adjustments.available TO erp_app;

    CREATE FUNCTION adjustments.snapshot(d adjustments.documents) RETURNS jsonb
    LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
      SELECT jsonb_build_object('id',d.id,'kind',d.kind,'number',d.document_number,
        'fiscalYear',d.fiscal_year,'businessDate',d.business_date,'sourceId',d.source_id,
        'sourceLineId',d.source_line_id,'invoiceId',d.invoice_id,'returnId',d.return_id,
        'sourceLabel',d.source_label,'party',d.party,'description',d.description,'invoiceLabel',d.invoice_label,
        'quantity',d.quantity::text,'amount',d.amount::text,'stockValue',d.stock_value::text,
        'applied',d.applied::text,'refundDue',d.refund_due::text,'reason',d.reason,
        'journalEntryId',d.journal_entry_id,'stockEntryId',d.stock_entry_id,'createdBy',d.created_by);
    $$;

    -- Positive amounts are debits. Resolve all account codes before entering the finance posting function.
    CREATE FUNCTION adjustments.journal(t uuid, actor uuid, dt date, label text, amounts jsonb, corr uuid, req uuid)
    RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog AS $$
    DECLARE
      jid uuid := gen_random_uuid();
      k text := 'adjustment-journal:'||jid;
      lines jsonb;
      curr character(3);
    BEGIN
      SELECT jsonb_agg(jsonb_build_object('account_id',a.id,'debit',greatest(v,0)::text,
        'credit',greatest(-v,0)::text,'description',label) ORDER BY x.code)
      INTO lines FROM (
        SELECT key code, value::numeric(20,6) v FROM jsonb_each_text(amounts) WHERE value::numeric<>0
      ) x LEFT JOIN finance.accounts a ON a.tenant_id=t AND a.code=x.code AND a.is_active
        AND a.type=CASE left(x.code,1) WHEN '1' THEN 'asset' WHEN '2' THEN 'liability'
          WHEN '4' THEN 'revenue' ELSE 'expense' END;
      IF lines IS NULL THEN RETURN NULL; END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(lines) j WHERE j->>'account_id' IS NULL) THEN
        RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING';
      END IF;
      SELECT base_currency INTO curr FROM platform.tenants WHERE id=t;
      PERFORM finance.post_journal(jid,gen_random_uuid(),gen_random_uuid(),t,actor,k,
        encode(public.digest(k,'sha256'),'hex'),dt,label,curr,lines,NULL,NULL,corr,req);
      RETURN jid;
    END;
    $$;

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
      INSERT INTO adjustments.documents SELECT (d).*;
      payload := adjustments.snapshot(d);
      PERFORM audit.append_event(gen_random_uuid(),d.tenant_id,d.created_by,event_name,d.kind,d.id,
        NULL,payload,d.reason,corr,req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,
        payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),d.tenant_id,event_name,1,d.kind,d.id,payload,clock_timestamp(),corr,req);
      RETURN payload;
    END;
    $$;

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

      -- Match the invoice creation lock first, then serialize with payments and cancellation.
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
      d.applied := 0; d.refund_due := 0; d.stock_value := 0;
      label := replace(operation,'_',' ')||' against '||src.fiscal_year||'-'||src.source_number||' line '||src.line_number;
      IF physical THEN
        IF src.item_id IS NULL THEN RAISE EXCEPTION 'NOT_RETURNABLE'; END IF;
        IF units > src.remaining THEN RAISE EXCEPTION 'RETURN_EXCEEDS_SOURCE'; END IF;
        d.quantity := units;
        -- Difference of rounded remaining totals keeps partial returns exact through final depletion.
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
          -- An earlier price allowance already relieved part of the invoice.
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
        d.kind := CASE WHEN purchase THEN 'supplier_debit' ELSE 'customer_credit' END;
        SELECT src.total_amount-paid-coalesce(sum(applied),0) INTO outstanding
          FROM adjustments.documents WHERE tenant_id=t AND invoice_id=src.invoice_id AND kind=d.kind;
        d.quantity := NULL; d.stock_entry_id := NULL; d.stock_value := 0;
        d.return_id := (event->>'id')::uuid; d.amount := note_value;
        d.applied := least(note_value,outstanding); d.refund_due := note_value-d.applied;
        label := replace(d.kind,'_',' ')||' for invoice '||src.label;
        d.journal_entry_id := adjustments.journal(t,actor,dt,label,CASE WHEN purchase THEN
          jsonb_build_object('2000',d.applied,'1150',d.refund_due,
            CASE WHEN nonstock THEN '5100' WHEN physical THEN '2100' ELSE '5200' END,-note_value)
          ELSE jsonb_build_object('4000',note_value,'1100',-d.applied,'2200',-d.refund_due) END,corr,req);
        linked := adjustments.record_document(d,corr,req);
      END IF;
      result := jsonb_build_object('document',coalesce(event,linked),'note',CASE WHEN physical THEN linked END,
        'idempotentReplay',false);
      UPDATE platform.idempotency_records SET response=result WHERE tenant_id=t AND actor_id=actor AND idempotency_key=k;
      RETURN result;
    END;
    $$;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA adjustments FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION adjustments.snapshot, adjustments.post TO erp_app;
    -- Bill only quantities left after pre-invoice returns. Keep the original GRNI credit for matching.
    CREATE VIEW adjustments.net_receipts WITH (security_invoker=true) AS
      SELECT l.id,l.tenant_id,l.receipt_id,l.line_number,l.item_id,l.warehouse_id,l.description,
        l.quantity AS original_quantity,l.quantity-coalesce(r.qty,0) AS quantity,l.unit_cost
      FROM procurement.goods_receipt_lines l LEFT JOIN LATERAL (
        SELECT sum(quantity) qty FROM adjustments.documents d WHERE d.tenant_id=l.tenant_id
        AND d.source_line_id=l.id AND d.kind='purchase_return' AND d.invoice_id IS NULL
      ) r ON true;
    CREATE VIEW adjustments.net_shipments WITH (security_invoker=true) AS
      SELECT l.id,l.tenant_id,l.shipment_id,l.line_number,l.item_id,l.warehouse_id,l.description,
        l.quantity-coalesce(r.qty,0) AS quantity,l.unit_price
      FROM sales.shipment_lines l LEFT JOIN LATERAL (
        SELECT sum(quantity) qty FROM adjustments.documents d WHERE d.tenant_id=l.tenant_id
        AND d.source_line_id=l.id AND d.kind='sales_return' AND d.invoice_id IS NULL
      ) r ON true;
    GRANT SELECT ON adjustments.net_receipts, adjustments.net_shipments TO erp_app;

    CREATE FUNCTION adjustments.guard_cancellation() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
    BEGIN
      IF NEW.status='cancelled' AND EXISTS (SELECT 1 FROM adjustments.documents
        WHERE tenant_id=OLD.tenant_id AND invoice_id=OLD.id) THEN RAISE EXCEPTION 'INVOICE_HAS_ADJUSTMENTS'; END IF;
      RETURN NEW;
    END;
    $$;
    REVOKE ALL ON FUNCTION adjustments.guard_cancellation FROM PUBLIC;
    CREATE TRIGGER guard_adjusted_invoice BEFORE UPDATE OF status ON procurement.invoices
      FOR EACH ROW EXECUTE FUNCTION adjustments.guard_cancellation();
    CREATE TRIGGER guard_adjusted_invoice BEFORE UPDATE OF status ON sales.invoices
      FOR EACH ROW EXECUTE FUNCTION adjustments.guard_cancellation();


    ALTER FUNCTION sales.invoice_json RENAME TO invoice_json_pre_returns;
    REVOKE ALL ON FUNCTION sales.invoice_json_pre_returns FROM PUBLIC, erp_app;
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
      LEFT JOIN LATERAL (
        SELECT sum(amount) amount,sum(applied) applied,sum(refund_due) refunds FROM adjustments.documents
        WHERE tenant_id=i.tenant_id AND invoice_id=i.id AND kind='customer_credit'
      ) notes ON true
      WHERE i.tenant_id = p_tenant_id AND i.id = p_invoice_id
      GROUP BY i.id, paid.amount, notes.amount, notes.applied, notes.refunds;
    $$;
    REVOKE ALL ON FUNCTION sales.invoice_json FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION sales.invoice_json TO erp_app;

    ALTER FUNCTION sales.post_invoice RENAME TO post_invoice_pre_returns;
    REVOKE ALL ON FUNCTION sales.post_invoice_pre_returns FROM PUBLIC, erp_app;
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

      IF EXISTS (SELECT 1 FROM adjustments.documents WHERE tenant_id=p_tenant_id
        AND source_id=p_shipment_id AND kind='sales_return'
        AND business_date>p_business_date) THEN RAISE EXCEPTION 'ADJUSTMENT_DATE'; END IF;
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
      FROM adjustments.net_shipments l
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
      FROM adjustments.net_shipments l
      WHERE l.tenant_id = p_tenant_id AND l.shipment_id = p_shipment_id
        AND l.quantity > 0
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
    REVOKE ALL ON FUNCTION sales.post_invoice FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION sales.post_invoice TO erp_app;

    ALTER FUNCTION sales.post_customer_receipt RENAME TO post_customer_receipt_pre_returns;
    REVOKE ALL ON FUNCTION sales.post_customer_receipt_pre_returns FROM PUBLIC, erp_app;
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
          AND is_active AND type = 'asset' AND code NOT IN ('1150','1200')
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

    ALTER FUNCTION procurement.invoice_json RENAME TO invoice_json_pre_returns;
    REVOKE ALL ON FUNCTION procurement.invoice_json_pre_returns FROM PUBLIC, erp_app;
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
        SELECT sum(amount) amount,sum(applied) applied,sum(refund_due) refunds FROM adjustments.documents
        WHERE tenant_id=i.tenant_id AND invoice_id=i.id AND kind='supplier_debit'
      ) notes ON true
      WHERE i.tenant_id = p_tenant_id AND i.id = p_invoice_id
      GROUP BY i.id, paid.amount, notes.amount, notes.applied, notes.refunds;
    $$;
    REVOKE ALL ON FUNCTION procurement.invoice_json FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION procurement.invoice_json TO erp_app;

    ALTER FUNCTION procurement.post_invoice RENAME TO post_invoice_pre_returns;
    REVOKE ALL ON FUNCTION procurement.post_invoice_pre_returns FROM PUBLIC, erp_app;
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
      SELECT COALESCE(sum(round(quantity * unit_cost, 6)) FILTER (WHERE item_id IS NOT NULL AND warehouse_id IS NOT NULL), 0),
             COALESCE(sum(round(quantity * unit_cost, 6)) FILTER (WHERE item_id IS NULL OR warehouse_id IS NULL), 0)
      INTO v_stock, v_nonstock FROM adjustments.net_receipts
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

    ALTER FUNCTION procurement.post_supplier_payment RENAME TO post_supplier_payment_pre_returns;
    REVOKE ALL ON FUNCTION procurement.post_supplier_payment_pre_returns FROM PUBLIC, erp_app;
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
      SELECT v_invoice.total_amount - v_paid - coalesce(sum(applied),0) INTO v_outstanding
      FROM adjustments.documents WHERE tenant_id=p_tenant_id AND invoice_id=p_invoice_id AND kind='supplier_debit';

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
    REVOKE ALL ON FUNCTION procurement.post_supplier_payment FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION procurement.post_supplier_payment TO erp_app;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    DROP FUNCTION procurement.post_supplier_payment;
    ALTER FUNCTION procurement.post_supplier_payment_pre_returns RENAME TO post_supplier_payment;
    GRANT EXECUTE ON FUNCTION procurement.post_supplier_payment TO erp_app;
    DROP FUNCTION procurement.post_invoice;
    ALTER FUNCTION procurement.post_invoice_pre_returns RENAME TO post_invoice;
    GRANT EXECUTE ON FUNCTION procurement.post_invoice TO erp_app;
    DROP FUNCTION procurement.invoice_json;
    ALTER FUNCTION procurement.invoice_json_pre_returns RENAME TO invoice_json;
    GRANT EXECUTE ON FUNCTION procurement.invoice_json TO erp_app;
    DROP FUNCTION sales.post_customer_receipt;
    ALTER FUNCTION sales.post_customer_receipt_pre_returns RENAME TO post_customer_receipt;
    GRANT EXECUTE ON FUNCTION sales.post_customer_receipt TO erp_app;
    DROP FUNCTION sales.post_invoice;
    ALTER FUNCTION sales.post_invoice_pre_returns RENAME TO post_invoice;
    GRANT EXECUTE ON FUNCTION sales.post_invoice TO erp_app;
    DROP FUNCTION sales.invoice_json;
    ALTER FUNCTION sales.invoice_json_pre_returns RENAME TO invoice_json;
    GRANT EXECUTE ON FUNCTION sales.invoice_json TO erp_app;
    DROP SCHEMA adjustments CASCADE;
  `);
}
