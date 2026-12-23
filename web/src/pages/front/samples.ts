// What the front page shows. All made up, and never fetched: the page must draw at
// once, even while the free-tier API is still waking up.
import { DateTime } from 'luxon';
import type { PatientCarePlan } from '../../api/types';

/** The clinic's zone for the samples, so times read the same for every visitor. */
export const SAMPLE_ZONE = 'Asia/Karachi';

/** The sample visit: Tuesday of last week at 10:30, so it is always recent and never in the future. */
export const sampleVisit = (now: DateTime = DateTime.now()) => now.setZone(SAMPLE_ZONE).startOf('week').minus({ days: 6 }).set({ hour: 10, minute: 30 });
export const SAMPLE_VISIT = sampleVisit();
const minutesLater = (minutes: number) => SAMPLE_VISIT.plus({ minutes }).toUTC().toISO()!;

/** From the repo, not invented: the number of eval case files (a test keeps them equal). */
export const EVAL_CASES = 74;

export const LINKS = {
  github: 'https://github.com/Bakar9832/eye-clinic-assistant',
  video: 'https://youtu.be/KtpIvGZpo5M',
  linkedin: 'https://www.linkedin.com/in/muhammad-abubakar98',
};

const CLINIC = { name: 'Eye Clinic', phone: '+92 51 0000 100', emergencyPhone: '+92 51 0000 199' };

/** The seeded clinic's own items and default directions (api/prisma/clinic-data.ts). */
export const SAMPLE_PLAN: PatientCarePlan = {
  clinic: CLINIC,
  visit: { date: minutesLater(0), type: 'Routine eye test' },
  doctorName: 'Dr Ayesha',
  version: 1,
  sentAt: minutesLater(45),
  edited: false,
  items: [
    { position: 1, name: 'Lubricating eye drops, preservative-free', directions: '1 drop in each eye up to 4 times a day. Use a new single-dose vial each time.' },
    { position: 2, name: 'Warm compress eye mask', directions: 'Warm it as the pack says and rest it on closed eyes for 10 minutes, twice a day. Check it is not too hot first.' },
  ],
};

export const SAMPLE_TICKET = {
  type: 'ticket' as const,
  reference: 'EC-7K3QFM',
  start: minutesLater(0),
  doctor: 'Dr Ayesha',
  prepInstructions: 'Bring your current glasses. If your pupils are dilated, please do not drive yourself home.',
};

export const SAMPLE_NOTE = {
  type: 'doctor_note' as const,
  note: 'Your eyes are healthy. They are a little dry from screen work, so I have sent you a short care plan. See you in a year.',
  doctorName: 'Dr Ayesha',
  recordedAt: minutesLater(35),
  edited: false,
  editedAt: null,
};
