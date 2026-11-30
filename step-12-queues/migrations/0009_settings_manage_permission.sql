-- Step 07: changing a company's settings (update_company_settings) needs
-- "settings:manage". Roles that can manage roles (the built-in Owner and
-- Admin) get it; new companies get it from DEFAULT_ROLES. Members can read
-- the settings but not change them.
-- (A fresh step 07 database has no roles yet; this is for a copied one.)
INSERT OR IGNORE INTO "org_role_permission" ("roleId", "permission")
SELECT "roleId", 'settings:manage' FROM "org_role_permission" WHERE "permission" = 'roles:manage';
