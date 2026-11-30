-- Step 10: editing the company playbook (update_company_playbook) needs
-- "playbook:manage". Roles that can change company settings (the built-in
-- Owner and Admin) get it; new companies get it from DEFAULT_ROLES.
-- (A fresh step 10 database has no roles yet; this is for a copied one.)
INSERT OR IGNORE INTO "org_role_permission" ("roleId", "permission")
SELECT "roleId", 'playbook:manage' FROM "org_role_permission" WHERE "permission" = 'settings:manage';
