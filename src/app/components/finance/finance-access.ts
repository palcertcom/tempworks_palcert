// UI finding F-5: each finance button follows the check the server makes for
// that action: the role list on the route (backend/src/finance/constants.ts)
// and the action's own permission. An entity permission such as
// employees:update says nothing about finance records.
export const FINANCE_WRITE_ROLES = ['System Admin', 'HR Manager', 'Finance'];
export const FINANCE_STATUS_ROLES = ['System Admin', 'Finance'];

export type FinanceAccess = { create: boolean; update: boolean; remove: boolean; status: boolean };

export function financeAccess(role: string | undefined, can: (module: string, action: string) => boolean): FinanceAccess {
  const write = !!role && FINANCE_WRITE_ROLES.includes(role);
  const status = !!role && FINANCE_STATUS_ROLES.includes(role);
  return {
    create: write && can('finance', 'create'),
    update: write && can('finance', 'update'),
    remove: write && can('finance', 'delete'),
    status: status && can('finance', 'status'),
  };
}
