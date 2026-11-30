-- Stockroom Inventory (step 21): products, stock movements, suppliers and
-- purchase orders, normalized to 3NF, for many companies in shared tables.
--
--   suppliers              one row per supplier of a company
--   products               one row per product (SKU unique per company); its
--                          preferred supplier is a reference, not a copy
--   stock_movements        every change to stock; the quantity on hand is
--                          their sum, never stored twice (stock_levels view)
--   purchase_orders        one row per order: supplier, status, who and when
--   purchase_order_lines   the order's products, with the unit cost at order
--                          time (a fact of the order, not of the product)
--   po_activity            the order's history (submitted, reminded, approved,
--                          sent, received...), for the PO card's timeline
--
-- Every table carries org_id and is under FORCED row-level security on
-- app.tenant_id, which the Worker sets per transaction (forTenant). The
-- Worker logs in as stockroom_app: no BYPASSRLS, no DDL, no DELETE on
-- business history.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

CREATE TABLE suppliers (
  org_id         text        NOT NULL,
  supplier_id    bigint      GENERATED ALWAYS AS IDENTITY,
  name           text        NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  email          text        CHECK (email IS NULL OR email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  lead_time_days integer     NOT NULL DEFAULT 7 CHECK (lead_time_days BETWEEN 0 AND 120),
  terms_note     text        CHECK (length(terms_note) <= 500),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, supplier_id),
  UNIQUE (org_id, name)
);

CREATE TABLE products (
  org_id                text          NOT NULL,
  product_id            bigint        GENERATED ALWAYS AS IDENTITY,
  sku                   text          NOT NULL CHECK (sku ~ '^[A-Za-z0-9._-]{1,40}$'),
  name                  text          NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  unit                  text          NOT NULL DEFAULT 'each' CHECK (length(unit) BETWEEN 1 AND 20),
  unit_cost             numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  reorder_point         integer       NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  reorder_quantity      integer       NOT NULL DEFAULT 1 CHECK (reorder_quantity > 0),
  preferred_supplier_id bigint,
  active                boolean       NOT NULL DEFAULT true,
  created_at            timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, preferred_supplier_id) REFERENCES suppliers (org_id, supplier_id)
);

CREATE TABLE stock_movements (
  org_id      text        NOT NULL,
  movement_id bigint      GENERATED ALWAYS AS IDENTITY,
  product_id  bigint      NOT NULL,
  kind        text        NOT NULL CHECK (kind IN ('receipt', 'sale', 'adjustment', 'count')),
  quantity    integer     NOT NULL CHECK (quantity <> 0 AND quantity BETWEEN -100000 AND 100000),
  -- What it relates to, e.g. a purchase order number or "weekly count".
  reference   text        CHECK (length(reference) <= 60),
  note        text        CHECK (length(note) <= 300),
  created_by  text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);
CREATE INDEX stock_movements_product ON stock_movements (org_id, product_id, created_at DESC);

CREATE TABLE purchase_orders (
  org_id        text        NOT NULL,
  po_id         bigint      GENERATED ALWAYS AS IDENTITY,
  po_number     text        NOT NULL CHECK (po_number ~ '^PO-[0-9]{4,}$'),
  supplier_id   bigint      NOT NULL,
  status        text        NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'sent', 'received', 'cancelled', 'rejected')),
  created_by    text        NOT NULL,
  approved_by   text,
  expected_date date,
  note          text        CHECK (length(note) <= 500),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, po_id),
  UNIQUE (org_id, po_number),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id)
);
CREATE INDEX purchase_orders_status ON purchase_orders (org_id, status, created_at DESC);

CREATE TABLE purchase_order_lines (
  org_id     text          NOT NULL,
  po_id      bigint        NOT NULL,
  line_no    integer       NOT NULL CHECK (line_no BETWEEN 1 AND 50),
  product_id bigint        NOT NULL,
  quantity   integer       NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  unit_cost  numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id, po_id, line_no),
  UNIQUE (org_id, po_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES purchase_orders (org_id, po_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

CREATE TABLE po_activity (
  org_id text        NOT NULL,
  po_id  bigint      NOT NULL,
  at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  event  text        NOT NULL CHECK (event IN ('submitted', 'reminder', 'approved', 'rejected', 'sent', 'overdue', 'received', 'cancelled')),
  actor  text        NOT NULL,
  detail text        CHECK (length(detail) <= 300),
  PRIMARY KEY (org_id, po_id, at, event),
  FOREIGN KEY (org_id, po_id) REFERENCES purchase_orders (org_id, po_id) ON DELETE CASCADE
);

-- On hand, value and low-stock flag per product, from the movements. A view
-- runs with the caller's rights (security_invoker), so row-level security
-- applies through it.
CREATE VIEW stock_levels WITH (security_invoker = true) AS
SELECT p.org_id, p.product_id, p.sku, p.name, p.unit, p.unit_cost, p.reorder_point, p.reorder_quantity,
       p.preferred_supplier_id, p.active,
       COALESCE(SUM(m.quantity), 0)::integer AS on_hand,
       (COALESCE(SUM(m.quantity), 0) * p.unit_cost)::numeric(14,2) AS stock_value,
       COALESCE(SUM(m.quantity), 0) <= p.reorder_point AS low
  FROM products p
  LEFT JOIN stock_movements m ON m.org_id = p.org_id AND m.product_id = p.product_id
 GROUP BY p.org_id, p.product_id;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['suppliers', 'products', 'stock_movements', 'purchase_orders', 'purchase_order_lines', 'po_activity'] LOOP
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

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO stockroom_app;
-- History is append-only for the Worker: movements and activity can be added,
-- never changed or deleted. Orders and products change status or settings.
GRANT SELECT, INSERT, UPDATE ON suppliers, products, purchase_orders TO stockroom_app;
GRANT SELECT, INSERT ON stock_movements, purchase_order_lines, po_activity TO stockroom_app;
GRANT SELECT ON stock_levels TO stockroom_app;
REVOKE TRUNCATE ON suppliers, products, stock_movements, purchase_orders, purchase_order_lines, po_activity FROM stockroom_app;

-- The owner may switch to the role for a transaction (SET LOCAL ROLE), so the
-- database tests run exactly as the Worker does.
GRANT stockroom_app TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
