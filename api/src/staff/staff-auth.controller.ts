import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CodeAndPasswordDto, LoginDto } from '../auth/auth.dto.js';
import type { NewSession } from '../auth/auth.service.js';
import { permissionsOf, Public, Requires } from '../auth/permissions.js';
import { AuthService } from '../auth/auth.service.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { CurrentStaff, STAFF_COOKIE, StaffGuard, type StaffActor } from './staff.guard.js';
import { ClientIp } from '../http/client-ip.js';

/**
 * The staff door: email + password, with its own cookie and sessions. No sign-up and no
 * emailed codes: staff accounts and passwords come from the seed or scripts/set-password.ts.
 */
@Controller('staff')
export class StaffAuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaClient,
  ) {}

  @Post('auth/login')
  @Public()
  @HttpCode(HttpStatus.OK)
  async login(@Body() body: LoginDto, @ClientIp() ip: string, @Res({ passthrough: true }) res: Response) {
    const session = await this.auth.login(body.email, body.password, ip, 'STAFF');
    this.setCookie(res, session);
    return { loggedIn: true };
  }

  /** A new staff member (or one an admin reset) chooses their password with the emailed code, and is logged in. */
  @Post('auth/set-password')
  @Public()
  @HttpCode(HttpStatus.OK)
  async setPassword(@Body() body: CodeAndPasswordDto, @ClientIp() ip: string, @Res({ passthrough: true }) res: Response) {
    const session = await this.auth.setStaffPassword(body.email, body.code, body.password, ip);
    this.setCookie(res, session);
    return { loggedIn: true };
  }

  @Post('auth/logout')
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Req() req: Request, @ClientIp() ip: string, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.cookies?.[STAFF_COOKIE], ip);
    res.clearCookie(STAFF_COOKIE, { path: '/staff' });
  }

  @Get('me')
  @UseGuards(StaffGuard)
  @Requires('account.self')
  async me(@CurrentStaff() staff: StaffActor) {
    const user = await this.prisma.staffUser.findUniqueOrThrow({ where: { id: staff.id } });
    // The staff app hides what this list doesn't include. It only hides: every route
    // checks the same permission again on the server.
    return { id: user.id, email: user.email, displayName: user.displayName, role: user.role, permissions: permissionsOf(user.role) };
  }

  private setCookie(res: Response, session: NewSession) {
    res.cookie(STAFF_COOKIE, session.token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/staff', // never sent to patient routes
      expires: session.expiresAt,
    });
  }
}
