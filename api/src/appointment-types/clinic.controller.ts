import { Controller, Get } from '@nestjs/common';
import { clinicSettings } from '../clinic-settings.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { Public } from '../auth/permissions.js';

/** Public: what the web page needs before it can show any time or doctor. */
// Open to anyone: no session, so no permission to check.
@Public()
@Controller('clinic')
export class ClinicController {
  constructor(private readonly prisma: PrismaClient) {}

  @Get()
  async info() {
    const [s, doctors] = await Promise.all([
      clinicSettings(this.prisma),
      this.prisma.resource.findMany({ where: { kind: 'OPTOMETRIST', active: true }, orderBy: { displayName: 'asc' } }),
    ]);
    return {
      name: s.name,
      timezone: s.timezone,
      slotGridMin: s.slotGridMin,
      // Names and specialities only, for "with Dr Ayesha" choices. Nothing about bookings.
      doctors: doctors.map((d) => ({ id: d.id, displayName: d.displayName, skills: d.skills ?? [] })),
    };
  }
}
