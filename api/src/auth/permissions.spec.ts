/// <reference types="vite/client" />
import { GUARDS_METADATA, METHOD_METADATA } from '@nestjs/common/constants.js';
import { RESOLVER_TYPE_METADATA } from '@nestjs/graphql/dist/graphql.constants.js';
import { SessionGuard } from './session.guard.js';
import { StaffGuard } from '../staff/staff.guard.js';
import { can, declaredAccess, permissionsOf, type Permission, type Role } from './permissions.js';

/**
 * The role table from the feature brief, written out by hand. If someone edits the map in
 * permissions.ts, this test says exactly which role gained or lost which action.
 */
const EXPECTED: Record<Role, Permission[]> = {
  PATIENT: [
    'account.self',
    'appointment.view_own',
    'appointment.book_own',
    'appointment.change_own',
    'results.view_own',
    'careplan.view_own',
    'callback.request_own',
    'voice.transcribe',
  ],
  STAFF: [
    'account.self',
    'patient.search',
    'patient.create',
    'appointment.book_for_patient',
    'appointment.change_any',
    'appointment.assign_doctor',
    'appointment.merge',
    'appointment.confirm',
    'appointment.checkin',
    'appointment.checkout',
    'appointment.no_show',
    'task.manage',
    'guardrails.view',
    'glasses.manage',
    'patient.view_profile',
    'schedule.view_all',
    'careplan.view_status',
    'careplan.share_link',
  ],
  DOCTOR: [
    'account.self',
    'patient.view_profile',
    'schedule.view_own',
    'outcome.record',
    'careplan.write',
    'careplan.view_status',
    'careplan.share_link',
  ],
  // ADMIN: all of STAFF's, plus the clinic's administration. Not the doctor's clinical
  // work (outcomes), not a patient's own actions (those come from a patient session),
  // and not a care plan's link: an admin sees only whether a plan was sent and opened.
  ADMIN: [] as Permission[],
  // How well the assistant works, and nothing about the clinic or its patients.
  ENGINEER: ['account.self', 'evaluation.view', 'evaluation.manage', 'evaluation.review'],
};
EXPECTED.ADMIN = [
  ...EXPECTED.STAFF.filter((p) => p !== 'careplan.share_link'),
  'staff.manage',
  'schedule.manage',
  'settings.manage',
  'auditlog.view',
  'careitem.manage',
];

const ROLES = Object.keys(EXPECTED) as Role[];

describe('permission map (one place for who may do what)', () => {
  it.each(Object.keys(EXPECTED) as Role[])('%s has exactly its permissions', (role) => {
    expect(permissionsOf(role).sort()).toEqual([...EXPECTED[role]].sort());
  });

  it('a DOCTOR cannot book, move or cancel', () => {
    for (const p of ['appointment.book_for_patient', 'appointment.change_any', 'appointment.assign_doctor', 'appointment.merge'] as const) {
      expect(can('DOCTOR', p)).toBe(false);
    }
  });

  it('a PATIENT has no staff permission at all', () => {
    for (const p of permissionsOf('PATIENT')) expect(['account.self', ...EXPECTED.PATIENT]).toContain(p);
    expect(can('PATIENT', 'patient.search')).toBe(false);
    expect(can('PATIENT', 'auditlog.view')).toBe(false);
  });

  it('only ADMIN manages staff, schedules and settings, and reads the audit log', () => {
    for (const p of ['staff.manage', 'schedule.manage', 'settings.manage', 'auditlog.view'] as const) {
      expect(ROLES.filter((r) => can(r, p))).toEqual(['ADMIN']);
    }
  });

  it('only an ENGINEER sees the evaluations, not even an ADMIN', () => {
    for (const p of ['evaluation.view', 'evaluation.manage', 'evaluation.review'] as const) expect(ROLES.filter((r) => can(r, p))).toEqual(['ENGINEER']);
  });

  // The doctor records outcomes; the admin's "everything" is clinic administration,
  // not clinical work. "_own" actions are a patient's (identity from the session).
  it('ADMIN has every permission except clinical and patient-own ones', () => {
    expect(can('ADMIN', 'outcome.record')).toBe(false);
    expect(can('ADMIN', 'careplan.write')).toBe(false);
    expect(can('ADMIN', 'appointment.view_own')).toBe(false);
  });

  it('only a DOCTOR writes care plans; the front desk and admins see only their status', () => {
    expect(ROLES.filter((r) => can(r, 'careplan.write'))).toEqual(['DOCTOR']);
    expect(ROLES.filter((r) => can(r, 'careplan.view_own'))).toEqual(['PATIENT']);
    expect(ROLES.filter((r) => can(r, 'careitem.manage'))).toEqual(['ADMIN']);
    expect(ROLES.filter((r) => can(r, 'careplan.share_link'))).toEqual(['STAFF', 'DOCTOR']);
  });
});

