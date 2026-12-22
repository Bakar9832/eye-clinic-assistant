import { Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Clock } from '../clock.js';
import { requireEnv } from '../config.js';

/** How long a care plan link works after the plan was (last) sent. */
export const LINK_DAYS = 30;

interface Payload {
  /** The care plan's id. */
  p: string;
  /** Its version when sent: a correction raises it, so this link stops working. */
  v: number;
  exp: number;
}

export interface CarePlanLink {
  planId: string;
  version: number;
}

/**
 * The private link to a care plan: base64url(JSON) + "." + HMAC, like the agent's
 * token (AgentTokenService) but with its own secret, CARE_PLAN_TOKEN_SECRET, so a leak
 * of one can't forge the other.
 *
 * Nothing is stored: the token is made from the plan's id, version and send time, so
 * the email and "Copy link" give the same link, and it can be made again at any time.
 * It is never logged or put in the audit log ("token" is a forbidden key there). It
 * sits after the # in the web address, which browsers never send to a server, so it
 * stays out of access logs too.
 *
 * On its own the link opens nothing: the page also asks for the date of birth.
 */
@Injectable()
export class CarePlanTokenService {
  private readonly secret = requireEnv('CARE_PLAN_TOKEN_SECRET');

  constructor(private readonly clock: Clock) {}

  mint(plan: { id: string; version: number; sentAt: Date }): string {
    const payload: Payload = { p: plan.id, v: plan.version, exp: expiresAt(plan.sentAt).getTime() };
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${body}.${this.sign(body)}`;
  }

  /** The plan and version inside a valid, unexpired token, or null. */
  verify(token: string): CarePlanLink | null {
    const [body, signature, extra] = token.split('.');
    if (!body || !signature || extra !== undefined) return null;

    const expected = Buffer.from(this.sign(body), 'base64url');
    const given = Buffer.from(signature, 'base64url');
    // Constant-time, and only once lengths match (timingSafeEqual requires that).
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

    let payload: Payload;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Payload;
    } catch {
      return null;
    }
    if (typeof payload.p !== 'string' || !Number.isInteger(payload.v) || typeof payload.exp !== 'number') return null;
    if (payload.exp <= this.clock.now().getTime()) return null;
    return { planId: payload.p, version: payload.v };
  }

  private sign(body: string) {
    return createHmac('sha256', this.secret).update(body).digest('base64url');
  }
}

export function expiresAt(sentAt: Date): Date {
  return new Date(sentAt.getTime() + LINK_DAYS * 24 * 3_600_000);
}

/**
 * The web app's address, for links in emails and "Copy link". Development falls back to
 * Vite's; in production it must be set, or a patient would get a link to localhost.
 */
export function publicWebUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.PUBLIC_WEB_URL || (env.NODE_ENV === 'production' ? requireEnv('PUBLIC_WEB_URL') : 'http://localhost:5173');
  return url.replace(/\/+$/, '');
}

/** /plan#<token>: the part after # never reaches a server. */
export function linkFor(token: string, env: NodeJS.ProcessEnv = process.env): string {
  return `${publicWebUrl(env)}/plan#${token}`;
}
