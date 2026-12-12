import type { IconName } from "@/components/ui/icon-paths";

/** Permission codes mirror src/clinic_ecosystem/domain/access/permissions.py. */

export const P = {
  catalogServicesRead: "CATALOG_SERVICES_READ",
  allowManualOverbooking: "ALLOW_MANUAL_OVERBOOKING",
  patientsRegister: "BETA01B_PATIENTS_REGISTER",
  patientsSearch: "BETA01B_PATIENTS_SEARCH",
  resourcesRead: "BETA01B_CATALOG_RESOURCES_READ",
  appointmentsSchedule: "BETA01B_APPOINTMENTS_SCHEDULE_MANUAL",
  appointmentsList: "BETA01B_APPOINTMENTS_LIST",
  patientsViewProfile: "BETA02_PATIENTS_VIEW_PROFILE",
  patientsUpdate: "BETA02_PATIENTS_UPDATE",
  patientsSetActive: "BETA02_PATIENTS_SET_ACTIVE",
  patientsViewHistory: "BETA02_PATIENTS_VIEW_HISTORY",
  staffView: "BETA02_STAFF_VIEW",
  staffManage: "BETA02_STAFF_MANAGE",
  staffProvisionLogin: "BETA02_STAFF_PROVISION_LOGIN",
  accountsView: "BETA02_ACCOUNTS_VIEW",
  accountsSetActive: "BETA02_ACCOUNTS_SET_ACTIVE",
  rolesView: "BETA02_ROLES_VIEW",
  rolesManage: "BETA02_ROLES_MANAGE",
  userRolesAssign: "BETA02_USER_ROLES_ASSIGN",
  governanceView: "BETA02_GOVERNANCE_VIEW",
  governanceManage: "BETA02_GOVERNANCE_MANAGE",
  servicesManage: "BETA02_CATALOG_SERVICES_MANAGE",
  resourcesManage: "BETA02_CATALOG_RESOURCES_MANAGE",
  appointmentsDetails: "BETA02_APPOINTMENTS_VIEW_DETAILS",
  appointmentsCancel: "BETA02_APPOINTMENTS_CANCEL",
  appointmentsReschedule: "BETA02_APPOINTMENTS_RESCHEDULE",
  appointmentsCheckIn: "BETA02_APPOINTMENTS_CHECK_IN",
  appointmentsComplete: "BETA02_APPOINTMENTS_COMPLETE",
  appointmentsMarkNoShow: "BETA02_APPOINTMENTS_MARK_NO_SHOW",
  appointmentsCorrectStatus: "BETA02_APPOINTMENTS_CORRECT_STATUS",
  auditView: "BETA02_AUDIT_VIEW",
  financeInvoiceView: "BETA02_FINANCE_INVOICE_VIEW",
  financeInvoiceDraft: "BETA02_FINANCE_INVOICE_DRAFT",
  financeInvoicePost: "BETA02_FINANCE_INVOICE_POST",
  financeReceiptRecord: "BETA02_FINANCE_RECEIPT_RECORD",
  financeRefund: "BETA02_FINANCE_REFUND",
  financeDiscount: "BETA02_FINANCE_DISCOUNT",
  financeSummary: "BETA02_FINANCE_SUMMARY",
  practitionerShareConfigure: "BETA02_PRACTITIONER_SHARE_CONFIGURE",
  practitionerShareReport: "BETA02_PRACTITIONER_SHARE_REPORT",
  practitionerShareViewOwn: "BETA02_PRACTITIONER_SHARE_VIEW_OWN",
  waitlistView: "BETA02_WAITLIST_VIEW",
  waitlistConvert: "BETA02_WAITLIST_CONVERT",
  waitlistManage: "BETA02_WAITLIST_MANAGE",
  inventoryView: "BETA02_INVENTORY_VIEW",
  inventoryAdjust: "BETA02_INVENTORY_ADJUST",
  departmentsView: "BETA02_DEPARTMENTS_VIEW",
  departmentsManage: "BETA02_DEPARTMENTS_MANAGE",
  workingHoursManage: "BETA02_WORKING_HOURS_MANAGE",
  practitionerClinicalWrite: "BETA02_PRACTITIONER_CLINICAL_WRITE",
  practitionerClinicalView: "BETA02_PRACTITIONER_CLINICAL_VIEW",
  eligibilityManage: "BETA02_ELIGIBILITY_MANAGE",
  onlineClosureManage: "BETA02_ONLINE_CLOSURE_MANAGE",
  cashierShiftManage: "BETA02_CASHIER_SHIFT_MANAGE",
  financeAdjustment: "BETA02_FINANCE_ADJUSTMENT",
  headReceptionist: "BETA02_HEAD_RECEPTIONIST",
  coursesView: "BETA02_COURSES_VIEW",
  coursesManage: "BETA02_COURSES_MANAGE",
} as const;

