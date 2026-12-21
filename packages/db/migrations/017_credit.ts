import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder) {
  pgm.sql(`
    CREATE INDEX open_customer_invoices ON sales.invoices(tenant_id,customer_id) WHERE status='posted';
    CREATE FUNCTION sales.check_credit() RETURNS trigger LANGUAGE plpgsql
    SET search_path=pg_catalog AS $$
    DECLARE ceiling numeric; outstanding numeric;
    BEGIN
      SELECT credit_limit INTO STRICT ceiling FROM sales.customers
      WHERE tenant_id=NEW.tenant_id AND id=NEW.customer_id FOR UPDATE;
      IF ceiling IS NOT NULL THEN
        SELECT coalesce(sum((sales.invoice_json(i.tenant_id,i.id)->>'amountOutstanding')::numeric),0)
        INTO outstanding FROM sales.invoices i
        WHERE i.tenant_id=NEW.tenant_id AND i.customer_id=NEW.customer_id AND i.status='posted';
        IF outstanding + NEW.total_amount > ceiling THEN
          RAISE EXCEPTION 'CREDIT_LIMIT_EXCEEDED';
        END IF;
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER enforce_credit BEFORE INSERT ON sales.invoices
    FOR EACH ROW WHEN (NEW.status='posted') EXECUTE FUNCTION sales.check_credit();
  `);
}

export function down(pgm: MigrationBuilder) {
  pgm.sql(`
    DROP TRIGGER enforce_credit ON sales.invoices;
    DROP FUNCTION sales.check_credit();
    DROP INDEX sales.open_customer_invoices;
  `);
}
