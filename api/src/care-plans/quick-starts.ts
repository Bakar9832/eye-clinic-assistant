/**
 * Quick starts: common plans as a starting point. Picking one only fills in items the
 * doctor then checks, changes or removes before saving; nothing is chosen for them.
 * Codes refer to the clinic's care items (prisma/clinic-data.ts); a test checks each exists.
 */
export const QUICK_STARTS = [
  {
    key: 'DRY_EYE',
    name: 'Dry eye care',
    itemCodes: ['LUBRICATING_DROPS_PF', 'LUBRICATING_GEL_NIGHT', 'WARM_COMPRESS_MASK', 'EYELID_WIPES'],
  },
  {
    key: 'NEW_CONTACT_LENSES',
    name: 'New contact lenses',
    itemCodes: ['MULTIPURPOSE_SOLUTION', 'LENS_CASE', 'REWETTING_DROPS_CL'],
  },
] as const;
