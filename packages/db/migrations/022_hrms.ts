import type { MigrationBuilder } from 'node-pg-migrate';

// HRMS slice: employees, leave requests and a monthly payroll run that posts
// one balanced journal (salary expense debited; PF/ESI/PT/TDS payables and the
// net bank payment credited). Statutory deductions use simplified FY2024-25
// new-regime parameters documented in docs/hrms-payroll.md.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    CREATE SCHEMA hrms;
    REVOKE ALL ON SCHEMA hrms FROM PUBLIC;
    GRANT USAGE ON SCHEMA hrms TO erp_app;

    INSERT INTO finance.accounts (id, tenant_id, code, name, type)
    SELECT gen_random_uuid(), t.id, a.code, a.name, a.kind
    FROM platform.tenants t CROSS JOIN (VALUES
      ('1010', 'Operating bank', 'asset'),
      ('5400', 'Salaries and wages', 'expense'),
      ('2050', 'Provident fund payable', 'liability'),
      ('2060', 'ESI payable', 'liability'),
      ('2070', 'Professional tax payable', 'liability'),
      ('2080', 'TDS payable', 'liability')
    ) a(code, name, kind)
    ON CONFLICT (tenant_id, code) DO NOTHING;

    CREATE TABLE hrms.employees (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      code text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'),
      name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
      email text CHECK (email IS NULL OR length(trim(email)) BETWEEN 1 AND 254),
      phone text CHECK (phone IS NULL OR length(trim(phone)) BETWEEN 1 AND 30),
      department text CHECK (department IS NULL OR length(trim(department)) BETWEEN 1 AND 80),
      designation text CHECK (designation IS NULL OR length(trim(designation)) BETWEEN 1 AND 80),
      joined_date date NOT NULL,
      monthly_gross numeric(20,6) NOT NULL CHECK (monthly_gross >= 0),
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'on_leave', 'terminated')),
      is_active boolean NOT NULL DEFAULT true,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      updated_by uuid,
      version integer NOT NULL DEFAULT 1,
      UNIQUE (tenant_id, code),
      UNIQUE (tenant_id, id)
    );

    CREATE TABLE hrms.leave_requests (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      employee_id uuid NOT NULL,
      leave_type text NOT NULL CHECK (leave_type IN ('annual', 'sick', 'casual', 'other')),
      from_date date NOT NULL,
      to_date date NOT NULL,
      workdays integer NOT NULL CHECK (workdays > 0),
      reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 500),
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      decided_by uuid,
      decided_at timestamptz,
      decision_reason text CHECK (decision_reason IS NULL OR length(trim(decision_reason)) BETWEEN 0 AND 500),
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (to_date >= from_date),
      UNIQUE (tenant_id, id),
      FOREIGN KEY (tenant_id, employee_id) REFERENCES hrms.employees(tenant_id, id)
    );
    CREATE INDEX leave_requests_employee_idx ON hrms.leave_requests (tenant_id, employee_id, from_date);

    CREATE TABLE hrms.payroll_runs (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES platform.tenants(id),
      month text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
      pay_date date,
      status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted')),
      gross_total numeric(20,6) NOT NULL DEFAULT 0 CHECK (gross_total >= 0),
      pf_total numeric(20,6) NOT NULL DEFAULT 0 CHECK (pf_total >= 0),
      esi_total numeric(20,6) NOT NULL DEFAULT 0 CHECK (esi_total >= 0),
      pt_total numeric(20,6) NOT NULL DEFAULT 0 CHECK (pt_total >= 0),
      tds_total numeric(20,6) NOT NULL DEFAULT 0 CHECK (tds_total >= 0),
      net_total numeric(20,6) NOT NULL DEFAULT 0 CHECK (net_total >= 0),
      journal_entry_id uuid,
      posted_by uuid,
      posted_at timestamptz,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, month),
      UNIQUE (tenant_id, id),
      FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES finance.journal_entries(tenant_id, id)
    );

    CREATE TABLE hrms.payslips (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      run_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      employee_code text NOT NULL,
      employee_name text NOT NULL,
      gross numeric(20,6) NOT NULL CHECK (gross >= 0),
      pf numeric(20,6) NOT NULL CHECK (pf >= 0),
      esi numeric(20,6) NOT NULL CHECK (esi >= 0),
      professional_tax numeric(20,6) NOT NULL CHECK (professional_tax >= 0),
      tds numeric(20,6) NOT NULL CHECK (tds >= 0),
      net numeric(20,6) NOT NULL CHECK (net >= 0),
      UNIQUE (tenant_id, id),
      UNIQUE (run_id, employee_id),
      FOREIGN KEY (tenant_id, run_id) REFERENCES hrms.payroll_runs(tenant_id, id),
      FOREIGN KEY (tenant_id, employee_id) REFERENCES hrms.employees(tenant_id, id)
    );
    CREATE INDEX payslips_run_idx ON hrms.payslips (tenant_id, run_id);

    ALTER TABLE hrms.employees ENABLE ROW LEVEL SECURITY;
    ALTER TABLE hrms.leave_requests ENABLE ROW LEVEL SECURITY;
    ALTER TABLE hrms.payroll_runs ENABLE ROW LEVEL SECURITY;
    ALTER TABLE hrms.payslips ENABLE ROW LEVEL SECURITY;
    CREATE POLICY tenant_isolation ON hrms.employees
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON hrms.leave_requests
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON hrms.payroll_runs
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    CREATE POLICY tenant_isolation ON hrms.payslips
      USING (tenant_id::text = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));
    GRANT SELECT ON hrms.employees, hrms.leave_requests, hrms.payroll_runs, hrms.payslips TO erp_app;
  `);

  pgm.sql(String.raw`
    CREATE FUNCTION hrms.employee_json(p_tenant uuid, p_employee uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hrms AS $$
      SELECT jsonb_build_object(
        'id', e.id, 'code', e.code, 'name', e.name, 'email', e.email, 'phone', e.phone,
        'department', e.department, 'designation', e.designation,
        'joinedDate', e.joined_date::text, 'monthlyGross', e.monthly_gross::text,
        'status', e.status, 'isActive', e.is_active, 'version', e.version,
        'createdAt', to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'updatedAt', to_char(e.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ) FROM hrms.employees e WHERE e.tenant_id = p_tenant AND e.id = p_employee;
    $$;

    CREATE FUNCTION hrms.create_employee(
      p_id uuid, p_tenant uuid, p_actor uuid, p_code text, p_name text, p_email text,
      p_phone text, p_department text, p_designation text, p_joined date, p_gross numeric,
      p_audit uuid, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, hrms, audit, events AS $$
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'HR_WRITE_FORBIDDEN'; END IF;
      IF p_gross IS NULL OR p_gross < 0 OR p_gross >= 1e14 OR p_gross <> round(p_gross,6) THEN RAISE EXCEPTION 'INVALID_EMPLOYEE'; END IF;
      BEGIN
        INSERT INTO hrms.employees(id,tenant_id,code,name,email,phone,department,designation,joined_date,monthly_gross,created_by)
        VALUES(p_id,p_tenant,p_code,p_name,NULLIF(trim(p_email),''),NULLIF(trim(p_phone),''),
          NULLIF(trim(p_department),''),NULLIF(trim(p_designation),''),p_joined,p_gross,p_actor);
      EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'EMPLOYEE_EXISTS'; END;
      PERFORM audit.append_event(p_audit,p_tenant,p_actor,'hrms.employee.created','employee',p_id,
        NULL,hrms.employee_json(p_tenant,p_id),'Employee created',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'hrms.employee.created',1,'employee',p_id,hrms.employee_json(p_tenant,p_id),clock_timestamp(),p_corr,p_req);
      RETURN hrms.employee_json(p_tenant,p_id);
    END;
    $$;

    CREATE FUNCTION hrms.update_employee(
      p_tenant uuid, p_actor uuid, p_id uuid, p_expected integer, p_fields jsonb,
      p_audit uuid, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, hrms, audit, events AS $$
    DECLARE v hrms.employees%ROWTYPE; v_before jsonb; v_after jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'HR_WRITE_FORBIDDEN'; END IF;
      SELECT * INTO v FROM hrms.employees WHERE tenant_id=p_tenant AND id=p_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'EMPLOYEE_NOT_FOUND'; END IF;
      IF v.version <> p_expected THEN RAISE EXCEPTION 'MASTER_VERSION_CONFLICT'; END IF;
      v_before := hrms.employee_json(p_tenant,p_id);
      UPDATE hrms.employees SET
        name = COALESCE(NULLIF(trim(p_fields->>'name'),''), name),
        email = CASE WHEN p_fields ? 'email' THEN NULLIF(trim(p_fields->>'email'),'') ELSE email END,
        phone = CASE WHEN p_fields ? 'phone' THEN NULLIF(trim(p_fields->>'phone'),'') ELSE phone END,
        department = CASE WHEN p_fields ? 'department' THEN NULLIF(trim(p_fields->>'department'),'') ELSE department END,
        designation = CASE WHEN p_fields ? 'designation' THEN NULLIF(trim(p_fields->>'designation'),'') ELSE designation END,
        monthly_gross = COALESCE((p_fields->>'monthlyGross')::numeric, monthly_gross),
        status = CASE WHEN (p_fields->>'status') IN ('active','on_leave','terminated') THEN p_fields->>'status' ELSE status END,
        is_active = COALESCE((p_fields->>'isActive')::boolean, is_active),
        version = version + 1, updated_at = now(), updated_by = p_actor
      WHERE tenant_id=p_tenant AND id=p_id;
      v_after := hrms.employee_json(p_tenant,p_id);
      PERFORM audit.append_event(p_audit,p_tenant,p_actor,'hrms.employee.updated','employee',p_id,
        v_before,v_after,'Employee updated',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'hrms.employee.updated',1,'employee',p_id,v_after,clock_timestamp(),p_corr,p_req);
      RETURN v_after;
    END;
    $$;

    CREATE FUNCTION hrms.leave_json(p_tenant uuid, p_leave uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hrms AS $$
      SELECT jsonb_build_object(
        'id', l.id, 'employeeId', l.employee_id, 'employeeName', e.name,
        'leaveType', l.leave_type, 'fromDate', l.from_date::text, 'toDate', l.to_date::text,
        'workdays', l.workdays, 'reason', l.reason, 'status', l.status,
        'decidedBy', l.decided_by, 'decisionReason', l.decision_reason,
        'createdAt', to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ) FROM hrms.leave_requests l JOIN hrms.employees e
        ON e.tenant_id = l.tenant_id AND e.id = l.employee_id
      WHERE l.tenant_id = p_tenant AND l.id = p_leave;
    $$;

    CREATE FUNCTION hrms.create_leave_request(
      p_id uuid, p_tenant uuid, p_actor uuid, p_employee uuid, p_type text,
      p_from date, p_to date, p_reason text, p_audit uuid, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, hrms, audit, events AS $$
    DECLARE v_days integer;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'HR_WRITE_FORBIDDEN'; END IF;
      IF p_type IS NULL OR p_type NOT IN ('annual','sick','casual','other')
        OR p_from IS NULL OR p_to IS NULL OR p_to < p_from
        OR p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 3 AND 500
        THEN RAISE EXCEPTION 'INVALID_LEAVE_DATES'; END IF;
      IF NOT EXISTS (SELECT 1 FROM hrms.employees WHERE tenant_id=p_tenant AND id=p_employee AND is_active) THEN
        RAISE EXCEPTION 'EMPLOYEE_NOT_FOUND';
      END IF;
      SELECT count(*) INTO v_days FROM generate_series(p_from, p_to, interval '1 day') d
        WHERE extract(dow from d) NOT IN (0, 6);
      IF v_days <= 0 THEN RAISE EXCEPTION 'INVALID_LEAVE_DATES'; END IF;
      INSERT INTO hrms.leave_requests(id,tenant_id,employee_id,leave_type,from_date,to_date,workdays,reason,created_by)
      VALUES(p_id,p_tenant,p_employee,p_type,p_from,p_to,v_days,trim(p_reason),p_actor);
      PERFORM audit.append_event(p_audit,p_tenant,p_actor,'hrms.leave.requested','leave_request',p_id,
        NULL,hrms.leave_json(p_tenant,p_id),'Leave requested',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'hrms.leave.requested',1,'leave_request',p_id,hrms.leave_json(p_tenant,p_id),clock_timestamp(),p_corr,p_req);
      RETURN hrms.leave_json(p_tenant,p_id);
    END;
    $$;

    CREATE FUNCTION hrms.decide_leave(
      p_tenant uuid, p_actor uuid, p_id uuid, p_approve boolean, p_reason text,
      p_audit uuid, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, hrms, audit, events AS $$
    DECLARE v hrms.leave_requests%ROWTYPE; v_before jsonb; v_after jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'HR_WRITE_FORBIDDEN'; END IF;
      SELECT * INTO v FROM hrms.leave_requests WHERE tenant_id=p_tenant AND id=p_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'LEAVE_NOT_FOUND'; END IF;
      IF v.status <> 'pending' THEN RAISE EXCEPTION 'LEAVE_NOT_PENDING'; END IF;
      v_before := hrms.leave_json(p_tenant,p_id);
      UPDATE hrms.leave_requests SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
        decided_by = p_actor, decided_at = clock_timestamp(),
        decision_reason = NULLIF(trim(coalesce(p_reason,'')),'')
      WHERE tenant_id=p_tenant AND id=p_id;
      v_after := hrms.leave_json(p_tenant,p_id);
      PERFORM audit.append_event(p_audit,p_tenant,p_actor,'hrms.leave.decided','leave_request',p_id,
        v_before,v_after,'Leave decided',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'hrms.leave.decided',1,'leave_request',p_id,v_after,clock_timestamp(),p_corr,p_req);
      RETURN v_after;
    END;
    $$;
  `);

  // Payroll: simplified statutory deductions (see docs/hrms-payroll.md).
  pgm.sql(String.raw`
    CREATE FUNCTION hrms.run_json(p_tenant uuid, p_run uuid)
    RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hrms AS $$
      SELECT jsonb_build_object(
        'id', r.id, 'month', r.month, 'payDate', r.pay_date::text, 'status', r.status,
        'grossTotal', r.gross_total::text, 'pfTotal', r.pf_total::text, 'esiTotal', r.esi_total::text,
        'ptTotal', r.pt_total::text, 'tdsTotal', r.tds_total::text, 'netTotal', r.net_total::text,
        'journalEntryId', r.journal_entry_id,
        'postedAt', CASE WHEN r.posted_at IS NULL THEN NULL ELSE to_char(r.posted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END,
        'createdAt', to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'payslips', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id', p.id, 'employeeId', p.employee_id, 'employeeCode', p.employee_code,
          'employeeName', p.employee_name, 'gross', p.gross::text, 'pf', p.pf::text,
          'esi', p.esi::text, 'professionalTax', p.professional_tax::text,
          'tds', p.tds::text, 'net', p.net::text) ORDER BY p.employee_code)
          FROM hrms.payslips p WHERE p.tenant_id = r.tenant_id AND p.run_id = r.id), '[]'::jsonb)
      ) FROM hrms.payroll_runs r WHERE r.tenant_id = p_tenant AND r.id = p_run;
    $$;

    CREATE FUNCTION hrms.generate_payroll(
      p_id uuid, p_tenant uuid, p_actor uuid, p_month text, p_audit uuid, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, hrms, audit, events AS $$
    DECLARE
      v_start date := (p_month || '-01')::date;
      v_end date := (v_start + interval '1 month - 1 day')::date;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'HR_WRITE_FORBIDDEN'; END IF;
      IF p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'INVALID_PAYROLL_MONTH'; END IF;
      BEGIN
        INSERT INTO hrms.payroll_runs(id,tenant_id,month,created_by) VALUES(p_id,p_tenant,p_month,p_actor);
      EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'PAYROLL_EXISTS'; END;
      INSERT INTO hrms.payslips(id,tenant_id,run_id,employee_id,employee_code,employee_name,gross,pf,esi,professional_tax,tds,net)
      WITH calc AS (
        SELECT e.id, e.code, e.name, e.monthly_gross AS gross,
          least(round(e.monthly_gross * 0.12, 6), 1800) AS pf,
          CASE WHEN e.monthly_gross <= 21000 THEN round(e.monthly_gross * 0.0075, 6) ELSE 0 END AS esi,
          CASE WHEN e.monthly_gross >= 7500 THEN 200 ELSE 0 END AS pt,
          CASE WHEN e.monthly_gross * 12 - 75000 <= 700000 THEN 0
               ELSE round((
                 greatest(e.monthly_gross * 12 - 75000 - 1200000, 0) * 0.30
                 + greatest(least(e.monthly_gross * 12 - 75000, 1500000) - 1200000, 0) * 0.20
                 + greatest(least(e.monthly_gross * 12 - 75000, 1200000) - 1000000, 0) * 0.15
                 + greatest(least(e.monthly_gross * 12 - 75000, 1000000) - 700000, 0) * 0.10
                 + greatest(least(e.monthly_gross * 12 - 75000, 700000) - 300000, 0) * 0.05
               ) / 12, 6) END AS tds_raw
        FROM hrms.employees e
        WHERE e.tenant_id = p_tenant AND e.is_active AND e.status = 'active' AND e.joined_date <= v_end
      ), capped AS (
        SELECT *, least(tds_raw, greatest(gross - pf - esi - pt, 0)) AS tds FROM calc
      )
      SELECT gen_random_uuid(), p_tenant, p_id, id, code, name, gross, pf, esi, pt, tds,
        gross - pf - esi - pt - tds
      FROM capped;
      UPDATE hrms.payroll_runs r SET
        gross_total = (SELECT coalesce(sum(gross),0) FROM hrms.payslips WHERE tenant_id=p_tenant AND run_id=p_id),
        pf_total = (SELECT coalesce(sum(pf),0) FROM hrms.payslips WHERE tenant_id=p_tenant AND run_id=p_id),
        esi_total = (SELECT coalesce(sum(esi),0) FROM hrms.payslips WHERE tenant_id=p_tenant AND run_id=p_id),
        pt_total = (SELECT coalesce(sum(professional_tax),0) FROM hrms.payslips WHERE tenant_id=p_tenant AND run_id=p_id),
        tds_total = (SELECT coalesce(sum(tds),0) FROM hrms.payslips WHERE tenant_id=p_tenant AND run_id=p_id),
        net_total = (SELECT coalesce(sum(net),0) FROM hrms.payslips WHERE tenant_id=p_tenant AND run_id=p_id)
      WHERE tenant_id=p_tenant AND id=p_id;
      PERFORM audit.append_event(p_audit,p_tenant,p_actor,'hrms.payroll.generated','payroll_run',p_id,
        NULL,hrms.run_json(p_tenant,p_id),'Payroll generated',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'hrms.payroll.generated',1,'payroll_run',p_id,hrms.run_json(p_tenant,p_id),clock_timestamp(),p_corr,p_req);
      RETURN hrms.run_json(p_tenant,p_id);
    END;
    $$;

    CREATE FUNCTION hrms.post_payroll(
      p_tenant uuid, p_actor uuid, p_id uuid, p_pay_date date, p_corr uuid, p_req uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, platform, hrms, finance, audit, events, public AS $$
    DECLARE
      v hrms.payroll_runs%ROWTYPE;
      v_journal uuid := gen_random_uuid();
      v_lines jsonb;
      v_currency character(3);
      v_after jsonb;
    BEGIN
      IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED'; END IF;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships WHERE tenant_id=p_tenant AND user_id=p_actor
        AND enabled AND role IN ('tenant_admin','accountant')) THEN RAISE EXCEPTION 'HR_WRITE_FORBIDDEN'; END IF;
      SELECT * INTO v FROM hrms.payroll_runs WHERE tenant_id=p_tenant AND id=p_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'PAYROLL_NOT_FOUND'; END IF;
      IF v.status <> 'draft' THEN RAISE EXCEPTION 'PAYROLL_NOT_POSTABLE'; END IF;
      IF v.gross_total <= 0 THEN RAISE EXCEPTION 'PAYROLL_NOT_POSTABLE'; END IF;
      SELECT jsonb_agg(jsonb_build_object('account_id', a.id, 'debit', greatest(x.amount,0)::text,
        'credit', greatest(-x.amount,0)::text, 'description', 'Payroll ' || v.month) ORDER BY x.code)
      INTO v_lines FROM (
        SELECT * FROM (VALUES
          ('5400', v.gross_total), ('1010', -v.net_total), ('2050', -v.pf_total),
          ('2060', -v.esi_total), ('2070', -v.pt_total), ('2080', -v.tds_total)
        ) AS t(code, amount) WHERE amount <> 0
      ) x LEFT JOIN finance.accounts a ON a.tenant_id=p_tenant AND a.code=x.code AND a.is_active;
      IF v_lines IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) j WHERE j->>'account_id' IS NULL) THEN
        RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING';
      END IF;
      SELECT base_currency INTO v_currency FROM platform.tenants WHERE id=p_tenant;
      PERFORM finance.post_journal(v_journal, gen_random_uuid(), gen_random_uuid(), p_tenant, p_actor,
        'hrms-payroll:' || p_id::text, encode(public.digest('hrms-payroll:' || p_id::text,'sha256'),'hex'),
        p_pay_date, 'Payroll ' || v.month, v_currency, v_lines, NULL, NULL, p_corr, p_req);
      UPDATE hrms.payroll_runs SET status='posted', pay_date=p_pay_date, journal_entry_id=v_journal,
        posted_by=p_actor, posted_at=clock_timestamp() WHERE tenant_id=p_tenant AND id=p_id;
      v_after := hrms.run_json(p_tenant,p_id);
      PERFORM audit.append_event(gen_random_uuid(),p_tenant,p_actor,'hrms.payroll.posted','payroll_run',p_id,
        NULL,v_after,'Payroll posted',p_corr,p_req);
      INSERT INTO events.outbox(id,tenant_id,event_type,event_version,aggregate_type,aggregate_id,payload,occurred_at,correlation_id,causation_id)
      VALUES(gen_random_uuid(),p_tenant,'hrms.payroll.posted',1,'payroll_run',p_id,v_after,clock_timestamp(),p_corr,p_req);
      RETURN v_after;
    END;
    $$;

    REVOKE ALL ON FUNCTION hrms.employee_json, hrms.leave_json, hrms.run_json,
      hrms.create_employee, hrms.update_employee, hrms.create_leave_request,
      hrms.decide_leave, hrms.generate_payroll, hrms.post_payroll FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION hrms.create_employee, hrms.update_employee,
      hrms.create_leave_request, hrms.decide_leave, hrms.generate_payroll, hrms.post_payroll TO erp_app;
    GRANT EXECUTE ON FUNCTION hrms.employee_json, hrms.leave_json, hrms.run_json TO erp_app;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(String.raw`
    DROP SCHEMA hrms CASCADE;
    DELETE FROM finance.accounts WHERE code IN ('5400','2050','2060','2070','2080')
      AND NOT EXISTS (SELECT 1 FROM finance.journal_lines l WHERE l.account_id = finance.accounts.id);
  `);
}