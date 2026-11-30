// What Stockroom Inventory can do, as a fixed list. Companies name their own
// roles, but a role can only be made of these permissions: a company can't
// invent a new one. Every tool declares which permission it needs, checked
// against the caller's role as it is now on every call.

export const PERMISSIONS = [
  // Reading products, stock levels, suppliers and purchase orders.
  "inventory:read",
  // Recording stock movements: receipts, sales, adjustments, count corrections.
  "inventory:write",
  // Adding and changing products and suppliers.
  "products:manage",
  // Drafting and submitting purchase orders.
  "purchasing:create",
  // Approving, rejecting and cancelling purchase orders.
  "purchasing:approve",
  "members:read",
  "members:invite",
  "members:remove",
  "roles:manage",
  // Changing the company's settings (currency, low-stock alert threshold).
  "settings:manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

export type BuiltinRole = "owner" | "admin" | "member";

/**
 * The roles every new company starts with. The brief's two roles are
 * Manager (the built-in admin) and Staff (the built-in member); the Owner is
 * whoever created the company. Companies can rename them and add their own.
 */
export const DEFAULT_ROLES: ReadonlyArray<{ builtin: BuiltinRole; name: string; permissions: readonly Permission[] }> = [
  { builtin: "owner", name: "Owner", permissions: PERMISSIONS },
  { builtin: "admin", name: "Manager", permissions: PERMISSIONS },
  // Staff run the stockroom: they see everything, record movements and
  // draft orders, but a manager approves what's bought.
  { builtin: "member", name: "Staff", permissions: ["inventory:read", "inventory:write", "purchasing:create"] },
];
