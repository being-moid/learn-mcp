-- Step 20: plans, each company's plan, Checkout sessions and Stripe events.
--
-- Billing is Stockroom's own record of its customers, so it lives in the
-- shared database for every company, enterprise tier included (the server
-- reads it through HYPERDRIVE whatever the company's tier).
--
-- Who may do what:
--   stockroom_app        (the tools, as the signed-in company)
--                        reads plans; reads its own company_plans row; records
--                        its own Checkout sessions. It can never change a plan.
--   stockroom_projector  (the Stripe webhook: no person behind it, step 07's
--                        service identity) may only EXECUTE the two functions
--                        below. They find the company from the Checkout session
--                        or subscription the server stored, never from anything
--                        in the event's metadata; process each event once
--                        (stripe_events); and ignore an event older than the
--                        change already applied (last_event_created).

-- The three plans: reference data, not a company's, so no row-level security.
CREATE TABLE plans (
  plan_id               text    PRIMARY KEY CHECK (plan_id IN ('free', 'pro', 'team')),
  name                  text    NOT NULL,
  price_usd_cents       integer NOT NULL CHECK (price_usd_cents >= 0),
  tool_calls_per_month  integer NOT NULL CHECK (tool_calls_per_month > 0),
  reports_per_month     integer NOT NULL CHECK (reports_per_month >= 0),
  import_rows_per_month integer NOT NULL CHECK (import_rows_per_month >= 0),
  -- Set by db/stripe-setup.ts once the Stripe prices exist (test mode).
  stripe_price_id       text    UNIQUE,
  sort                  integer NOT NULL
);

INSERT INTO plans (plan_id, name, price_usd_cents, tool_calls_per_month, reports_per_month, import_rows_per_month, sort) VALUES
  ('free', 'Free',    0,   1000,   3,   1000, 1),
  ('pro',  'Pro',  2900,  10000,  20,  20000, 2),
  ('team', 'Team', 9900,  50000, 100, 100000, 3);

GRANT SELECT ON plans TO stockroom_app, stockroom_projector;

-- A company's plan. No row means Free.
CREATE TABLE company_plans (
  org_id                 text        PRIMARY KEY,
  plan_id                text        NOT NULL REFERENCES plans,
  status                 text        NOT NULL CHECK (status IN ('active', 'past_due', 'canceled')),
  stripe_customer_id     text,
  stripe_subscription_id text        UNIQUE,
  current_period_end     timestamptz,
  -- Stripe's event.created (Unix seconds) of the change applied last: an
  -- older event arriving later (Stripe doesn't promise order) is ignored.
  last_event_created     bigint      NOT NULL DEFAULT 0,
  updated_at             timestamptz NOT NULL DEFAULT now()
);

-- Every Checkout session the server created, for the company that asked.
CREATE TABLE checkout_sessions (
  session_id   text        PRIMARY KEY CHECK (session_id ~ '^cs_[A-Za-z0-9_]{6,200}$'),
  org_id       text        NOT NULL,
  user_id      text        NOT NULL,
  plan_id      text        NOT NULL REFERENCES plans CHECK (plan_id <> 'free'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX checkout_sessions_org ON checkout_sessions (org_id, created_at DESC);

-- Every Stripe event processed, once.
CREATE TABLE stripe_events (
  event_id    text        PRIMARY KEY CHECK (event_id ~ '^evt_[A-Za-z0-9_]{6,200}$'),
  type        text        NOT NULL,
  org_id      text,
  outcome     text        NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['company_plans', 'checkout_sessions'] LOOP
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
-- stripe_events: row-level security on and no policy, so no role but the
-- functions' owner can read or write it.
ALTER TABLE stripe_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_events FORCE ROW LEVEL SECURITY;

GRANT SELECT ON company_plans TO stockroom_app;
GRANT SELECT, INSERT ON checkout_sessions TO stockroom_app;
REVOKE TRUNCATE ON company_plans, checkout_sessions, stripe_events FROM stockroom_app, CURRENT_USER;

-- checkout.session.completed: the company is the one the session was created for.
CREATE FUNCTION billing_apply_checkout(p_event_id text, p_created bigint, p_session_id text, p_customer text, p_subscription text, p_period_end timestamptz)
RETURNS TABLE (out_outcome text, out_org_id text, out_plan_id text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org  text;
  v_plan text;
  v_last bigint;
BEGIN
  INSERT INTO stripe_events (event_id, type, outcome) VALUES (p_event_id, 'checkout.session.completed', 'processing') ON CONFLICT (event_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'duplicate'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  SELECT s.org_id, s.plan_id INTO v_org, v_plan FROM checkout_sessions s WHERE s.session_id = p_session_id FOR UPDATE;
  IF v_org IS NULL THEN
    UPDATE stripe_events SET outcome = 'unknown_session' WHERE event_id = p_event_id;
    RETURN QUERY SELECT 'unknown_session'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  UPDATE checkout_sessions SET completed_at = now() WHERE session_id = p_session_id;

  INSERT INTO company_plans (org_id, plan_id, status) VALUES (v_org, 'free', 'active') ON CONFLICT (org_id) DO NOTHING;
  SELECT c.last_event_created INTO v_last FROM company_plans c WHERE c.org_id = v_org FOR UPDATE;
  IF p_created < v_last THEN
    UPDATE stripe_events SET outcome = 'stale', org_id = v_org WHERE event_id = p_event_id;
    RETURN QUERY SELECT 'stale'::text, v_org, NULL::text;
    RETURN;
  END IF;

  UPDATE company_plans
     SET plan_id = v_plan, status = 'active', stripe_customer_id = p_customer, stripe_subscription_id = p_subscription,
         current_period_end = p_period_end, last_event_created = p_created, updated_at = now()
   WHERE org_id = v_org;
  UPDATE stripe_events SET outcome = 'applied', org_id = v_org WHERE event_id = p_event_id;
  RETURN QUERY SELECT 'applied'::text, v_org, v_plan;
END
$$;

-- customer.subscription.updated / .deleted: the company is the one holding that subscription.
CREATE FUNCTION billing_apply_subscription(p_event_id text, p_created bigint, p_type text, p_subscription text, p_status text, p_price text, p_period_end timestamptz)
RETURNS TABLE (out_outcome text, out_org_id text, out_plan_id text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org     text;
  v_current text;
  v_last    bigint;
  v_plan    text;
  v_status  text;
BEGIN
  INSERT INTO stripe_events (event_id, type, outcome) VALUES (p_event_id, p_type, 'processing') ON CONFLICT (event_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'duplicate'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  SELECT c.org_id, c.plan_id, c.last_event_created INTO v_org, v_current, v_last
    FROM company_plans c WHERE c.stripe_subscription_id = p_subscription FOR UPDATE;
  IF v_org IS NULL THEN
    UPDATE stripe_events SET outcome = 'unknown_subscription' WHERE event_id = p_event_id;
    RETURN QUERY SELECT 'unknown_subscription'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF p_created < v_last THEN
    UPDATE stripe_events SET outcome = 'stale', org_id = v_org WHERE event_id = p_event_id;
    RETURN QUERY SELECT 'stale'::text, v_org, NULL::text;
    RETURN;
  END IF;

  IF p_type = 'customer.subscription.deleted' OR p_status IN ('canceled', 'unpaid', 'incomplete_expired') THEN
    v_plan := 'free';
    v_status := 'canceled';
  ELSE
    SELECT p.plan_id INTO v_plan FROM plans p WHERE p.stripe_price_id = p_price;
    v_plan := COALESCE(v_plan, v_current);
    v_status := CASE WHEN p_status = 'past_due' THEN 'past_due' ELSE 'active' END;
  END IF;

  UPDATE company_plans
     SET plan_id = v_plan, status = v_status, current_period_end = p_period_end, last_event_created = p_created, updated_at = now()
   WHERE org_id = v_org;
  UPDATE stripe_events SET outcome = 'applied', org_id = v_org WHERE event_id = p_event_id;
  RETURN QUERY SELECT 'applied'::text, v_org, v_plan;
END
$$;

REVOKE EXECUTE ON FUNCTION billing_apply_checkout(text, bigint, text, text, text, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION billing_apply_subscription(text, bigint, text, text, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_apply_checkout(text, bigint, text, text, text, timestamptz) TO stockroom_projector;
GRANT EXECUTE ON FUNCTION billing_apply_subscription(text, bigint, text, text, text, text, timestamptz) TO stockroom_projector;
