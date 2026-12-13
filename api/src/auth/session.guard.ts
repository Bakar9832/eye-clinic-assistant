import { CanActivate, createParamDecorator, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { Actor } from '../audit/audit.service.js';
import { httpError } from '../http/http-error.js';
import { AuthService } from './auth.service.js';
import { can, requiredPermissions } from './permissions.js';
import { clientIp } from '../http/client-ip.js';

export const SESSION_COOKIE = 'session';

type AuthenticatedRequest = Request & { patientId?: string; sessionId?: string };

/** The logged-in patient, as an audit actor with a guaranteed id, plus which session it is. */
export type PatientActor = Actor & { type: 'PATIENT'; id: string; sessionId: string };

/**
 * Lets the request through only with a valid PATIENT session cookie, and remembers whose
 * it is. A staff token is refused here even if someone puts it in this cookie. Like
 * StaffGuard, it also checks the route's @Requires permission for the PATIENT role, and
 * refuses a route that names none.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const session = await this.auth.findSession(req.cookies?.[SESSION_COOKIE]);
    if (!session?.patientId) throw httpError(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED', 'Please log in.');
    if (!requiredPermissions(this.reflector, context)?.some((permission) => can('PATIENT', permission))) {
      throw httpError(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'You are not allowed to do this.');
    }
    req.patientId = session.patientId;
    req.sessionId = session.id;
    return true;
  }
}

/**
 * The logged-in patient. This is the ONLY way a patient id reaches the /me endpoints:
 * from the session, never from the URL or the body.
 */
export const CurrentPatient = createParamDecorator((_: unknown, context: ExecutionContext): PatientActor => {
  const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (!req.patientId || !req.sessionId) throw new Error('CurrentPatient used on a route without SessionGuard');
  return { type: 'PATIENT', id: req.patientId, ip: clientIp(req), sessionId: req.sessionId };
});
