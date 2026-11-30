-- 0011: HNSW indexes for the vector searches (step 08).
--
-- Without an index, a search compares the question with every passage of
-- the company (a sequential scan): exact, and at a few dozen passages per
-- company it's the fastest plan anyway, so Postgres will keep choosing it
-- (db/queries/explain-search.sql shows the plan). An HNSW index finds near
-- neighbours by walking a graph instead, which starts to pay off at roughly
-- tens of thousands of rows, at the cost of exactness (it can miss a true
-- nearest neighbour) and of slower writes and more storage.
--
-- vector_cosine_ops matches the <=> (cosine distance) the queries order by;
-- an index built for another distance would never be used.
CREATE INDEX policy_passages_embedding_hnsw ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding_hnsw ON products USING hnsw (description_embedding vector_cosine_ops);
