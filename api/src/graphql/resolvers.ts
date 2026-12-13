import { UseGuards } from '@nestjs/common';
import { Args, Context, ID, Mutation, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { BookingService } from '../booking/booking.service.js';
import { Clock } from '../clock.js';
import { Requires } from '../auth/permissions.js';
import { CurrentStaff, scheduleScope, StaffGuard, type StaffActor } from '../staff/staff.guard.js';
import { loadersOf, type Loaders } from './loaders.js';
import { notFound, StaffDashboardService } from './staff-dashboard.service.js';
import { Appointment, Doctor, Patient } from './types.js';

const DATE = { description: 'A clinic-local day, e.g. 2030-01-07.' };

/** One request's GraphQL context (see graphql.config.ts); the loaders are added on first use. */
type GqlContext = { loaders?: Loaders };

// A doctor reaches these too, but only their own schedule: see scheduleScope.
@Resolver(() => Doctor)
@UseGuards(StaffGuard)
@Requires('schedule.view_all', 'schedule.view_own')
export class DoctorResolver {
  constructor(private readonly dashboard: StaffDashboardService) {}

  @Query(() => [Doctor])
  doctors(@CurrentStaff() staff: StaffActor) {
    return this.dashboard.doctors(scheduleScope(staff));
  }

  @Query(() => Doctor)
  doctor(@Args('id', { type: () => ID }) id: string, @CurrentStaff() staff: StaffActor) {
    return this.dashboard.doctor(id, scheduleScope(staff));
  }

  @ResolveField(() => [Appointment], { description: "This doctor's appointments on one day." })
  appointments(@Parent() doctor: Doctor, @Args('date', DATE) date: string) {
    return this.dashboard.appointmentsOn(date, doctor.id);
  }
}

@Resolver(() => Appointment)
@UseGuards(StaffGuard)
@Requires('schedule.view_all', 'schedule.view_own')
export class AppointmentResolver {
  constructor(
    private readonly dashboard: StaffDashboardService,
    private readonly booking: BookingService,
    private readonly clock: Clock,
  ) {}

  @Query(() => [Appointment], { description: "Every appointment on one day, any status (a doctor: only their own exams)." })
  appointments(@Args('date', DATE) date: string, @CurrentStaff() staff: StaffActor) {
    return this.dashboard.appointmentsOn(date, scheduleScope(staff) ?? undefined);
  }

  @ResolveField(() => Doctor, { nullable: true, description: 'Empty for a visit without an exam, e.g. a scan.' })
  doctor(@Parent() appointment: Appointment, @Context() context: GqlContext) {
    return loadersOf(context, this.dashboard).doctorOfAppointment.load(appointment.id);
  }

  @ResolveField(() => Patient)
  async patient(@Parent() appointment: Appointment, @Context() context: GqlContext) {
    const patient = await loadersOf(context, this.dashboard).patient.load(appointment.patientId);
    if (!patient) throw notFound('Patient');
    return patient;
  }

  /**
   * The same cancel as the patient's own, acting for the appointment's patient: only
   * upcoming, booked appointments; races settled by the database; audited, with the
   * staff member as the one who did it and the reason they gave (required).
   */
  @Mutation(() => Appointment)
  @Requires('appointment.change_any')
  async cancelAppointment(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason', { description: 'Why, for the audit log (at least 3 characters).' }) reason: string,
    @CurrentStaff() staff: StaffActor,
  ) {
    const { patientId } = await this.dashboard.appointment(id);
    await this.booking.cancel(patientId, id, this.clock.now(), staff, reason);
    return this.dashboard.appointment(id);
  }
}
