// The clinic's own non-prescription items a doctor can put in a care plan. Generic names
// only, never brands. The directions are only a starting point: the doctor checks and
// changes them for each patient. The web's /try page shows the same list (a test compares).

export const CARE_ITEMS = [
  {
    code: 'LUBRICATING_DROPS_PF',
    name: 'Lubricating eye drops, preservative-free',
    kind: 'DROPS',
    defaultDirections: '1 drop in each eye up to 4 times a day. Use a new single-dose vial each time.',
  },
  {
    code: 'LUBRICATING_GEL_NIGHT',
    name: 'Lubricating eye gel, for night-time',
    kind: 'DROPS',
    defaultDirections: 'A small amount inside the lower lid of each eye at bedtime. Your vision may blur for a few minutes.',
  },
  {
    code: 'REWETTING_DROPS_CL',
    name: 'Rewetting drops for contact lens wearers',
    kind: 'DROPS',
    defaultDirections: '1 drop in each eye when your lenses feel dry. They can be used with your lenses in.',
  },
  {
    code: 'EYELID_WIPES',
    name: 'Eyelid cleansing wipes',
    kind: 'LID_CARE',
    defaultDirections: 'Gently wipe along the closed lids and lash line, morning and evening. Use a fresh wipe for each eye.',
  },
  {
    code: 'EYELID_FOAM',
    name: 'Eyelid cleansing foam',
    kind: 'LID_CARE',
    defaultDirections: 'Massage onto the closed lids with clean fingertips for 30 seconds, then rinse with water. Once a day.',
  },
  {
    code: 'WARM_COMPRESS_MASK',
    name: 'Warm compress eye mask',
    kind: 'COMPRESS',
    defaultDirections: 'Warm it as the pack says and rest it on closed eyes for 10 minutes, twice a day. Check it is not too hot first.',
  },
  {
    code: 'MULTIPURPOSE_SOLUTION',
    name: 'Multipurpose contact lens solution',
    kind: 'LENS_CARE',
    defaultDirections: 'Rub and rinse each lens after taking it out, then store it in fresh solution overnight. Never use tap water.',
  },
  {
    code: 'LENS_CASE',
    name: 'Contact lens case',
    kind: 'LENS_CARE',
    defaultDirections: 'Empty it, rinse with fresh solution and leave it to air-dry face down every day. Replace it every month.',
  },
] as const;
