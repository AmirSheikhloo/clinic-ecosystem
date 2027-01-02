import type { ReceptionStockPlan } from "@/lib/booking";
import type { Requirement } from "@/lib/resources";

export type Patient = {
  is_active?: boolean;
  patient_profile_id: string;
  person_id: string | null;
  first_name: string;
  last_name: string;
  birth_date: string | null;
  gender?: string | null;
  display_identifier?: string | null;
  display_phone?: string | null;
  masked_phone?: string | null;
  masked_identifier?: string | null;
  dossier_number?: string | null;
};

export type Service = {
  id: string;
  service_name: string;
  default_duration_minutes: number;
  default_price_irr: number;
  is_active: boolean;
};

/** One draft service row on the reception desk (independent appointment identity on submit). */
export type DraftServiceLine = VisitExtras & {
  discountIrr?: number;
  product?: SaleProduct;
  quantity?: number;
  key: string;
  serviceId: string;
  serviceName: string;
  departmentId?: string;
  resourceIds: string[];
  resourceNames: string[];
  localStart: string;
  durationMinutes: number;
  priceIrr: number;
  stockPlan?: ReceptionStockPlan;
  /** Set when the line was queued from a successful booking — survives form invalidation. */
  appointmentId?: string | null;
};

export type RequirementsState =
  | { status: "idle" }
  | { status: "loading"; serviceId: string }
  | { status: "ready"; serviceId: string; items: Requirement[] }
  | { status: "error"; serviceId: string; message: string };

export type SaleProduct = {
  id: string;
  item_name: string;
  unit_code: string;
  default_price_irr: number;
  tracked?:boolean;
  available: string;
};
export type Terms = {
  sessions: number | null;
  allow_custom: boolean;
  allow_count: boolean;
  same_provider: boolean;
  validity_days: number | null;
  interval_kind: "FIXED_DAYS" | "JALALI_CALENDAR_MONTH";
  interval_value: number;
  scheduling_mode: "ROLLING" | "FIXED";
  lead: number;
  reminders: boolean;
  appointment_reminder: boolean;
  appointment_lead: number;
  absence_followup: boolean;
  absence_spacing: number;
  absence_attempts: number;
  recurring_followup: boolean;
  send_minute: number;
  deduct_cancel: boolean;
  deduct_absence: boolean;
  advance_some: boolean;
  advance_all: boolean;
};
export type Policy = {
  mode: "FREE" | "SHARED" | "SEPARATE";
  capacity: number;
  online_capacity: number;
  first_minute: number;
  last_minute: number;
  version: number;
  course_defaults: Terms;
};
export type Availability = Policy & { slots: { time: string; available: number }[]; warning: boolean };
export type DeskCourse = {
  next_slot?:number|null;
  id: string;
  service_id: string;
  number: string;
  planned_sessions: number;
  completed_session_count: number;
  booked: number;
  deducted: number;
  status: string;
  created_at_utc: string;
  valid_through: string | null;
  next_suggested_date_tehran: string | null;
  can_manage: boolean;
  terms: Partial<Terms>;
};
export type VisitExtras = {
  companions?: DraftServiceLine[];
  stockCatalog?:import("./ConsumableEditor").StockCatalog;
  interval?: { kind: Terms["interval_kind"]; value: number };
  providers?: {id:string; name:string}[];
  sameProvider?:boolean;
  billAhead?:number;
  upcoming?: { appointmentId?:string; localStart: string; key: string; resourceIds?:string[] }[];
  course?: import("@/lib/booking").CourseChoice;
  courseLabel?: string;
  warning?: boolean;
  confirmVisit?: boolean;
  note?: string;
  advance?: { some: boolean; all: boolean; remaining: number };
};
