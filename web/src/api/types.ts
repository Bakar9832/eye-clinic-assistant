/** Shapes of the clinic API's responses, as the page uses them. */

export interface Clinic {
  name: string;
  timezone: string;
  slotGridMin: number;
  /** The clinic's public numbers: questions, and the emergency line. */
  phone: string;
  emergencyPhone: string;
  doctors: { id: string; displayName: string; skills: string[] }[];
}

export interface Profile {
  email: string;
  fullName: string | null;
  hasDateOfBirth: boolean;
  timezone: string | null;
  profileComplete: boolean;
}

export interface AppointmentType {
  code: string;
  name: string;
  typicalMin: number;
  calendarMin: number;
  isUrgent: boolean;
  prepInstructions: string;
}

export interface Availability {
  type: string;
  day: string;
  timezone: string;
  slots: { start: string; end: string; doctor: { id: string; displayName: string } | null }[];
}

export interface Ticket {
  id: string;
  reference: string;
  status: AppointmentStatus;
  start: string;
  end: string;
  type: { code: string; name: string; typicalMin: number };
  doctor: { displayName: string } | null;
  prepInstructions: string;
}

export type Result =
  | { status: 'NOT_READY' }
  | {
      status: 'READY';
      outcome: string;
      doctorNote: string;
      doctorName: string;
      appointment: { date: string; type: string };
      recordedAt: string;
      edited: boolean;
      editedAt: string | null;
      /** Only for a new prescription: when its glasses were ready to collect. */
      glassesReadyAt: string | null;
    };

/** Shown next to the agent's reply, straight from a tool: never written by the model. */
export type Card =
  | { type: 'doctor_note'; note: string; doctorName: string; recordedAt: string; edited: boolean; editedAt: string | null }
  | { type: 'dob_prompt' }
  | { type: 'ticket'; reference: string; start: string; doctor: string | null; prepInstructions: string }
  | { type: 'booking_offer'; typeCode: string; typeName: string; start: string; doctorId: string | null; doctor: string | null }
  /** Added by the API when a chat stalls: ask the clinic to call back. */
  | { type: 'callback_offer'; loggedIn: boolean }
  /** The free times the agent found, as buttons: a tap books that time (a guest's opens the booking page). */
  | { type: 'slot_choices'; typeCode: string; typeName: string; slots: { start: string; doctorId: string | null; doctor: string | null }[] }
  /** Added by the API when a tool needs a login. */
  | { type: 'login_prompt' }
  // The doctor's care plan. Saved chats keep it as plan: null, and the page links to Results.
  | { type: 'care_plan'; plan: PatientCarePlan | null };

export interface ChatReply {
  conversationId: string;
  reply: string;
  cards: Card[];
}

/** See api/src/appointments/status.ts for the allowed moves. */
export type AppointmentStatus = 'BOOKED' | 'CONFIRMED' | 'CHECKED_IN' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';

/** Still to come, and the patient may still move or cancel it. */
export const isChangeable = (status: AppointmentStatus) => status === 'BOOKED' || status === 'CONFIRMED';

/** A care plan as the patient reads it (api/src/care-plans/care-plan-view.ts). */
export interface PatientCarePlan {
  clinic: { name: string; phone: string; emergencyPhone: string };
  visit: { date: string; type: string };
  doctorName: string;
  version: number;
  sentAt: string;
  /** Corrected after it was first sent. */
  edited: boolean;
  items: { position: number; name: string; directions: string }[];
}

export type MyCarePlan = { status: 'NONE' } | { status: 'READY'; plan: PatientCarePlan };
