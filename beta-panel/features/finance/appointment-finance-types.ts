export type AppointmentInvoiceRow = {
  id: string;
  invoice_number: string | null;
  status: string;
  patient_id: string;
  financial_status: string;
  patient_payable_total: number;
  allocated_total: number;
  outstanding: number;
};

export type AppointmentInvoiceDetail = {
  id: string;
  invoice_number: string | null;
  status: string;
  aggregate_version?: number;
  patient_id: string;
  financial_status: string;
  patient_payable_total: number;
  allocated_total: number;
  outstanding: number;
  appointment_actions?: {
    quick_receipt: boolean;
    manual_card_receipt: boolean;
    refund_line_ids: string[];
    shift_closed: boolean;
  };
  lines: Array<{
    line_status: string;
    id: string;
    description: string;
    patient_payable_amount: number;
    adjustment_delta_irr?: number;
    discount_amount: number;
    gross_service_amount?: number;
    appointment_id: string | null;
    service_id: string | null;
    line_kind?: string;
  }>;
  allocations: Array<{
    id: string;
    receipt_id: string;
    is_patient_credit?: boolean;
    invoice_line_id: string;
    allocation_kind: string;
    refundable_irr: number;
    reversed_irr?: number;
    refunded_irr?: number;
    amount_irr: number;
    payment_method: string;
    original_payment_method?: string;
    method_revision?: number;
    method_correction_enabled?: boolean;
    receipt_number?: string;
    occurred_at_utc?: string;
  }>;
  adjustments?: Array<{ id: string; invoice_line_id: string; adjustment_kind: string; patient_delta_irr: number; reason_code: string; occurred_at_utc: string }>;
  refunds?: Array<{ id: string; invoice_line_id: string; refund_number: string; amount_irr: number; refund_method: string; reason_code: string; occurred_at_utc: string }>;
};
