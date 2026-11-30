-- 0014: sales reports built by the generate_sales_report Workflow (step 13).
--
-- One row per Workflow run (report_id is the run's instance ID), owned by
-- the company, with the user who started it. The steps fill it in as they go
-- (current_step), the summary arrives when it's computed, and the final
-- publish step waits for an admin's approval.
--
-- A new table only, applied to the step-08 branches that steps 08 to 13
-- share (free-plan limits).
CREATE TABLE reports (
  org_id         text        NOT NULL,
  report_id      text        NOT NULL CHECK (report_id ~ '^rep_[a-z0-9]{8,32}$'),
  user_id        text        NOT NULL,
  year           integer     NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  status         text        NOT NULL DEFAULT 'running'
                             CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused')),
  current_step   text        NOT NULL DEFAULT 'starting',
  summary        jsonb,
  approved_by    text,
  refused_reason text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id)
);

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON reports TO stockroom_app;
REVOKE TRUNCATE ON reports FROM stockroom_app, CURRENT_USER;
