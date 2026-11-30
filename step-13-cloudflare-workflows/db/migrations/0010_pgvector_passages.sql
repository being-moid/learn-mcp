-- 0010: search by meaning with pgvector (step 08).
--
-- A policy document (discounts, returns, credit terms) is split into one
-- passage per numbered rule. Each passage is stored with its document and
-- line, so every answer can cite exactly where it came from, and with its
-- embedding: the 1,024 numbers bge-m3 (Workers AI) makes from its text.
-- Texts with similar meaning get embeddings that point the same way, so the
-- passages nearest a question's embedding (smallest cosine distance, <=>)
-- are the ones about the same thing, whatever words they use.
--
-- Same rules as every business table: the company is in every key, and
-- row-level security is forced, so a search only ever sees the signed-in
-- company's passages. vector(1024) must match the model: an embedding of any
-- other length is refused by Postgres.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE policy_documents (
  org_id      text        NOT NULL,
  -- A short name, e.g. "discounts": also how a citation names the document.
  document_id text        NOT NULL CHECK (document_id ~ '^[a-z0-9-]{1,40}$'),
  title       text        NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 100),
  -- Bumped each time the document is replaced, so a citation can say which version.
  version     integer     NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text        NOT NULL,
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE policy_passages (
  org_id      text         NOT NULL,
  document_id text         NOT NULL,
  -- The rule's number in the document: the line a citation points to.
  line        integer      NOT NULL CHECK (line > 0),
  content     text         NOT NULL CHECK (length(trim(content)) BETWEEN 1 AND 1000),
  embedding   vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  -- Replacing or deleting a document takes its passages with it.
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- Products by meaning: a short description, and its embedding (NULL until
-- `npm run embed` has made one; such products are skipped by find_products).
ALTER TABLE products
  ADD COLUMN description text CHECK (length(description) <= 500),
  ADD COLUMN description_embedding vector(1024);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['policy_documents', 'policy_passages'] LOOP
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

-- The connector replaces a document (delete its passages, write the new
-- ones) in one transaction, so it may DELETE here, unlike the sales tables.
GRANT SELECT, INSERT, UPDATE, DELETE ON policy_documents, policy_passages TO stockroom_app;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM stockroom_app, CURRENT_USER;
