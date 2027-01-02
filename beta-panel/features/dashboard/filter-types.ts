export type DashboardAdvFilters = {
  patientName: string;
  nationalId: string;
  phone: string;
  gender: string;
  insurance: string;
  timeFrom: string;
  timeTo: string;
  serviceId: string;
  financialStatus: string;
  opsStatus: string;
  channel: string;
};

export const EMPTY_ADV_FILTERS: DashboardAdvFilters = {
  patientName: "",
  nationalId: "",
  phone: "",
  gender: "",
  insurance: "",
  timeFrom: "",
  timeTo: "",
  serviceId: "",
  financialStatus: "",
  opsStatus: "",
  channel: "",
};

export function countAdvFilters(adv: DashboardAdvFilters): number {
  return Object.values(adv).filter((v) => Boolean(v && String(v).trim())).length;
}