// ---------------------------------------------------------------------------------------
// Every route and every GraphQL query/mutation must say who may use it. A route that says
// nothing is refused by the guards (fail closed), and this test catches it before a deploy.

type Cls = { name: string; prototype: Record<string, unknown> };

const modules = import.meta.glob<Record<string, unknown>>(['../**/*.controller.ts', '../graphql/resolvers.ts'], { eager: true });
const classes = Object.values(modules)
  .flatMap((m) => Object.values(m))
  // Classes only (an exported arrow function has no prototype).
  .filter((v): v is Cls => typeof v === 'function' && v.prototype !== undefined) as Cls[];

function handlersOf(cls: Cls) {
  return Object.getOwnPropertyNames(cls.prototype)
    .filter((name) => name !== 'constructor')
    .filter((name) => {
      const fn = cls.prototype[name] as object;
      if (typeof fn !== 'function') return false;
      const isRoute = Reflect.getMetadata(METHOD_METADATA, fn) !== undefined;
      const gqlType = Reflect.getMetadata(RESOLVER_TYPE_METADATA, fn) as string | undefined;
      return isRoute || gqlType === 'Query' || gqlType === 'Mutation' || gqlType === 'Subscription';
    });
}

const handlers = classes.flatMap((cls) => handlersOf(cls).map((method) => ({ label: `${cls.name}.${method}`, cls, method })));

describe('every route declares its access', () => {
  it('finds the routes (the scan itself works)', () => {
    expect(handlers.length).toBeGreaterThan(40);
    expect(handlers.map((h) => h.label)).toEqual(expect.arrayContaining(['StaffClinicController.schedule', 'AppointmentResolver.cancelAppointment']));
  });

  it.each(handlers.map((h) => [h.label, h] as const))('%s has @Requires or @Public', (_label, { cls, method }) => {
    expect(declaredAccess(cls.prototype, method)).toBeDefined();
  });

  // A permission with no guard would never be checked.
  it.each(handlers.map((h) => [h.label, h] as const))('%s: @Requires comes with a guard that checks it', (_label, { cls, method }) => {
    const access = declaredAccess(cls.prototype, method);
    if (access === 'public') return;
    const guards = [
      ...((Reflect.getMetadata(GUARDS_METADATA, cls) as unknown[]) ?? []),
      ...((Reflect.getMetadata(GUARDS_METADATA, cls.prototype[method] as object) as unknown[]) ?? []),
    ];
    expect(guards.some((g) => g === SessionGuard || g === StaffGuard)).toBe(true);
    // A patient route names a permission patients hold; a staff route one some staff role holds.
    const holders: Role[] = guards.includes(SessionGuard) ? ['PATIENT'] : ['STAFF', 'DOCTOR', 'ADMIN', 'ENGINEER'];
    expect(access!.some((p) => holders.some((r) => can(r, p)))).toBe(true);
  });
});
