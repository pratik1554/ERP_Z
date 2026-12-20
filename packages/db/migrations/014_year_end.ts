import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder) {
  pgm.sql(String.raw`
    CREATE TABLE finance.year_closings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      fiscal_year int NOT NULL, cutoff date NOT NULL,
      period_id uuid NOT NULL REFERENCES finance.fiscal_periods(id),
      report jsonb NOT NULL, journal_id uuid UNIQUE, reversal_id uuid UNIQUE,
      closed_at timestamptz NOT NULL DEFAULT clock_timestamp(), closed_by uuid NOT NULL, reason text NOT NULL,
      reopened_at timestamptz, reopened_by uuid, reopen_reason text,
      FOREIGN KEY(tenant_id,journal_id) REFERENCES finance.journal_entries(tenant_id,id),
      FOREIGN KEY(tenant_id,reversal_id) REFERENCES finance.journal_entries(tenant_id,id) DEFERRABLE INITIALLY DEFERRED
    );
    CREATE UNIQUE INDEX one_active_close ON finance.year_closings(tenant_id,fiscal_year) WHERE reopened_at IS NULL;
    ALTER TABLE finance.year_closings ENABLE ROW LEVEL SECURITY;
    CREATE POLICY isolation ON finance.year_closings USING(tenant_id::text=current_setting('app.tenant_id',true));
    GRANT SELECT ON finance.year_closings TO erp_app;

    -- Closing net income belongs in retained earnings, not owner capital.
    INSERT INTO finance.accounts (id, tenant_id, code, name, type)
    SELECT gen_random_uuid(), id, '3100', 'Retained earnings', 'equity'
    FROM platform.tenants
    ON CONFLICT (tenant_id, code) DO NOTHING;
    UPDATE finance.accounts SET name = 'Owner capital'
    WHERE code = '3000' AND name = 'Retained Earnings';

    -- The ordinary period and journal APIs must not bypass a completed close.
    CREATE FUNCTION finance.guard_year() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
    SET search_path=pg_catalog,finance AS $$
    BEGIN
      IF TG_TABLE_NAME='journal_entries' THEN
        IF EXISTS(SELECT FROM finance.year_closings WHERE tenant_id=NEW.tenant_id AND
          ((journal_id=NEW.reverses_entry_id AND reversal_id IS DISTINCT FROM NEW.id)
            OR reversal_id=NEW.reverses_entry_id)) THEN RAISE EXCEPTION 'YEAR_LOCKED'; END IF;
      ELSE
        IF TG_OP='INSERT' THEN PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,14)); END IF;
        IF EXISTS(SELECT FROM finance.year_closings WHERE tenant_id=NEW.tenant_id AND reopened_at IS NULL
          AND (NEW.start_date<=cutoff OR NEW.fiscal_year=fiscal_year)) THEN RAISE EXCEPTION 'YEAR_LOCKED'; END IF;
      END IF;
      RETURN NEW;
    END $$;
    REVOKE ALL ON FUNCTION finance.guard_year FROM PUBLIC;
    CREATE TRIGGER year_period_guard AFTER INSERT OR UPDATE ON finance.fiscal_periods
      FOR EACH ROW EXECUTE FUNCTION finance.guard_year();
    CREATE TRIGGER year_journal_guard BEFORE INSERT ON finance.journal_entries
      FOR EACH ROW WHEN(NEW.reverses_entry_id IS NOT NULL) EXECUTE FUNCTION finance.guard_year();

    -- Return exact decimal strings. Positive signed amounts are debits.
    CREATE FUNCTION finance.year_preview(t uuid,y int) RETURNS jsonb LANGUAGE plpgsql STABLE
    SET search_path=pg_catalog,finance AS $$
    DECLARE first_day date; last_day date; days int; issues text[]:='{}'; result jsonb;
      final_period finance.fiscal_periods%ROWTYPE; existing finance.year_closings%ROWTYPE;
      unmatched_count int;
    BEGIN
      IF current_setting('app.tenant_id',true) IS DISTINCT FROM t::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      SELECT * INTO existing FROM finance.year_closings WHERE tenant_id=t AND fiscal_year=y AND reopened_at IS NULL;
      IF FOUND THEN
        IF EXISTS(SELECT FROM finance.fiscal_periods WHERE tenant_id=t AND start_date>existing.cutoff AND status<>'open')
          THEN issues:=array_append(issues,'Reopen later periods and years first.'); END IF;
        RETURN existing.report || jsonb_build_object('closeId',existing.id,'journalId',existing.journal_id,'issues',issues);
      END IF;
      SELECT min(start_date),max(end_date),sum(end_date-start_date+1) INTO first_day,last_day,days
        FROM finance.fiscal_periods WHERE tenant_id=t AND fiscal_year=y;
      IF first_day IS NULL THEN RAISE EXCEPTION 'PERIOD_NOT_FOUND'; END IF;
      SELECT * INTO STRICT final_period FROM finance.fiscal_periods WHERE tenant_id=t AND end_date=last_day;
      IF first_day+interval '1 year'<>last_day+1 OR days<>last_day-first_day+1 THEN
        issues:=array_append(issues,'Define a continuous 12-month fiscal year.'); END IF;
      IF last_day>=current_date THEN issues:=array_append(issues,'Wait until the fiscal year has ended.'); END IF;
      IF final_period.status<>'open' THEN issues:=array_append(issues,'Reopen the final period for the closing entry.'); END IF;
      IF EXISTS(SELECT FROM finance.fiscal_periods WHERE tenant_id=t AND end_date<last_day AND status<>'hard_closed')
        THEN issues:=array_append(issues,'Hard-close all earlier periods first.'); END IF;
      IF NOT EXISTS(SELECT FROM finance.fiscal_periods WHERE tenant_id=t AND start_date=last_day+1 AND fiscal_year=y+1 AND status='open')
        THEN issues:=array_append(issues,'Create or open the next fiscal year starting the following day.'); END IF;
      IF NOT EXISTS(SELECT FROM finance.accounts WHERE tenant_id=t AND is_active AND code='3100' AND type='equity')
        THEN issues:=array_append(issues,'Active equity account 3100 (retained earnings) is required.'); END IF;
      IF EXISTS(SELECT FROM treasury.statements WHERE tenant_id=t AND starts<=last_day AND finalized_at IS NULL)
        THEN issues:=array_append(issues,'Finalize or discard draft bank statements covering this year or earlier.'); END IF;
      SELECT count(*) INTO unmatched_count FROM treasury.book b JOIN finance.accounts a ON a.id=b.account_id
        WHERE b.tenant_id=t AND b.booked<=last_day AND a.type='asset' AND a.code ~ '^10[0-9]{2}$' AND b.item_id IS NULL;
      -- unmatched_count is reported for review, not a hard block: cash sales posted
      -- by journal legitimately have no bank statement. Draft statements ARE blocked above.

      WITH balances AS (
        SELECT a.id,a.code,a.name,a.type,a.is_active,
          coalesce(sum(l.debit-l.credit) FILTER(WHERE e.business_date<first_day),0) prior,
          coalesce(sum(l.debit-l.credit) FILTER(WHERE e.business_date>=first_day),0) movement
        FROM finance.accounts a LEFT JOIN (finance.journal_lines l JOIN finance.journal_entries e
          ON e.tenant_id=l.tenant_id AND e.id=l.entry_id AND e.business_date<=last_day)
          ON l.tenant_id=a.tenant_id AND l.account_id=a.id
        WHERE a.tenant_id=t GROUP BY a.id
      ), income AS (
        SELECT * FROM balances WHERE type IN ('revenue','expense')
      ), totals AS (
        SELECT coalesce(-sum(movement),0) net FROM income
      ), entries AS (
        SELECT id,code,name,-movement amount FROM income WHERE movement<>0
        UNION ALL SELECT id,code,name,-net FROM balances,totals WHERE code='3100' AND net<>0
      ), opening AS (
        SELECT code,name,prior+movement-CASE WHEN code='3100' THEN net ELSE 0 END amount
        FROM balances,totals WHERE type IN ('asset','liability','equity')
      )
      SELECT jsonb_build_object('year',y,'start',first_day,'end',last_day,'next',last_day+1,
        'revision',(SELECT count(*) FROM finance.year_closings WHERE tenant_id=t AND fiscal_year=y),
        'unmatched',unmatched_count,
        'periodId',final_period.id,'net',net::text,'closeId',NULL,'journalId',NULL,
        'lines',coalesce((SELECT jsonb_agg(jsonb_build_object('account_id',id,'code',code,'name',name,
          'debit',greatest(amount,0)::text,'credit',greatest(-amount,0)::text) ORDER BY code) FROM entries),'[]'),
        'opening',coalesce((SELECT jsonb_agg(jsonb_build_object('code',code,'name',name,
          'debit',greatest(amount,0)::text,'credit',greatest(-amount,0)::text) ORDER BY code) FROM opening WHERE amount<>0),'[]'),
        'issues',array_remove(issues || ARRAY[
          CASE WHEN EXISTS(SELECT FROM income WHERE prior<>0) THEN 'Close outstanding prior-year income and expense balances first.' END,
          CASE WHEN EXISTS(SELECT FROM balances WHERE NOT is_active AND prior+movement<>0) THEN 'Review inactive accounts with balances.' END,
          CASE WHEN (SELECT count(*) FROM entries)>100 THEN 'Closing entry exceeds the 100-line journal limit.' END,
          CASE WHEN (SELECT sum(amount) FROM opening)<>0 THEN 'Opening balances do not balance.' END
        ],NULL)) INTO result FROM totals;
      RETURN result;
    END $$;
    REVOKE ALL ON FUNCTION finance.year_preview FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION finance.year_preview TO erp_app;

    CREATE FUNCTION finance.change_year(t uuid,actor uuid,k text,h text,cmd jsonb,corr uuid,req uuid)
    RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,finance AS $$
    DECLARE y int:=(cmd->>'year')::int; op text:=cmd->>'action'; note text:=trim(cmd->>'reason');
      prev platform.idempotency_records%ROWTYPE; preview jsonb; lines jsonb; original uuid; journal uuid;
      entity uuid; period uuid; dt date; currency_code character(3); payload jsonb; event_name text;
    BEGIN
      IF current_setting('app.tenant_id',true) IS DISTINCT FROM t::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS(SELECT FROM platform.tenant_memberships WHERE tenant_id=t AND user_id=actor AND enabled AND role='tenant_admin')
        THEN RAISE EXCEPTION 'PERIOD_ADMIN_REQUIRED'; END IF;
      IF coalesce(op,'') NOT IN ('close','reopen') OR length(coalesce(note,'')) NOT BETWEEN 3 AND 500
        OR length(trim(coalesce(k,''))) NOT BETWEEN 1 AND 128 THEN RAISE EXCEPTION 'INVALID_PERIOD_TRANSITION'; END IF;
      INSERT INTO platform.idempotency_records(tenant_id,actor_id,idempotency_key,request_hash)
        VALUES(t,actor,k,h) ON CONFLICT DO NOTHING;
      SELECT * INTO STRICT prev FROM platform.idempotency_records WHERE tenant_id=t AND actor_id=actor AND idempotency_key=k FOR UPDATE;
      IF prev.request_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
      IF prev.response IS NOT NULL THEN RETURN prev.response || '{"idempotentReplay":true}'::jsonb; END IF;

      PERFORM pg_advisory_xact_lock(hashtextextended('treasury:'||t::text,0));
      PERFORM pg_advisory_xact_lock(hashtextextended(t::text,14));
      PERFORM 1 FROM finance.fiscal_periods WHERE tenant_id=t ORDER BY start_date FOR UPDATE;
      SELECT base_currency INTO STRICT currency_code FROM platform.tenants WHERE id=t;
      preview:=finance.year_preview(t,y);
      IF encode(public.digest(preview::text,'sha256'),'hex') IS DISTINCT FROM cmd->>'version'
        OR (op='close')<>(preview->>'closeId' IS NULL) THEN RAISE EXCEPTION 'YEAR_CHANGED'; END IF;
      IF jsonb_array_length(preview->'issues')>0 THEN RAISE EXCEPTION 'YEAR_BLOCKED'; END IF;
      period:=(preview->>'periodId')::uuid; dt:=(preview->>'end')::date;
      lines:=preview->'lines';
      IF jsonb_array_length(lines)>0 THEN journal:=gen_random_uuid(); END IF;
      IF op='reopen' THEN
        entity:=(preview->>'closeId')::uuid; original:=(preview->>'journalId')::uuid;
        UPDATE finance.year_closings SET reopened_at=clock_timestamp(),reopened_by=actor,reopen_reason=note,reversal_id=journal
          WHERE tenant_id=t AND id=entity AND reopened_at IS NULL;
        IF NOT FOUND THEN RAISE EXCEPTION 'YEAR_CHANGED'; END IF;
        PERFORM finance.set_period_status(period,t,actor,'open',note,corr,req,gen_random_uuid());
        SELECT jsonb_agg(line||jsonb_build_object('debit',line->>'credit','credit',line->>'debit') ORDER BY ord)
          INTO lines FROM jsonb_array_elements(lines) WITH ORDINALITY AS src(line,ord);
      END IF;
      IF journal IS NOT NULL THEN
        PERFORM finance.post_journal(journal,gen_random_uuid(),gen_random_uuid(),t,actor,
          'year:'||journal,encode(public.digest('year:'||journal,'sha256'),'hex'),dt,
          'Fiscal year '||y||' '||op,currency_code,lines,original,note,corr,req);
      END IF;
      IF op='close' THEN
        PERFORM finance.set_period_status(period,t,actor,'hard_closed',note,corr,req,gen_random_uuid());
        INSERT INTO finance.year_closings(tenant_id,fiscal_year,period_id,cutoff,report,journal_id,closed_by,reason)
          VALUES(t,y,period,dt,preview,journal,actor,note) RETURNING id INTO entity;
      END IF;
      event_name:=CASE WHEN op='close' THEN 'finance.year.closed' ELSE 'finance.year.reopened' END;
      payload:=jsonb_build_object('year',y,'closeId',entity,'journalId',journal,'net',preview->>'net','idempotentReplay',false);
      PERFORM audit.append_event(gen_random_uuid(),t,actor,event_name,'fiscal_year',entity,NULL,
        payload||jsonb_build_object('version',cmd->>'version','original',original),note,corr,req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,
        payload,occurred_at,correlation_id,causation_id)
        VALUES(gen_random_uuid(),t,event_name,1,'fiscal_year',entity,payload,clock_timestamp(),corr,req);
      UPDATE platform.idempotency_records SET response=payload WHERE tenant_id=t AND actor_id=actor AND idempotency_key=k;
      RETURN payload;
    END $$;
    REVOKE ALL ON FUNCTION finance.change_year FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION finance.change_year TO erp_app;
  `);
}

export async function down(pgm: MigrationBuilder) {
  pgm.sql(`
    DO $$ BEGIN IF EXISTS(SELECT FROM finance.year_closings) THEN RAISE EXCEPTION 'Year-end history exists'; END IF; END $$;
    DROP FUNCTION finance.change_year, finance.year_preview;
    DROP TRIGGER year_period_guard ON finance.fiscal_periods;
    DROP TRIGGER year_journal_guard ON finance.journal_entries;
    DROP FUNCTION finance.guard_year;
    DROP TABLE finance.year_closings;
  `);
}
