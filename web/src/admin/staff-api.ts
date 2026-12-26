import type { AppointmentStatus } from '../api/types';
import { useQuery } from '@tanstack/react-query';
import { DateTime } from 'luxon';
import { api, ApiError } from '../api/client';

export type StaffRole = 'DOCTOR' | 'STAFF' | 'ADMIN' | 'ENGINEER';

export interface StaffMe {
  id: string;
  email: string;
  displayName: string;
  role: StaffRole;
  /** From the server's one permission map (api/src/auth/permissions.ts). The app only hides with it. */
  permissions: string[];
}

/** May this staff member do it? For hiding buttons and sections only: the API checks again. */
export function allowed(staff: StaffMe | null | undefined, ...anyOf: string[]): boolean {
  return !!staff && anyOf.some((p) => staff.permissions.includes(p));
}

export interface ScheduleItem {
  id: string;
  reference: string;
  start: string;
  end: string;
  status: AppointmentStatus;
  type: { code: string; name: string };
  patient: { id: string; fullName: string | null };
  doctor: string | null;
  doctorId: string | null;
  /** With an exam, the doctor's outcome completes it; without one, the desk checks it out. */
  hasExam: boolean;
  mergedIntoId: string | null;
  examinedByMe: boolean;
  hasOutcome: boolean;
  /** The care plan's status word only; its items come from the doctor's own route. */
  carePlan: CarePlanWord;
  /** Booked in a chat that mentioned urgent symptoms. */
  attentionReason?: string | null;
}

export interface OutcomeView {
  code: OutcomeCode;
  patientNote: string;
  recordedAt: string;
  correctedAt: string | null;
  editableUntil?: string;
  editable?: boolean;
}

export const OUTCOME_CODES = ['NO_CHANGE', 'NEW_PRESCRIPTION', 'FOLLOW_UP_6_MONTHS', 'REFERRAL_TO_SPECIALIST'] as const;
export type OutcomeCode = (typeof OUTCOME_CODES)[number];

export const OUTCOME_LABELS: Record<OutcomeCode, string> = {
  NO_CHANGE: 'No change',
  NEW_PRESCRIPTION: 'New prescription',
  FOLLOW_UP_6_MONTHS: 'Follow-up in 6 months',
  REFERRAL_TO_SPECIALIST: 'Referral to specialist',
};

/** The logged-in staff member: null when nobody is, undefined while loading. */
export function useStaffMe() {
  const query = useQuery({
    queryKey: ['staff-me'],
    queryFn: async () => {
      try {
        return await api<StaffMe>('/staff/me');
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
  });
  return query.isPending ? undefined : (query.data ?? null);
}

/** Staff work at the clinic, so they see clinic time only. */
export function clinicTime(iso: string, zone: string, format = 'h:mm a') {
  return DateTime.fromISO(iso, { zone }).toFormat(format);
}

/** Still to come and changeable (mirrors CHANGEABLE in api/src/appointments/status.ts). */
export const isOpen = (status: AppointmentStatus) => status === 'BOOKED' || status === 'CONFIRMED';

/** Same rule as the API: a reason of at least 3 characters for cancel, move, doctor change and merge. */
export const MIN_REASON = 3;

/** A care plan's status for staff lists: OPENED once the patient has read any version. */
export type CarePlanWord = 'NONE' | 'DRAFT' | 'SENT' | 'OPENED';

export const CARE_PLAN_LABELS: Record<CarePlanWord, string> = { NONE: 'No care plan', DRAFT: 'Draft', SENT: 'Care plan sent', OPENED: 'Care plan opened' };
