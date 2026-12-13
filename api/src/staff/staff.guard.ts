import { CanActivate, createParamDecorator, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GqlExecutionContext } from '@nestjs/graphql';
import type { Request } from 'express';
import type { Actor } from '../audit/audit.service.js';
import { AuthService } from '../auth/auth.service.js';
import type { StaffRole } from '../generated/prisma/client.js';
import { can, requiredPermissions } from '../auth/permissions.js';
import { httpError } from '../http/http-error.js';
import { clientIp } from '../http/client-ip.js';

/** Sent only to /staff routes (cookie Path), so patient pages never carry it. */
export const STAFF_COOKIE = 'staff_session';

export type StaffActor = Actor & { type: 'STAFF'; id: string; role: StaffRole; resourceId: string | null };

type StaffRequest = Request & { staff?: StaffActor };

/**
 * Whose schedule this staff member may see. null: everyone's (schedule.view_all). A
 * doctor (schedule.view_own) gets their own resource id, so the query is filtered to
 * their own exams. The filter lives in the query, not the UI.
 */
export function scheduleScope(staff: StaffActor): string | null {
  if (can(staff.role, 'schedule.view_all')) return null;
  if (can(staff.role, 'schedule.view_own') && staff.resourceId) return staff.resourceId;
  throw httpError(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'Your role is not allowed to do this.');
}

/** The HTTP request behind a REST route or a GraphQL resolver (the staff dashboard). */
function requestOf(context: ExecutionContext): StaffRequest {
  return context.getType<string>() === 'graphql'
    ? GqlExecutionContext.create(context).getContext<{ req: StaffRequest }>().req
    : context.switchToHttp().getRequest<StaffRequest>();
}

/**
 * Who: a valid staff session on an active account. What: the permission the route names
 * with @Requires, looked up for this role in auth/permissions.ts. A route that names none
 * is refused (fail closed), so a forgotten decorator can't open a door.
 */
@Injectable()
export class StaffGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext) {
    const req = requestOf(context);
    const session = await this.auth.findSession(req.cookies?.[STAFF_COOKIE]);
    // Checked on every request, so switching an account off locks it out immediately.
    if (!session?.staffUser?.active) {
      throw httpError(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED', 'Please log in as staff.');
    }

    const needed = requiredPermissions(this.reflector, context);
    if (!needed?.some((permission) => can(session.staffUser!.role, permission))) {
      throw httpError(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'Your role is not allowed to do this.');
    }

    req.staff = {
      type: 'STAFF',
      id: session.staffUser.id,
      role: session.staffUser.role,
      resourceId: session.staffUser.resourceId,
      ip: clientIp(req),
    };
    return true;
  }
}

export const CurrentStaff = createParamDecorator((_: unknown, context: ExecutionContext): StaffActor => {
  const req = requestOf(context);
  if (!req.staff) throw new Error('CurrentStaff used on a route without StaffGuard');
  return req.staff;
});
