-- Does a policy search use the vector index? Run with
--   npm run db:sql -- --branch step-08 db/queries/explain-search.sql
-- Predict first: at a few dozen passages per company, which plan wins?
SELECT set_config('app.tenant_id', '4l5Ny6qXxAd9Kvhnyf4CJAOvfTAyCyIG', false);

-- Rows per company
SELECT org_id, count(*) AS passages FROM policy_passages GROUP BY org_id;

-- The search's plan, with a stored passage's embedding as the question
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF)
SELECT document_id, line FROM policy_passages
WHERE org_id = current_setting('app.tenant_id')
ORDER BY embedding <=> (SELECT embedding FROM policy_passages WHERE org_id = current_setting('app.tenant_id') LIMIT 1)
LIMIT 3;

-- The same with sequential scans discouraged, to see the index plan
SET enable_seqscan = off;
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF)
SELECT document_id, line FROM policy_passages
ORDER BY embedding <=> (SELECT embedding FROM policy_passages LIMIT 1)
LIMIT 3;
RESET enable_seqscan;

-- Storage: table and index sizes
SELECT pg_size_pretty(pg_total_relation_size('policy_passages')) AS passages_total,
       pg_size_pretty(pg_relation_size('policy_passages_embedding_hnsw')) AS hnsw_index;
