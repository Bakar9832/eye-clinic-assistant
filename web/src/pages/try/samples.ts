// What /try plays with. All made up, and never fetched or sent anywhere.
import { DateTime } from 'luxon';
import type { PatientCarePlan } from '../../api/types';
import type { Catalogue, PlanLine } from '../../admin/CarePlanForm';
import { SAMPLE_PLAN, SAMPLE_ZONE } from '../front/samples';

/** The clinic's real list and quick starts (api/prisma/care-items.ts, api/src/care-plans/quick-starts.ts). A test compares them. */
export const TRY_CATALOGUE: Catalogue = {
  items: [
    { code: 'LUBRICATING_DROPS_PF', name: 'Lubricating eye drops, preservative-free', kind: 'DROPS', active: true, defaultDirections: '1 drop in each eye up to 4 times a day. Use a new single-dose vial each time.' },
    { code: 'LUBRICATING_GEL_NIGHT', name: 'Lubricating eye gel, for night-time', kind: 'DROPS', active: true, defaultDirections: 'A small amount inside the lower lid of each eye at bedtime. Your vision may blur for a few minutes.' },
    { code: 'REWETTING_DROPS_CL', name: 'Rewetting drops for contact lens wearers', kind: 'DROPS', active: true, defaultDirections: '1 drop in each eye when your lenses feel dry. They can be used with your lenses in.' },
    { code: 'EYELID_WIPES', name: 'Eyelid cleansing wipes', kind: 'LID_CARE', active: true, defaultDirections: 'Gently wipe along the closed lids and lash line, morning and evening. Use a fresh wipe for each eye.' },
    { code: 'EYELID_FOAM', name: 'Eyelid cleansing foam', kind: 'LID_CARE', active: true, defaultDirections: 'Massage onto the closed lids with clean fingertips for 30 seconds, then rinse with water. Once a day.' },
    { code: 'WARM_COMPRESS_MASK', name: 'Warm compress eye mask', kind: 'COMPRESS', active: true, defaultDirections: 'Warm it as the pack says and rest it on closed eyes for 10 minutes, twice a day. Check it is not too hot first.' },
    { code: 'MULTIPURPOSE_SOLUTION', name: 'Multipurpose contact lens solution', kind: 'LENS_CARE', active: true, defaultDirections: 'Rub and rinse each lens after taking it out, then store it in fresh solution overnight. Never use tap water.' },
    { code: 'LENS_CASE', name: 'Contact lens case', kind: 'LENS_CARE', active: true, defaultDirections: 'Empty it, rinse with fresh solution and leave it to air-dry face down every day. Replace it every month.' },
  ],
  quickStarts: [
    { key: 'DRY_EYE', name: 'Dry eye care', itemCodes: ['LUBRICATING_DROPS_PF', 'LUBRICATING_GEL_NIGHT', 'WARM_COMPRESS_MASK', 'EYELID_WIPES'] },
    { key: 'NEW_CONTACT_LENSES', name: 'New contact lenses', itemCodes: ['MULTIPURPOSE_SOLUTION', 'LENS_CASE', 'REWETTING_DROPS_CL'] },
  ],
};

export const TRY_PATIENT = { name: 'Amina Yousaf', dateOfBirth: '1988-03-14', dateOfBirthText: '14 March 1988' };
export const TRY_VISIT = { type: 'Routine eye test', doctor: 'Dr Ayesha', reference: 'EC-7K3QFM' };

/** The visit is "today at 10:30" at the clinic, whenever the page is opened. */
export const visitToday = () => DateTime.now().setZone(SAMPLE_ZONE).set({ hour: 10, minute: 30, second: 0, millisecond: 0 });

/** The patient's view of these lines, as the API would build it. */
export function tryPlan(lines: PlanLine[], visit: DateTime): PatientCarePlan {
  return {
    ...SAMPLE_PLAN,
    visit: { date: visit.toUTC().toISO()!, type: TRY_VISIT.type },
    doctorName: TRY_VISIT.doctor,
    sentAt: visit.plus({ minutes: 30 }).toUTC().toISO()!,
    items: lines.map((l, i) => ({ position: i + 1, name: l.name, directions: l.directions })),
  };
}
