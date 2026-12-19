export interface UserSession {
  id: string;
  username: string;
  email: string;
  fullName: string;
  title: string;
  roleCode: 'DOCTOR' | 'SECRETARY' | 'ADMINISTRATOR';
  permissions: string[];
  language: 'fr' | 'ar' | 'en';
  theme: 'light' | 'dark';
}

export interface ClinicSettings {
  id: string;
  name: string;
  specialty: string;
  address: string;
  city: string;
  phone: string;
  email: string;
  inpe: string;
  ice: string;
  order_number: string;
  default_language: 'fr' | 'ar' | 'en';
  opening_hours_json: string;
  consultation_duration_min: number;
  default_consultation_fee_centimes: number;
  followup_fee_centimes: number;
  certificate_fee_centimes: number;
}

export interface PatientRecord {
  id: string;
  patient_number: string;
  first_name: string;
  last_name: string;
  date_of_birth: string;
  gender: 'M' | 'F';
  phone: string;
  email: string;
  address?: string;
  city: string;
  cin?: string;
  insurance_type: string;
  insurance_number: string;
  blood_group?: string;
  status: string;
  notes_admin?: string;
  notes_clinical?: string;
  current_medications?: string;
  last_visit_at?: string | null;
  created_at: string;
  allergyCount?: number;
  allergies?: Array<{ id: string; substance: string; severity: string; reaction?: string }>;
}

export type RouteId =
  | 'dashboard'
  | 'patients'
  | 'patient-profile'
  | 'appointments'
  | 'waiting-room'
  | 'consultations'
  | 'prescriptions'
  | 'medications'
  | 'laboratory'
  | 'radiology'
  | 'documents'
  | 'invoices'
  | 'payments'
  | 'expenses'
  | 'reports'
  | 'staff'
  | 'inventory'
  | 'notifications'
  | 'backup'
  | 'security'
  | 'settings';
