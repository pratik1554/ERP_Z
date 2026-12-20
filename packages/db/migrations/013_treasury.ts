import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder) {
  pgm.sql(String.raw`
    CREATE SCHEMA treasury;
    REVOKE ALL ON SCHEMA treasury FROM PUBLIC;
    GRANT USAGE ON SCHEMA treasury TO erp_app;

    INSERT INTO finance.accounts(id,tenant_id,code,name,type)
    SELECT gen_random_uuid(),t.id,v.code,v.name,v.kind FROM platform.tenants t CROSS JOIN
      (VALUES ('1010','Operating bank','asset'),('4100','Bank interest income','revenue'),
        ('5300','Bank charges','expense')) v(code,name,kind) ON CONFLICT (tenant_id,code) DO NOTHING;

    CREATE INDEX treasury_receipt_journal ON sales.customer_receipts(tenant_id,journal_entry_id);
    CREATE INDEX treasury_payment_journal ON procurement.supplier_payments(tenant_id,journal_entry_id);
    CREATE TABLE treasury.statements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, account_id uuid NOT NULL,
      starts date NOT NULL, ends date NOT NULL CHECK (ends>=starts),
      opening numeric(20,6) NOT NULL, closing numeric(20,6) NOT NULL,
      created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      finalized_by uuid, finalized_at timestamptz, snapshot jsonb,
      UNIQUE(tenant_id,id), UNIQUE(tenant_id,account_id,starts),
      FOREIGN KEY(tenant_id,account_id) REFERENCES finance.accounts(tenant_id,id)
    );
    CREATE UNIQUE INDEX one_open_statement ON treasury.statements(tenant_id,account_id) WHERE finalized_at IS NULL;
    CREATE INDEX treasury_cutoff ON treasury.statements(tenant_id,account_id,ends DESC);
    CREATE TABLE treasury.items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, statement_id uuid NOT NULL,
      position int NOT NULL, booked date NOT NULL, reference text NOT NULL CHECK(length(reference) BETWEEN 1 AND 100),
      amount numeric(20,6) NOT NULL CHECK(amount<>0 AND amount<>'NaN'::numeric), line_id uuid UNIQUE REFERENCES finance.journal_lines(id),
      method text CHECK(method IN ('auto','manual','fee','interest')), CHECK((method IS NULL)=(line_id IS NULL)),
      UNIQUE(statement_id,position), FOREIGN KEY(tenant_id,statement_id) REFERENCES treasury.statements(tenant_id,id)
    );
    CREATE TABLE treasury.postings (
      tenant_id uuid NOT NULL, entry_id uuid PRIMARY KEY, reference text NOT NULL,
      kind text NOT NULL CHECK(kind IN ('transfer','fee','interest')), item_id uuid UNIQUE REFERENCES treasury.items(id),
      FOREIGN KEY(tenant_id,entry_id) REFERENCES finance.journal_entries(tenant_id,id)
    );
    CREATE UNIQUE INDEX treasury_transfer_reference ON treasury.postings(tenant_id,lower(reference)) WHERE kind='transfer';
    ALTER TABLE treasury.statements ENABLE ROW LEVEL SECURITY;
    ALTER TABLE treasury.items ENABLE ROW LEVEL SECURITY;
    ALTER TABLE treasury.postings ENABLE ROW LEVEL SECURITY;
    CREATE POLICY isolation ON treasury.statements USING(tenant_id::text=current_setting('app.tenant_id',true));
    CREATE POLICY isolation ON treasury.items USING(tenant_id::text=current_setting('app.tenant_id',true));
    CREATE POLICY isolation ON treasury.postings USING(tenant_id::text=current_setting('app.tenant_id',true));
    GRANT SELECT ON ALL TABLES IN SCHEMA treasury TO erp_app;

    CREATE VIEW treasury.book WITH (security_invoker=true) AS
    SELECT l.tenant_id,l.account_id,l.id,e.id entry_id,e.business_date booked,
      e.fiscal_year||'-'||e.entry_number number,e.description,l.debit-l.credit amount,
      coalesce(p.reference,r.reference,d.reference) reference,i.id item_id
    FROM finance.journal_lines l JOIN finance.journal_entries e ON e.id=l.entry_id AND e.tenant_id=l.tenant_id
    LEFT JOIN treasury.items i ON i.line_id=l.id AND i.tenant_id=l.tenant_id
    LEFT JOIN treasury.postings p ON p.entry_id=e.id AND p.tenant_id=e.tenant_id
    LEFT JOIN sales.customer_receipts r ON r.journal_entry_id=e.id AND r.tenant_id=e.tenant_id
    LEFT JOIN procurement.supplier_payments d ON d.journal_entry_id=e.id AND d.tenant_id=e.tenant_id;
    GRANT SELECT ON treasury.book TO erp_app;

    -- The first opening represents an agreed prior balance. Carry uncleared lines forward thereafter.
    CREATE FUNCTION treasury.report(sid uuid) RETURNS jsonb LANGUAGE sql STABLE
    SET search_path=pg_catalog,treasury AS $$
      WITH s AS (SELECT * FROM treasury.statements WHERE id=sid AND tenant_id::text=current_setting('app.tenant_id',true)),
      ledger AS (
        SELECT b.*, b.item_id IS NULL AND b.booked >=
          (SELECT min(starts) FROM treasury.statements WHERE account_id=s.account_id AND tenant_id=s.tenant_id) AS outstanding
        FROM s JOIN treasury.book b USING(tenant_id,account_id) WHERE b.booked<=s.ends
      ), totals AS (
        SELECT coalesce(sum(amount),0) balance,coalesce(sum(amount) FILTER(WHERE outstanding),0) pending FROM ledger
      )
      SELECT jsonb_build_object('bookBalance',balance::text,'outstanding',pending::text,
        'adjustedBalance',(s.closing+pending)::text,'difference',(balance-s.closing-pending)::text,
        'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('id',i.id,'date',i.booked,'reference',i.reference,
          'amount',i.amount::text,'lineId',i.line_id,'method',i.method,'journal',b.number) ORDER BY i.position)
          FROM treasury.items i LEFT JOIN ledger b ON b.id=i.line_id
          WHERE i.statement_id=s.id AND i.tenant_id=s.tenant_id),'[]'::jsonb),
        'openLines',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'date',booked,'reference',reference,
          'description',description,'journal',number,'amount',amount::text) ORDER BY booked,number,id)
          FROM ledger WHERE outstanding),'[]'::jsonb))
      FROM s CROSS JOIN totals;
    $$;
    REVOKE ALL ON FUNCTION treasury.report FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION treasury.report TO erp_app;

    CREATE FUNCTION treasury.execute_command(t uuid, actor uuid, k text, h text, cmd jsonb, corr uuid, req uuid)
    RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,treasury AS $$
    DECLARE
      op text:=cmd->>'kind'; acct uuid:=(cmd->>'accountId')::uuid; target uuid;
      prev platform.idempotency_records%ROWTYPE; s treasury.statements%ROWTYPE; last_s treasury.statements%ROWTYPE;
      item treasury.items%ROWTYPE; journal uuid; line uuid; dr uuid; cr uuid; value numeric;
      dt date; ref text:=trim(cmd->>'reference'); currency_code character(3); rc int:=0;
      payload jsonb; entity uuid; summary jsonb; prior jsonb; action_name text;
    BEGIN
      IF current_setting('app.tenant_id',true) IS DISTINCT FROM t::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=t AND user_id=actor
        AND enabled AND (role='tenant_admin' OR (role='accountant' AND op<>'account'))) THEN
        RAISE EXCEPTION 'TREASURY_ACCESS'; END IF;
      IF k IS NULL OR length(trim(k)) NOT BETWEEN 1 AND 128 OR h IS NULL OR op IS NULL
        OR op NOT IN ('account','transfer','import','auto','match','unmatch','fee','interest','finalize','discard')
        THEN RAISE EXCEPTION 'TREASURY_INVALID'; END IF;
      INSERT INTO platform.idempotency_records(tenant_id,actor_id,idempotency_key,request_hash)
        VALUES(t,actor,k,h) ON CONFLICT DO NOTHING;
      SELECT * INTO STRICT prev FROM platform.idempotency_records
        WHERE tenant_id=t AND actor_id=actor AND idempotency_key=k FOR UPDATE;
      IF prev.request_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
      IF prev.response IS NOT NULL THEN RETURN prev.response || '{"idempotentReplay":true}'::jsonb; END IF;

      -- Serialize reconciliation and inter-account transfers per tenant, not across companies.
      PERFORM pg_advisory_xact_lock(hashtextextended('treasury:'||t::text,0));
      SELECT base_currency INTO currency_code FROM platform.tenants WHERE id=t;
      IF op='account' THEN
        IF coalesce(cmd->>'code','') !~ '^10[0-9]{2}$' OR length(trim(coalesce(cmd->>'name',''))) NOT BETWEEN 1 AND 100 THEN
          RAISE EXCEPTION 'TREASURY_INVALID'; END IF;
        INSERT INTO finance.accounts(id,tenant_id,code,name,type,created_by)
          VALUES(gen_random_uuid(),t,cmd->>'code',trim(cmd->>'name'),'asset',actor)
          ON CONFLICT (tenant_id,code) DO NOTHING RETURNING id INTO acct;
        IF acct IS NULL THEN RAISE EXCEPTION 'TREASURY_DUPLICATE'; END IF;
        entity:=acct;
      ELSE
        IF NOT EXISTS (SELECT 1 FROM finance.accounts WHERE tenant_id=t AND id=acct AND is_active
          AND type='asset' AND code ~ '^10[0-9]{2}$') THEN RAISE EXCEPTION 'INVALID_ACCOUNT'; END IF;
        IF op='transfer' THEN
          target:=(cmd->>'toAccountId')::uuid;
          IF target=acct OR NOT EXISTS (SELECT 1 FROM finance.accounts WHERE tenant_id=t AND id=target AND is_active
            AND type='asset' AND code ~ '^10[0-9]{2}$') THEN RAISE EXCEPTION 'INVALID_ACCOUNT'; END IF;
          IF EXISTS (SELECT 1 FROM treasury.postings WHERE tenant_id=t AND kind='transfer' AND lower(reference)=lower(ref))
            THEN RAISE EXCEPTION 'TREASURY_DUPLICATE'; END IF;
          dr:=target; cr:=acct; dt:=(cmd->>'date')::date; value:=(cmd->>'amount')::numeric;
        ELSIF op='import' THEN
          SELECT * INTO last_s FROM treasury.statements WHERE tenant_id=t AND account_id=acct ORDER BY ends DESC LIMIT 1;
          IF (last_s.id IS NOT NULL AND (last_s.finalized_at IS NULL OR last_s.ends+1<>(cmd->>'from')::date
            OR last_s.closing<>(cmd->>'opening')::numeric)) OR
            (last_s.id IS NULL AND (cmd->>'opening')::numeric<>(SELECT coalesce(sum(amount),0) FROM treasury.book
              WHERE tenant_id=t AND account_id=acct AND booked<(cmd->>'from')::date))
            THEN RAISE EXCEPTION 'TREASURY_SEQUENCE'; END IF;
          IF (cmd->>'opening')::numeric='NaN'::numeric OR (cmd->>'closing')::numeric='NaN'::numeric
            OR (cmd->>'from')::date>(cmd->>'to')::date OR jsonb_typeof(cmd->'rows') IS DISTINCT FROM 'array'
            OR jsonb_array_length(cmd->'rows')>1000 OR (cmd->>'opening')::numeric<>round((cmd->>'opening')::numeric,6)
            OR (cmd->>'closing')::numeric<>round((cmd->>'closing')::numeric,6)
            OR EXISTS (SELECT 1 FROM jsonb_array_elements(cmd->'rows') x WHERE
              (x->>'date')::date NOT BETWEEN (cmd->>'from')::date AND (cmd->>'to')::date
              OR (x->>'amount')::numeric<>round((x->>'amount')::numeric,6)) THEN RAISE EXCEPTION 'TREASURY_INVALID'; END IF;
          INSERT INTO treasury.statements(tenant_id,account_id,starts,ends,opening,closing,created_by)
            VALUES(t,acct,(cmd->>'from')::date,(cmd->>'to')::date,(cmd->>'opening')::numeric,(cmd->>'closing')::numeric,actor)
            RETURNING * INTO s;
          INSERT INTO treasury.items(tenant_id,statement_id,position,booked,reference,amount)
            SELECT t,s.id,n,(x->>'date')::date,trim(x->>'reference'),(x->>'amount')::numeric
            FROM jsonb_array_elements(cmd->'rows') WITH ORDINALITY AS lines(x,n);
          IF s.opening+(SELECT coalesce(sum(amount),0) FROM treasury.items WHERE statement_id=s.id)<>s.closing
            THEN RAISE EXCEPTION 'TREASURY_TOTAL'; END IF;
        ELSE
          SELECT * INTO s FROM treasury.statements WHERE tenant_id=t AND account_id=acct
            AND id=(cmd->>'statementId')::uuid FOR UPDATE;
          IF s.id IS NULL OR s.finalized_at IS NOT NULL THEN RAISE EXCEPTION 'TREASURY_CLOSED'; END IF;
          IF op='finalize' THEN
            summary:=treasury.report(s.id);
            IF EXISTS(SELECT 1 FROM treasury.items WHERE statement_id=s.id AND line_id IS NULL)
              OR (summary->>'difference')::numeric<>0 THEN RAISE EXCEPTION 'TREASURY_INCOMPLETE'; END IF;
            UPDATE treasury.statements SET finalized_at=clock_timestamp(),finalized_by=actor,snapshot=summary WHERE id=s.id;
          ELSIF op='discard' THEN
            IF EXISTS(SELECT 1 FROM treasury.items WHERE statement_id=s.id AND line_id IS NOT NULL)
              THEN RAISE EXCEPTION 'TREASURY_MATCH'; END IF;
            prior:=treasury.report(s.id);
            DELETE FROM treasury.items WHERE statement_id=s.id;
            DELETE FROM treasury.statements WHERE id=s.id;
          ELSIF op<>'auto' THEN
            SELECT * INTO item FROM treasury.items WHERE statement_id=s.id AND tenant_id=t AND id=(cmd->>'itemId')::uuid FOR UPDATE;
            IF item.id IS NULL OR (op='unmatch' AND item.method IS DISTINCT FROM 'auto' AND item.method IS DISTINCT FROM 'manual')
              OR (op<>'unmatch' AND item.line_id IS NOT NULL) THEN RAISE EXCEPTION 'TREASURY_MATCH'; END IF;
            IF op='unmatch' THEN
              prior:=to_jsonb(item);
              UPDATE treasury.items SET method=NULL,line_id=NULL WHERE id=item.id;
            ELSIF op='match' THEN
              SELECT id INTO line FROM treasury.book WHERE tenant_id=t AND account_id=acct AND item_id IS NULL
                AND id=(cmd->>'lineId')::uuid AND amount=item.amount AND booked<=s.ends
                AND booked>=(SELECT min(starts) FROM treasury.statements WHERE tenant_id=t AND account_id=acct);
              IF line IS NULL THEN RAISE EXCEPTION 'TREASURY_MATCH'; END IF;
              UPDATE treasury.items SET method='manual',line_id=line WHERE id=item.id;
            ELSE
              IF (op='fee' AND item.amount>=0) OR (op='interest' AND item.amount<=0) THEN RAISE EXCEPTION 'TREASURY_INVALID'; END IF;
              SELECT id INTO target FROM finance.accounts WHERE tenant_id=t AND is_active AND
                ((op='fee' AND code='5300' AND type='expense') OR (op='interest' AND code='4100' AND type='revenue'));
              IF target IS NULL THEN RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING'; END IF;
              value:=abs(item.amount); dt:=item.booked; ref:=item.reference;
              dr:=CASE WHEN op='fee' THEN target ELSE acct END;
              cr:=CASE WHEN op='fee' THEN acct ELSE target END;
            END IF;
          END IF;
        END IF;
      END IF;
      IF op IN ('transfer','fee','interest') THEN
        IF value IS NULL OR value='NaN'::numeric OR value<=0 OR value<>round(value,6) OR dt IS NULL OR ref IS NULL
          OR length(ref) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'TREASURY_INVALID'; END IF;
        journal:=gen_random_uuid();
        PERFORM finance.post_journal(journal,gen_random_uuid(),gen_random_uuid(),t,actor,
          'treasury:'||journal,encode(public.digest('treasury:'||journal,'sha256'),'hex'),dt,
          'Bank '||op||' - '||ref,currency_code,jsonb_build_array(
            jsonb_build_object('account_id',dr,'debit',value::text,'credit','0','description',ref),
            jsonb_build_object('account_id',cr,'debit','0','credit',value::text,'description',ref)
          ),NULL,NULL,corr,req);
        INSERT INTO treasury.postings(tenant_id,entry_id,reference,kind,item_id) VALUES(t,journal,ref,op,item.id);
        SELECT id INTO STRICT line FROM finance.journal_lines WHERE tenant_id=t AND entry_id=journal AND account_id=acct;
        IF item.id IS NOT NULL THEN UPDATE treasury.items SET line_id=line,method=op WHERE id=item.id; END IF;
      END IF;

      IF op IN ('auto','import') THEN
        -- Match only unambiguous pairs in both directions. A known reference must agree.
        WITH candidates AS (
          SELECT i.id item,b.id book,count(*) OVER(PARTITION BY i.id) ni,count(*) OVER(PARTITION BY b.id) nb
          FROM treasury.items i JOIN treasury.book b ON b.tenant_id=t AND b.account_id=acct
            AND b.booked=i.booked AND b.amount=i.amount AND b.item_id IS NULL
            AND (nullif(trim(b.reference),'') IS NULL OR lower(trim(b.reference))=lower(i.reference))
          WHERE i.tenant_id=t AND i.statement_id=s.id AND i.line_id IS NULL
        )
        UPDATE treasury.items x SET line_id=c.book,method='auto' FROM candidates c
          WHERE c.ni=1 AND c.nb=1 AND x.id=c.item;
        GET DIAGNOSTICS rc=ROW_COUNT;
      END IF;
      entity:=coalesce(entity,item.id,s.id,journal);
      payload:=jsonb_build_object('accountId',acct,'statementId',s.id,'itemId',item.id,'journalId',journal,
        'lineId',line,'autoMatched',rc,'idempotentReplay',false);
      action_name:='treasury.'||op;
      PERFORM audit.append_event(gen_random_uuid(),t,actor,action_name,'treasury',entity,prior,
        payload||jsonb_build_object('command',cmd-'rows','closingDifference',summary->>'difference',
          'autoPairs',CASE WHEN rc>0 THEN (SELECT jsonb_object_agg(id::text,line_id)
            FROM treasury.items WHERE statement_id=s.id AND method='auto') END),
        'Banking and treasury',corr,req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,
        payload,occurred_at,correlation_id,causation_id)
        VALUES(gen_random_uuid(),t,action_name,1,'treasury',entity,payload,clock_timestamp(),corr,req);
      UPDATE platform.idempotency_records SET response=payload WHERE tenant_id=t AND actor_id=actor AND idempotency_key=k;
      RETURN payload;
    END;
    $$;
    REVOKE ALL ON FUNCTION treasury.execute_command FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION treasury.execute_command TO erp_app;
  `);
}

export async function down(pgm: MigrationBuilder) {
  pgm.sql(`
    DO $$ BEGIN
      IF EXISTS(SELECT 1 FROM treasury.statements) OR EXISTS(SELECT 1 FROM treasury.postings) THEN
        RAISE EXCEPTION 'Cannot remove treasury with recorded activity';
      END IF;
    END $$;
    DROP INDEX sales.treasury_receipt_journal;
    DROP INDEX procurement.treasury_payment_journal;
    DROP SCHEMA treasury CASCADE;
  `);
}
