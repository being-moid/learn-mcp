-- Step 06: recording orders (create_order) needs "sales:write". Every role
-- that can read sales gets it: the built-in Owner, Admin and Member roles
-- (new companies get it from DEFAULT_ROLES), and any custom role made from
-- them. A company that wants a read-only role can take it away again.
-- (A fresh step 06 database has no roles yet; this is for a copied one.)
INSERT OR IGNORE INTO "org_role_permission" ("roleId", "permission")
SELECT "roleId", 'sales:write' FROM "org_role_permission" WHERE "permission" = 'sales:read';
