-- Step 08: adding or replacing a policy document (add_policy_document) needs
-- "policies:manage". Roles that can change company settings (the built-in
-- Owner and Admin) get it; new companies get it from DEFAULT_ROLES.
-- (A fresh step 08 database has no roles yet; this is for a copied one.)
INSERT OR IGNORE INTO "org_role_permission" ("roleId", "permission")
SELECT "roleId", 'policies:manage' FROM "org_role_permission" WHERE "permission" = 'settings:manage';
