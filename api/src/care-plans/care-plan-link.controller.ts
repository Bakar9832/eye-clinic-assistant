import { Body, Controller, HttpCode, HttpStatus, Injectable, Post, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { IsISO8601, IsString, Length } from 'class-validator';
import { Public } from '../auth/permissions.js';
import { Clock } from '../clock.js';
import { httpError } from '../http/http-error.js';
import { ClientIp, clientIp } from '../http/client-ip.js';
import { CarePlanLinkService } from './care-plan-link.service.js';

/** Per visitor address. In memory, so it starts again when the server restarts. */
export const LINK_LIMIT = { requests: 10, perMs: 60_000 };

class OpenLinkDto {
  /** The part of the link after the #. In the body, so it never sits in a URL or an access log. */
  @IsString() @Length(1, 1000) token!: string;
  @IsISO8601({ strict: true })
  @Length(10, 10, { message: 'dateOfBirth must look like 1990-01-15' })
  dateOfBirth!: string;
}

/** Counts per visitor address (the signed one behind the proxy), in our usual error shape. */
@Injectable()
export class VisitorThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    return `visitor:${clientIp(req as unknown as Request) ?? 'unknown'}`;
  }

  protected override async throwThrottlingException(): Promise<void> {
    throw httpError(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', 'Too many tries. Please wait a minute and try again.');
  }
}

/**
 * The private care plan link. Public (no login), because walk-in patients may have no
 * account. What protects it: the signed token, the date of birth, five wrong dates and
 * the link locks, and a per-visitor rate limit on top.
 */
@Controller('care-plan')
export class CarePlanLinkController {
  constructor(
    private readonly links: CarePlanLinkService,
    private readonly clock: Clock,
  ) {}

  @Post('open')
  @Public()
  @HttpCode(HttpStatus.OK)
  @UseGuards(VisitorThrottlerGuard)
  @Throttle({ default: { limit: LINK_LIMIT.requests, ttl: LINK_LIMIT.perMs } })
  open(@Body() body: OpenLinkDto, @ClientIp() ip: string | undefined) {
    return this.links.open(body.token, body.dateOfBirth, ip, this.clock.now());
  }
}
