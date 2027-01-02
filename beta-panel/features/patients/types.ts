export type PatientRow = {
  gender?: string | null;
  patient_profile_id: string;
  person_id: string;
  first_name: string;
  last_name: string;
  birth_date: string | null;
  dossier_number: string | null;
  is_active: boolean;
  aggregate_version: number;
  created_at_utc: string;
  masked_identifier?: string | null;
  identifier_type?: string | null;
  display_identifier?: string | null;
  display_phone?: string | null;
  masked_phone?: string | null;
};

export type PatientHistoryItem = {
  appointment_id: string;
  status: string;
  booking_channel: string;
  scheduled_start_at_utc: string;
  scheduled_end_at_utc: string;
  service_id: string;
  service_name: string;
  course_session?: {number:string;session:number;total:number};
};

export type PatientStatusFilter = "active" | "inactive" | "all";

export const PATIENT_PAGE_SIZE = 20;
