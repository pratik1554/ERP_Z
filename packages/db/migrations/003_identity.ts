import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    CREATE UNIQUE INDEX users_normalized_email ON platform.users (lower(email));
    ALTER TABLE platform.tenant_memberships
      ADD COLUMN enabled boolean NOT NULL DEFAULT true,
      ADD COLUMN password_hash text,
      ADD COLUMN setup_hash text,
      ADD COLUMN setup_until timestamptz,
      ADD COLUMN failures integer NOT NULL DEFAULT 0,
      ADD COLUMN locked_until timestamptz;

    CREATE TABLE platform.sessions (
      digest text PRIMARY KEY CHECK (length(digest) = 64),
      tenant_id uuid NOT NULL,
      user_id uuid NOT NULL,
      expires_at timestamptz NOT NULL,
      FOREIGN KEY (tenant_id, user_id) REFERENCES platform.tenant_memberships
    );
    CREATE INDEX sessions_by_member ON platform.sessions(tenant_id,user_id);
    ALTER TABLE platform.sessions ENABLE ROW LEVEL SECURITY;
    CREATE POLICY tenant_isolation ON platform.sessions
      USING (tenant_id::text = current_setting('app.tenant_id', true));

    CREATE FUNCTION platform.member_enabled(t uuid, u uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
      SELECT EXISTS (SELECT 1 FROM platform.tenant_memberships
        WHERE tenant_id = t AND user_id = u AND enabled);
    $$;

    CREATE FUNCTION platform.directory(t uuid, actor uuid)
    RETURNS TABLE(id uuid, email text, name text, role text, enabled boolean, method text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
      SELECT u.id, u.email, u.display_name, m.role, m.enabled,
        CASE WHEN starts_with(u.auth_subject,'oidc:') THEN 'sso'
             WHEN m.password_hash IS NOT NULL THEN 'password' ELSE 'pending' END
      FROM platform.tenant_memberships m JOIN platform.users u ON u.id = m.user_id
      WHERE m.tenant_id = t AND t::text = current_setting('app.tenant_id',true)
        AND EXISTS (SELECT 1 FROM platform.tenant_memberships a
          WHERE a.tenant_id=t AND a.user_id=actor AND a.role='tenant_admin' AND a.enabled)
      ORDER BY lower(u.display_name), u.id;
    $$;

    CREATE FUNCTION platform.manage_member(t uuid, actor uuid, target uuid, operation text,
      mail text, name text, subject text, new_role text, active boolean, setup text, note text, cid uuid)
    RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
    DECLARE old_state jsonb; new_state jsonb;
    BEGIN
      IF t::text IS DISTINCT FROM current_setting('app.tenant_id',true) THEN
        RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED';
      END IF;
      PERFORM 1 FROM platform.tenants WHERE id=t FOR UPDATE;
      IF NOT EXISTS (SELECT 1 FROM platform.tenant_memberships
        WHERE tenant_id=t AND user_id=actor AND enabled AND role='tenant_admin') THEN
        RAISE EXCEPTION 'MEMBER_ADMIN_REQUIRED';
      END IF;
      IF actor=target THEN RAISE EXCEPTION 'SELF_CHANGE_FORBIDDEN'; END IF;
      IF operation='create' THEN
        INSERT INTO platform.users(id,email,display_name,auth_subject) VALUES(target,lower(mail),name,subject);
        INSERT INTO platform.tenant_memberships(tenant_id,user_id,role,is_default,setup_hash,setup_until)
          VALUES(t,target,new_role,true,setup,CASE WHEN setup IS NOT NULL THEN now()+interval '24 hours' END);
      ELSE
        SELECT jsonb_build_object('role',m.role,'enabled',m.enabled) INTO old_state
          FROM platform.tenant_memberships m WHERE tenant_id=t AND user_id=target FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_NOT_FOUND'; END IF;
        IF operation='update' THEN
          UPDATE platform.tenant_memberships SET role=new_role, enabled=active,
            setup_hash=CASE WHEN active THEN setup_hash END
            WHERE tenant_id=t AND user_id=target;
        ELSIF operation='reset' AND setup IS NOT NULL AND EXISTS (
          SELECT 1 FROM platform.users WHERE id=target AND NOT starts_with(auth_subject,'oidc:')
        ) THEN
          UPDATE platform.tenant_memberships SET password_hash=NULL, setup_hash=setup,
            setup_until=now()+interval '24 hours', failures=0, locked_until=NULL
            WHERE tenant_id=t AND user_id=target AND enabled;
          IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_NOT_FOUND'; END IF;
        ELSE RAISE EXCEPTION 'MEMBER_NOT_FOUND';
        END IF;
        DELETE FROM platform.sessions WHERE tenant_id=t AND user_id=target;
      END IF;
      SELECT jsonb_build_object('role',m.role,'enabled',m.enabled) INTO new_state
        FROM platform.tenant_memberships m WHERE tenant_id=t AND user_id=target;
      PERFORM audit.append_event(uuidv7(),t,actor,'identity.member.'||operation,'user',target,
        old_state,new_state,note,cid,uuidv7());
    END;
    $$;

    CREATE FUNCTION platform.login_record(t uuid, u uuid)
    RETURNS TABLE(password_hash text, setup_hash text, locked boolean, role text)
    LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
      SELECT m.password_hash, CASE WHEN m.setup_until>clock_timestamp() THEN m.setup_hash END,
        coalesce(m.locked_until>clock_timestamp(),false), m.role
      FROM platform.tenant_memberships m
      WHERE tenant_id=t AND user_id=u AND enabled AND t::text=current_setting('app.tenant_id',true)
      FOR UPDATE;
    $$;

    CREATE FUNCTION platform.finish_login(t uuid, u uuid, method text, session_hash text,
      new_password text, cid uuid)
    RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
    BEGIN
      IF t::text IS DISTINCT FROM current_setting('app.tenant_id',true)
        OR NOT platform.member_enabled(t,u) OR method NOT IN ('password','activate','sso','change') THEN
        RAISE EXCEPTION 'ACTOR_NOT_MEMBER';
      END IF;
      IF session_hash IS NULL THEN
        UPDATE platform.tenant_memberships SET
          locked_until=CASE WHEN failures>=4 THEN now()+interval '15 minutes' END,
          failures=CASE WHEN failures>=4 THEN 0 ELSE failures+1 END
          WHERE tenant_id=t AND user_id=u;
      ELSE
        UPDATE platform.tenant_memberships SET failures=0,locked_until=NULL
          WHERE tenant_id=t AND user_id=u;
        IF new_password IS NOT NULL THEN
          UPDATE platform.tenant_memberships SET password_hash=new_password,setup_hash=NULL,setup_until=NULL
            WHERE tenant_id=t AND user_id=u;
          DELETE FROM platform.sessions WHERE tenant_id=t AND user_id=u;
        END IF;
        DELETE FROM platform.sessions WHERE tenant_id=t AND expires_at<=now();
        INSERT INTO platform.sessions VALUES(session_hash,t,u,now()+interval '1 hour');
      END IF;
      PERFORM audit.append_event(uuidv7(),t,u,CASE WHEN session_hash IS NULL
        THEN 'auth.failed' ELSE 'auth.'||method END,'user',u,NULL,
        jsonb_build_object('method',method),NULL,cid,uuidv7());
    END;
    $$;

    CREATE FUNCTION platform.session_context(h text)
    RETURNS TABLE(subject text,tenant uuid) LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, platform AS $$
      SELECT u.auth_subject,s.tenant_id FROM platform.sessions s JOIN platform.users u ON u.id=s.user_id
      WHERE digest=h AND expires_at>now() AND platform.member_enabled(s.tenant_id,s.user_id);
    $$;

    CREATE FUNCTION platform.activity(t uuid,u uuid,action_name text,entity uuid,cid uuid,h text)
    RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,platform AS $$
    BEGIN
      IF t::text IS DISTINCT FROM current_setting('app.tenant_id',true) OR NOT platform.member_enabled(t,u)
        OR action_name NOT IN ('auth.logout','auth.denied','auth.development','audit.evidence.export',
          'audit.anchor.published','identity.directory.read','access.report','access.audit')
        THEN RAISE EXCEPTION 'ACTOR_NOT_MEMBER'; END IF;
      IF action_name='auth.logout' THEN
        DELETE FROM platform.sessions WHERE tenant_id=t AND user_id=u AND digest=h;
      END IF;
      PERFORM audit.append_event(uuidv7(),t,u,action_name,
        CASE WHEN starts_with(action_name,'audit.') THEN 'audit_checkpoint' ELSE 'user' END,
        entity,NULL,NULL,NULL,cid,uuidv7());
    END;
    $$;

    -- Reject a write that raced with a suspension or role change after HTTP authorization.
    CREATE FUNCTION platform.enforce_actor() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog,platform AS $$
    DECLARE current_role_name text;
    BEGIN
      SELECT role INTO current_role_name FROM platform.tenant_memberships
        WHERE tenant_id=NEW.tenant_id AND user_id=NEW.actor_id AND enabled FOR SHARE;
      IF NOT FOUND OR (starts_with(NEW.action,'finance.journal.') AND current_role_name='auditor')
        OR ((starts_with(NEW.action,'finance.period.') OR starts_with(NEW.action,'identity.')
          OR NEW.action IN ('audit.checkpoint.created','audit.anchor.published')) AND current_role_name<>'tenant_admin')
        OR (NEW.action='audit.evidence.export' AND current_role_name='accountant')
        THEN RAISE EXCEPTION 'ACTOR_NOT_MEMBER'; END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER enforce_actor BEFORE INSERT ON audit.audit_events
      FOR EACH ROW EXECUTE FUNCTION platform.enforce_actor();

    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA platform FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION platform.member_enabled(uuid,uuid),platform.directory(uuid,uuid),
      platform.manage_member(uuid,uuid,uuid,text,text,text,text,text,boolean,text,text,uuid),
      platform.login_record(uuid,uuid),platform.finish_login(uuid,uuid,text,text,text,uuid),
      platform.session_context(text),platform.activity(uuid,uuid,text,uuid,uuid,text) TO erp_app;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    DROP TRIGGER enforce_actor ON audit.audit_events;
    DROP FUNCTION platform.enforce_actor, platform.activity, platform.session_context,
      platform.finish_login, platform.login_record, platform.manage_member, platform.directory;
    DROP FUNCTION platform.member_enabled;
    DROP TABLE platform.sessions;
    ALTER TABLE platform.tenant_memberships DROP COLUMN enabled, DROP COLUMN password_hash,
      DROP COLUMN setup_hash, DROP COLUMN setup_until, DROP COLUMN failures, DROP COLUMN locked_until;
    DROP INDEX platform.users_normalized_email;
  `);
}
