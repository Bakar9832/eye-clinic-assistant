import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import type { StaffRole } from '../generated/prisma/client.js';

/**
 * Who someone is. Patients and staff live in separate tables, so PATIENT is not a column:
 * it means "logged in with a patient session". Staff roles come from staff_users.role.
 */
export type Role = 'PATIENT' | StaffRole;

/**
 * THE one place that says which role may do what. Routes and resolvers name a
 * permission with @Requires(...); the guards look it up here. Nothing else in the code
 * checks a role by name.
 *
 * "_own" permissions are about the caller's own data only: the route takes the patient
 * id from the session, never from the request, so holding the permission can't reach
 * anyone else. Likewise a doctor's schedule is filtered to their own resource.
 */
export const PERMISSIONS = {
  // Anyone logged in, about their own account (who am I, log out).
  'account.self': ['PATIENT', 'STAFF', 'DOCTOR', 'ADMIN', 'ENGINEER'],

  // Patients, about themselves only.
  'appointment.view_own': ['PATIENT'],
  'appointment.book_own': ['PATIENT'],
  'appointment.change_own': ['PATIENT'],
  'results.view_own': ['PATIENT'],
  'careplan.view_own': ['PATIENT'],
  'callback.request_own': ['PATIENT'],
  'voice.transcribe': ['PATIENT'],

  // The front desk, for any patient.
  'patient.search': ['STAFF', 'ADMIN'],
  'patient.create': ['STAFF', 'ADMIN'],
  'appointment.book_for_patient': ['STAFF', 'ADMIN'],
  'appointment.change_any': ['STAFF', 'ADMIN'],
  'appointment.assign_doctor': ['STAFF', 'ADMIN'],
  'appointment.merge': ['STAFF', 'ADMIN'],
  'appointment.confirm': ['STAFF', 'ADMIN'],
  'appointment.checkin': ['STAFF', 'ADMIN'],
  'appointment.checkout': ['STAFF', 'ADMIN'],
  'appointment.no_show': ['STAFF', 'ADMIN'],
  'task.manage': ['STAFF', 'ADMIN'],
  'guardrails.view': ['STAFF', 'ADMIN'],
  'glasses.manage': ['STAFF', 'ADMIN'],

  // Seeing patients and the day. A doctor sees only their own (filtered in the query).
  'patient.view_profile': ['STAFF', 'DOCTOR', 'ADMIN'],
  'schedule.view_all': ['STAFF', 'ADMIN'],
  'schedule.view_own': ['DOCTOR'],

  // Doctors: only for their own exams (ownExam() checks the exam is theirs).
  'outcome.record': ['DOCTOR'],
  'careplan.write': ['DOCTOR'],
  // Whether a care plan was sent and opened. Never what it says: only its doctor reads that.
  'careplan.view_status': ['STAFF', 'DOCTOR', 'ADMIN'],
  // "Copy link" for a patient with no email: the front desk, or the plan's own doctor
  // (CarePlansService checks the exam is theirs). Not admins: they see status only.
  'careplan.share_link': ['STAFF', 'DOCTOR'],

  // Running the clinic.
  'staff.manage': ['ADMIN'],
  'schedule.manage': ['ADMIN'],
  'settings.manage': ['ADMIN'],
  'auditlog.view': ['ADMIN'],
  // The clinic's list of non-prescription care items doctors pick from.
  'careitem.manage': ['ADMIN'],

  // How well the assistant itself works. Its own role: engineers see no patient, and
  // clinic admins, doctors and the front desk don't see this.
  'evaluation.view': ['ENGINEER'],
  'evaluation.manage': ['ENGINEER'],
  // Giving an opinion on a test conversation. Apart from the rest, so an outside expert
  // could get a role that reads and reviews, and can't import or approve anything.
  'evaluation.review': ['ENGINEER'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}

/** Everything a role may do: sent to the staff app so it can hide what won't work. */
export function permissionsOf(role: Role): Permission[] {
  return (Object.keys(PERMISSIONS) as Permission[]).filter((p) => can(role, p));
}

const RequiresAny = Reflector.createDecorator<Permission[]>();
const PublicRoute = Reflector.createDecorator<true>();

/**
 * The permission a route or resolver needs. With several, any one of them is enough
 * (e.g. the schedule: all of it, or a doctor's own). On a class, it covers every method
 * that doesn't name its own.
 */
export const Requires = (...permissions: [Permission, ...Permission[]]) => RequiresAny(permissions);

/** Open to everyone, logged in or not (log in, the public calendar, the chat). */
export const Public = () => PublicRoute(true);

/** The permissions a handler needs, from the method or else its class. */
export function requiredPermissions(reflector: Reflector, context: ExecutionContext): Permission[] | undefined {
  return reflector.getAllAndOverride(RequiresAny, [context.getHandler(), context.getClass()]);
}

/** For the coverage test: what a method (or its class) declares. */
export function declaredAccess(target: object, method: string | symbol): 'public' | Permission[] | undefined {
  const handler = (target as Record<string | symbol, unknown>)[method] as object;
  const cls = (target as { constructor: object }).constructor;
  const reflector = new Reflector();
  const permissions = reflector.get(RequiresAny, handler as never) ?? reflector.get(RequiresAny, cls as never);
  if (permissions) return permissions;
  if (reflector.get(PublicRoute, handler as never) || reflector.get(PublicRoute, cls as never)) return 'public';
  return undefined;
}
