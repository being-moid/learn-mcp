-- 0007: least-privilege roles and row-level security.
--
-- Until now the Worker connected as the branch's owner, which can do
-- anything, and kept companies apart only with `org_id = $1` in its SQL. One
-- forgotten filter would show one company another's orders. From here:
--
--   * The Worker connects as stockroom_app, which can read and write business
--     rows but can't change the schema, delete, truncate or skip RLS.
--   * The outbox relay connects as stockroom_projector, which can only write
--     the read models.
--   * Postgres itself filters every business table to the company set for
--     the current transaction (app.tenant_id), so a missing filter in our SQL
--     finds nothing extra.
--
-- The roles are created here without a password (NOLOGIN). db/connect-hyperdrive.ts
-- gives them one and creates the Hyperdrive configs, so no password is ever in
-- a file. They're created with SQL rather than Neon's console because console
-- roles join neon_superuser and inherit its rights.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_projector') THEN
    CREATE ROLE stockroom_projector NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

-- Nothing by default: each right below is granted on purpose.
REVOKE ALL ON SCHEMA public, staging FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public, staging FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO stockroom_app, stockroom_projector;

-- The connector: business rows, no DELETE (no tool deletes yet) and no
-- TRUNCATE. The identity sequences are needed to insert orders.
GRANT SELECT, INSERT, UPDATE ON categories, products, customers, orders, order_items TO stockroom_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO stockroom_app;
-- database_status reads which migrations ran.
GRANT SELECT ON schema_migrations TO stockroom_app;
-- compare_designs reads the original spreadsheet. It's the sample data the
-- companies were seeded from, not any company's rows, so it has no org_id.
GRANT USAGE ON SCHEMA staging TO stockroom_app;
GRANT SELECT ON staging.flat_sales TO stockroom_app;

-- The projector: the read models and the inbox that makes each event apply once.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  user_readmodel, tenant_readmodel, tenant_admin_readmodel, organization_readmodel,
  member_readmodel, invitation_readmodel, org_role_readmodel,
  org_role_permission_readmodel, org_member_role_readmodel
  TO stockroom_projector;
GRANT SELECT, INSERT ON outbox_inbox TO stockroom_projector;

-- Row-level security doesn't apply to TRUNCATE, so neither role may run it.
-- (The owner keeps the right to grant it back; doing so is a schema change.)
REVOKE TRUNCATE ON categories, products, customers, orders, order_items FROM stockroom_app, CURRENT_USER;

-- Every business table: ENABLE turns policies on, and FORCE applies them to
-- the table's owner as well. On Neon the owner (neondb_owner) also has
-- BYPASSRLS, which no policy can override, so the owner still sees every row:
-- it's for migrations and our own scripts, and the Worker never connects as
-- it. The two login roles above have no BYPASSRLS. One policy per table, for
-- every role:
--   USING      which rows a statement may see, update or delete;
--   WITH CHECK which rows it may write.
-- current_setting('app.tenant_id', true) is NULL when no company is set, and
-- NULL matches nothing, so a statement with no company sees no rows and can
-- write none: it fails closed.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['categories', 'products', 'customers', 'orders', 'order_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      t);
  END LOOP;
END
$$;
