-- 0015: events (step 15).
--
-- company_events: every event that happened in a company, in order. It's
-- the durable log behind events/poll (the cursor is a position in it),
-- behind list_recent_events, and behind webhook delivery, so a client that
-- falls behind can catch up. event_id is unique, so recording an event
-- twice (the queue delivers at least once) keeps one row.
--
-- event_subscribers: which users in a company hold a webhook subscription
-- to which event, so the queue consumer knows whose UserState object to
-- hand an event to. The subscription itself (callback URL, signing secret,
-- arguments) lives only in that user's Durable Object.
--
-- New tables only, applied to the step-08 branches that steps 08 to 15
-- share (free-plan limits).
CREATE TABLE company_events (
  org_id      text        NOT NULL,
  seq         bigint      GENERATED ALWAYS AS IDENTITY,
  event_id    text        NOT NULL,
  name        text        NOT NULL CHECK (name IN ('order.created')),
  data        jsonb       NOT NULL,
  occurred_at timestamptz NOT NULL,
  PRIMARY KEY (org_id, seq),
  UNIQUE (org_id, event_id)
);

CREATE TABLE event_subscribers (
  org_id          text        NOT NULL,
  user_id         text        NOT NULL,
  subscription_id text        NOT NULL,
  name            text        NOT NULL,
  expires_at      timestamptz,
  PRIMARY KEY (org_id, user_id, subscription_id)
);
CREATE INDEX event_subscribers_by_event ON event_subscribers (org_id, name);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['company_events', 'event_subscribers'] LOOP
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

GRANT SELECT, INSERT ON company_events TO stockroom_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON event_subscribers TO stockroom_app;
REVOKE TRUNCATE ON company_events, event_subscribers FROM stockroom_app, CURRENT_USER;
