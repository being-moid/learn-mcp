-- 0009: each company's own settings (step 07).
--
-- One row per company, created on first change; until then the defaults in
-- code apply. It's business data like the sales, so it lives in the company's
-- own database (shared or dedicated) under the same row-level security, and
-- the Worker caches it in Workers KV under org:<orgId>:settings.
CREATE TABLE company_settings (
  org_id            text          PRIMARY KEY,
  -- ISO 4217 code: amounts are shown in this currency (no conversion).
  currency          char(3)       NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  -- The month the company's financial year starts (1 = January).
  fiscal_year_start smallint      NOT NULL DEFAULT 1 CHECK (fiscal_year_start BETWEEN 1 AND 12),
  -- Orders at or above this total count as large for this company.
  sales_threshold   numeric(12,2) NOT NULL DEFAULT 1000 CHECK (sales_threshold >= 0),
  updated_at        timestamptz   NOT NULL DEFAULT now(),
  updated_by        text          NOT NULL
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_app;
REVOKE TRUNCATE ON company_settings FROM stockroom_app, CURRENT_USER;
