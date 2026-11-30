-- 0013: bulk order imports (step 12).
--
-- imports: one row per bulk_import_orders call, with its progress.
-- import_rows: one row per CSV row once processed (done or failed, and why).
-- The key (org_id, import_id, row_number) is what makes the queue consumer
-- idempotent: a message delivered twice finds its rows already there and
-- creates no second order.
--
-- New tables only, applied to the step-08 branches that steps 08 to 12
-- share (free-plan limits); earlier steps never read them.
CREATE TABLE imports (
  org_id         text        NOT NULL,
  import_id      text        NOT NULL CHECK (import_id ~ '^imp_[a-z0-9]{8,32}$'),
  user_id        text        NOT NULL,
  -- queued -> running -> done; or refused when the user lost the right to import mid-way.
  status         text        NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'refused')),
  total_rows     integer     NOT NULL CHECK (total_rows BETWEEN 1 AND 1000),
  refused_reason text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE import_rows (
  org_id       text    NOT NULL,
  import_id    text    NOT NULL,
  row_number   integer NOT NULL CHECK (row_number > 0),
  status       text    NOT NULL CHECK (status IN ('done', 'failed')),
  order_number text,
  error        text CHECK (length(error) <= 300),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id) ON DELETE CASCADE
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['imports', 'import_rows'] LOOP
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

GRANT SELECT, INSERT, UPDATE ON imports, import_rows TO stockroom_app;
REVOKE TRUNCATE ON imports, import_rows FROM stockroom_app, CURRENT_USER;
