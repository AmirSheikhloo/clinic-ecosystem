export type PeriodSummary = {
  total: number;
  by_status: Record<string, number>;
  unique_patients?: number;
  upcoming_count?: number;
  needs_status_count?: number;
  cancelled_count?: number;
  online_bookings_today?: number;
  online_unreviewed_count?: number;
};

/** Enriched dashboard/day row fields (optional when data/permission present). */
export type DayEnrichment = {
  has_operational_notes?: boolean;
  course_session?: {number:string;session:number;total:number};
  national_id_masked?: string | null;
  display_identifier?: string | null;
  display_phone?: string | null;
  patient_phone_masked?: string | null;
  insurance_label?: string | null;
  practitioner_name?: string | null;
  practitioner_names?: string[] | null;
  financial_status_code?: string | null;
  finance_draft_eligible?: boolean;
  financial_status_label?: string | null;
  outstanding_irr?: number | null;
  payment_method_label?: string | null;
  finance_review_required?: boolean;
  finance_review_reason?: string | null;
  pending_refund_irr?: number | null;
  booking_channel?: string | null;
  created_at_utc?: string | null;
  online_reviewed?: boolean;
};

export type FinanceSummary = {
  posted_invoices: number;
  draft_invoices: number;
  receipt_count: number;
  receipt_total_irr: number;
  refund_count: number;
  refund_total_irr: number;
  net_collected_irr: number;
  outstanding_irr?: string;
  aged_30_irr?: string;
  department_scoped?: boolean;
};

export type OwnSchedule = {
  assigned: boolean;
  can_view_full_profile?: boolean;
  items: {
    id: string;
    scheduled_start_at_utc: string;
    status: string;
    service_name: string;
    patient_name: string | null;
    patient_id: string | null;
    can_view_details: boolean;
    can_view_history: boolean;
  }[];
};

export type Summary = {
  new_patients?: number | null;
  departments?: {id:string;department_name:string;is_active:boolean;scheduled:number;scheduled_open:number;completed:number;cancelled:number;not_performed:number}[] | null;
  appointments: PeriodSummary | null;
  tomorrow_appointments?: PeriodSummary | null;
  future_waitlist?: { open_count: number } | null;
  finance?: FinanceSummary | null;
  patients_active: number | null;
  staff_active: number | null;
  services_active: number | null;
  resources_active: number | null;
};

export const UPCOMING_LIMIT = 12;
export const DAY_PAGE_SIZES = [5, 10, 15, 20, 40, 50] as const;
export const DAY_PAGE_DEFAULT: (typeof DAY_PAGE_SIZES)[number] = 10;

export type MetricAccent = "today" | "upcoming" | "needs" | "cancelled" | "online";

export type MetricCardDef = {
  key: string;
  label: string;
  value: number | null | undefined;
  href: string;
  icon: import("@/components/ui/icon-paths").IconName;
  testId: string;
  hint?: string;
  accent?: MetricAccent;
  /** When false, card is display-only (Today's Appointments). */
  interactive?: boolean;
  /** Red review badge count (online unreviewed). */
  badge?: number;
  filterKey?: string;
};
