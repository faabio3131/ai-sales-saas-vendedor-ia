/** Shared UI/server policy. Only server-authenticated membership grants access. */
export const CRM_ADMIN_ROLES = ['OWNER','ADMIN'] as const;
export const CRM_CUSTOMER_READ_ROLES = ['OWNER','ADMIN','MANAGER','ATTENDANT','OPERATOR','STAFF','CASHIER'] as const;
export const CRM_FOOD_CONTACT_ROLES = ['OWNER','ADMIN','MANAGER','ATTENDANT','OPERATOR','STAFF'] as const;
export function canAdministerCrm(role:unknown):boolean {
  return typeof role==='string' && CRM_ADMIN_ROLES.some(r=>r===role);
}
export function canReadOperationalCustomers(role:unknown):boolean {
  return typeof role==='string' && CRM_CUSTOMER_READ_ROLES.some(r=>r===role);
}
export function canReadFoodContacts(role:unknown):boolean {
  return typeof role==='string' && CRM_FOOD_CONTACT_ROLES.some(r=>r===role);
}
