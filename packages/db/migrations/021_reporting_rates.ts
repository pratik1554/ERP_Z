import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder) {
  pgm.sql(`
    CREATE TABLE finance.reporting_rates (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      revision bigint GENERATED ALWAYS AS IDENTITY,
      base_currency text NOT NULL, currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$' AND currency<>base_currency),
      effective_from date NOT NULL, rate numeric(17,8) NOT NULL CHECK(rate>0 AND rate<1000000000),
      source text NOT NULL CHECK(length(trim(source)) BETWEEN 1 AND 160),
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(), recorded_by uuid NOT NULL
    );
    CREATE INDEX reporting_rate_lookup ON finance.reporting_rates
      (tenant_id,base_currency,currency,effective_from DESC,revision DESC);
    ALTER TABLE finance.reporting_rates ENABLE ROW LEVEL SECURITY;
    CREATE POLICY tenant_isolation ON finance.reporting_rates
      USING (tenant_id::text=current_setting('app.tenant_id',true));
    REVOKE ALL ON finance.reporting_rates FROM PUBLIC,erp_app;
    GRANT SELECT ON finance.reporting_rates TO erp_app;

    CREATE FUNCTION finance.record_reporting_rate(t uuid,actor uuid,target text,dt date,
      factor numeric,reference text,corr uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
      SET search_path=pg_catalog AS $$
    DECLARE r finance.reporting_rates; base text;
    BEGIN
      IF current_setting('app.tenant_id',true) IS DISTINCT FROM t::text THEN
        RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED';
      END IF;
      IF NOT EXISTS (SELECT FROM platform.tenant_memberships WHERE tenant_id=t AND user_id=actor
        AND enabled AND role='tenant_admin') THEN RAISE EXCEPTION 'TENANT_ADMIN_REQUIRED'; END IF;
      SELECT trim(base_currency) INTO STRICT base FROM platform.tenants WHERE id=t;
      IF factor<>round(factor,8) THEN RAISE EXCEPTION 'INVALID_REPORTING_RATE'; END IF;
      INSERT INTO finance.reporting_rates(id,tenant_id,base_currency,currency,effective_from,rate,source,recorded_by)
        VALUES(uuidv7(),t,base,target,dt,factor,trim(reference),actor) RETURNING * INTO r;
      PERFORM audit.append_event(uuidv7(),t,actor,'finance.rate.recorded','reporting_rate',r.id,
        NULL,to_jsonb(r),'Reporting exchange rate recorded',corr,uuidv7());
      RETURN r.id;
    END $$;
    REVOKE ALL ON FUNCTION finance.record_reporting_rate FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION finance.record_reporting_rate TO erp_app;
  `);
}
export function down(pgm: MigrationBuilder) {
  pgm.sql(`
    DO $$ BEGIN
      IF EXISTS(SELECT FROM finance.reporting_rates) THEN RAISE EXCEPTION 'REPORTING_RATE_HISTORY_EXISTS'; END IF;
    END $$;
    DROP FUNCTION finance.record_reporting_rate;
    DROP TABLE finance.reporting_rates;
  `);
}
