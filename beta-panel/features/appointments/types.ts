export type AppointmentItem = {
  appointment_id: string;
  patient_first_name: string;
  patient_last_name: string;
  service_name: string;
  status: string;
  scheduled_start_at_utc: string;
  scheduled_end_at_utc: string;
  has_operational_notes?: boolean;
  course_session?: {number:string;session:number;total:number};
};

export type CalendarItem = AppointmentItem & {
  patient_profile_id: string;
  service_id: string;
  booking_channel: string;
  capacity_pool: string;
  resource_names: string[];
  aggregate_version: number;
  /** Optional enriched projections when available from ops APIs. */
  display_identifier?: string | null;
  display_phone?: string | null;
  patient_phone_masked?: string | null;
  national_id_masked?: string | null;
  insurance_label?: string | null;
  practitioner_name?: string | null;
  practitioner_names?: string[] | null;
  financial_status_code?: string | null;
  finance_draft_eligible?: boolean;
  financial_status_label?: string | null;
  outstanding_irr?: number | null;
  payment_method?: string | null;
  payment_method_label?: string | null;
  finance_review_required?: boolean;
  finance_review_reason?: string | null;
  pending_refund_irr?: number | null;
  created_at_utc?: string | null;
  online_reviewed?: boolean;
};

export type CalendarAggregates = {
  total: number;
  by_status: Record<string, number>;
  by_day: Array<{ date: string; count: number }>;
  period: "day" | "week" | "month" | "custom" | string;
  cancelled_count?: number;
  completed_count?: number;
  no_show_count?: number;
};

export type CalendarResponse = {
  items: CalendarItem[];
  truncated: boolean;
  limit: number;
  aggregates?: CalendarAggregates;
};

export type AppointmentDetails = CalendarItem & {
  created_at_utc: string;
  updated_at_utc: string;
  allocations: Array<{
    resource_id: string;
    resource_name: string;
    resource_type: string;
    allocation_status: string;
  }>;
  service_requirements?: Array<{
    requirement_group: string;
    required_resource_type: string;
    specific_resource_id: string | null;
    quantity_required: number;
  }>;
  missing_required_resources?: Array<{
    requirement_group: string;
    required_resource_type: string;
    quantity_required: number;
  }>;
  can_cancel: boolean;
  can_reschedule: boolean;
  can_complete: boolean;
  can_mark_no_show: boolean;
  can_correct_to_confirmed?: boolean;
  can_correct_outcome?: boolean;
  can_view_clinical_encounter?: boolean;
};

export type ManagementResponse = {
  items: CalendarItem[];
  total: number;
  limit: number;
  offset: number;
  truncated: boolean;
};

export type UpcomingResponse = { items: CalendarItem[]; limit: number };

export type SortKey = "time" | "patient" | "service";

export type WorkspaceMode = "list" | "day" | "week" | "month";

export const CALENDAR_STATUSES = [
  "CONFIRMED",
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW",
  "PENDING_PAYMENT_HOLD",
  "EXPIRED_HOLD",
] as const;

export const CALENDAR_LIMIT = 500;

export const LIST_PAGE_SIZES = [25, 50, 100] as const;
