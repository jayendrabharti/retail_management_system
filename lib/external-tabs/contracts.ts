export const externalTabRoles = ["BUSINESS_OWNER", "MANAGER", "EMPLOYEE", "ACCOUNTANT", "SUPER_ADMIN"] as const;

export const externalTabRoleLabels = {
  BUSINESS_OWNER: "Business owner",
  MANAGER: "Manager",
  EMPLOYEE: "Employee",
  ACCOUNTANT: "Accountant",
  SUPER_ADMIN: "Platform administrator",
};

export const externalTabCapabilities = ["VIEW", "RECEIVE", "PACK", "TRANSFER"] as const;
export const externalTabCapabilityLabels = {
  VIEW: "View inventory",
  RECEIVE: "Receive stock",
  PACK: "Pack orders",
  TRANSFER: "Transfer stock",
};

export const externalTabsChanged = "seed:external-tabs-changed";