export type NavGroupId = "work" | "clinic" | "admin" | "personal";

export type NavItem = {
  href: string;
  label: string;
  icon: IconName;
  group: NavGroupId;
  /** Visible when the user holds at least one of these; empty means always visible. */
  anyOf: readonly string[];
};

export const NAV_GROUPS: readonly { id: NavGroupId; label: string }[] = [
  { id: "work", label: "کار روزانه" },
  { id: "clinic", label: "کلینیک" },
  { id: "admin", label: "مدیریت" },
  { id: "personal", label: "شخصی" },
];

/** UI visibility only; the server remains the sole authority for every action. */
export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/dashboard", label: "داشبورد", icon: "dashboard", group: "work", anyOf: [] },
  { href: "/desk", label: "میز پذیرش", icon: "desk", group: "work", anyOf: [P.appointmentsSchedule, P.patientsSearch] },
  { href: "/appointments", label: "مدیریت نوبت‌ها", icon: "calendar", group: "work", anyOf: [P.appointmentsList] },
  { href: "/waitlist", label: "لیست انتظار", icon: "list", group: "work", anyOf: [P.waitlistView, P.waitlistManage] },
  { href: "/finance", label: "امور مالی", icon: "wallet", group: "work", anyOf: [P.financeInvoiceView, P.financeSummary, P.cashierShiftManage] },
  { href: "/finance/shares", label: "سهم درمانگران", icon: "wallet", group: "work", anyOf: [P.practitionerShareReport, P.practitionerShareViewOwn] },
  { href: "/patients", label: "بیماران", icon: "patients", group: "clinic", anyOf: [P.patientsSearch, P.patientsRegister] },
  { href: "/catalog", label: "خدمات و منابع", icon: "catalog", group: "clinic", anyOf: [P.catalogServicesRead, P.resourcesRead, P.servicesManage, P.resourcesManage] },
  { href: "/ops", label: "پیکربندی عملیات", icon: "catalog", group: "clinic", anyOf: [P.departmentsView, P.departmentsManage, P.workingHoursManage, P.eligibilityManage, P.inventoryView, P.inventoryAdjust, P.coursesView, P.coursesManage, P.onlineClosureManage] },
  { href: "/staff", label: "کارکنان", icon: "staff", group: "admin", anyOf: [P.staffView] },
  { href: "/access", label: "کاربران و دسترسی", icon: "access", group: "admin", anyOf: [P.accountsView, P.rolesView, P.governanceView] },
  { href: "/audit", label: "حسابرسی", icon: "list", group: "admin", anyOf: [P.auditView] },
  { href: "/preferences", label: "ظاهر و ترجیحات", icon: "palette", group: "personal", anyOf: [] },
];

export function hasAny(granted: ReadonlySet<string>, codes: readonly string[]): boolean {
  return codes.length === 0 || codes.some((code) => granted.has(code));
}

export function visibleNav(granted: ReadonlySet<string>): NavItem[] {
  return NAV_ITEMS.filter((item) => hasAny(granted, item.anyOf));
}

/** Longest-prefix match so /catalog/manage does not shadow /catalog. */
export function activeNav(pathname: string, items: readonly NavItem[] = NAV_ITEMS): NavItem | undefined {
  return items
    .filter((item) => pathname === item.href || pathname.startsWith(`${item.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
}
