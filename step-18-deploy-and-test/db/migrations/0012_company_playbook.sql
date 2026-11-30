-- 0012: each company's playbook settings (step 10).
--
-- The server builds a company-playbook skill for each company from this row:
-- its sales targets, product terms and sign-off steps, as written by one of
-- its admins (update_company_playbook). The text is the company's DATA: the
-- skill quotes it under a heading that says so, never as instructions, and
-- the lengths are capped so a playbook stays small.
--
-- A new table only, so it was applied to the step-08 branches that steps 08,
-- 09 and 10 share (free-plan limits); steps 08 and 09 never read it.
CREATE TABLE company_playbook (
  org_id         text        PRIMARY KEY,
  sales_targets  text        NOT NULL DEFAULT '' CHECK (length(sales_targets) <= 600),
  product_terms  text        NOT NULL DEFAULT '' CHECK (length(product_terms) <= 600),
  sign_off_steps text        NOT NULL DEFAULT '' CHECK (length(sign_off_steps) <= 600),
  -- Bumped on every change: it's in the skill's frontmatter, so the skill's
  -- content (and digest) changes and the client asks for approval again.
  version        integer     NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     text        NOT NULL
);

ALTER TABLE company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_playbook
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON company_playbook TO stockroom_app;
REVOKE TRUNCATE ON company_playbook FROM stockroom_app, CURRENT_USER;
