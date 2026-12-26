import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import { AdminController } from './admin/admin.controller.js';
import { AgentTokenService } from './agent/agent-token.service.js';
import { AgentClient, HttpAgentClient } from './chat/agent-client.js';
import { ChatController } from './chat/chat.controller.js';
import { HealthController } from './health/health.controller.js';
import { ClinicToolsService } from './mcp/clinic-tools.service.js';
import { McpController } from './mcp/mcp.controller.js';
import { OffersService } from './offers/offers.service.js';
import { ResultsService } from './results/results.service.js';
import { AdminService } from './admin/admin.service.js';
import { AppointmentTypesController } from './appointment-types/appointment-types.controller.js';
import { ClinicController } from './appointment-types/clinic.controller.js';
import { AppointmentStatusService } from './appointments/appointment-status.service.js';
import { StaffAppointmentsController } from './appointments/staff-appointments.controller.js';
import { AuditLogController } from './audit/audit-log.controller.js';
import { AuditService } from './audit/audit.service.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { SessionGuard } from './auth/session.guard.js';
import { AvailabilityController } from './availability/availability.controller.js';
import { AvailabilityService } from './availability/availability.service.js';
import { BookingService } from './booking/booking.service.js';
import { Clock, SystemClock } from './clock.js';
import { StaffGraphQLModule } from './graphql/graphql.config.js';
import { AppointmentResolver, DoctorResolver } from './graphql/resolvers.js';
import { StaffDashboardService } from './graphql/staff-dashboard.service.js';
import { JsonOnlyMiddleware } from './http/json-only.middleware.js';
import { createValidationPipe } from './http/validation.pipe.js';
import { MeController } from './me/me.controller.js';
import { MyAppointmentsController } from './me/my-appointments.controller.js';
import { MyResultsController } from './me/my-results.controller.js';
import { EmailSender, emailSenderFromEnv } from './notifications/email-sender.js';
import { NotificationsService } from './notifications/notifications.service.js';
import { NotificationsWorker } from './notifications/notifications.worker.js';
import { RetentionService } from './retention/retention.service.js';
import { RetentionWorker } from './retention/retention.worker.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { SchedulingErrorFilter } from './scheduling-error.filter.js';
import { OutcomesService } from './outcomes/outcomes.service.js';
import { CarePlanLinkController, VisitorThrottlerGuard } from './care-plans/care-plan-link.controller.js';
import { CarePlanLinkService } from './care-plans/care-plan-link.service.js';
import { CarePlanTokenService } from './care-plans/care-plan-token.service.js';
import { CarePlansController } from './care-plans/care-plans.controller.js';
import { CarePlansService } from './care-plans/care-plans.service.js';
import { EvaluationsController, StaffThrottlerGuard } from './evaluations/evaluations.controller.js';
import { EvaluationsService } from './evaluations/evaluations.service.js';
import { ReviewsService } from './evaluations/reviews.service.js';
import { StaffAuthController } from './staff/staff-auth.controller.js';
import { StaffBookingsController } from './staff/staff-bookings.controller.js';
import { StaffClinicController } from './staff/staff-clinic.controller.js';
import { StaffGuard } from './staff/staff.guard.js';
import { SpeechToTextProvider, speechToTextFromEnv } from './voice/speech-to-text.js';
import { PatientThrottlerGuard, VOICE_LIMIT, VoiceController } from './voice/voice.controller.js';

@Module({
  imports: [
    PrismaModule,
    StaffGraphQLModule,
    // Used only where a throttler guard is applied: voice (per patient), and with their own
    // limits via @Throttle the care plan link (per visitor) and eval imports (per staff member). Other limits are counted in the database.
    ThrottlerModule.forRoot([{ ttl: VOICE_LIMIT.perMs, limit: VOICE_LIMIT.requests }]),
  ],
  controllers: [
    ClinicController,
    AppointmentTypesController,
    AvailabilityController,
    AuthController,
    MeController,
    MyAppointmentsController,
    MyResultsController,
    StaffAuthController,
    StaffClinicController,
    StaffBookingsController,
    AdminController,
    McpController,
    ChatController,
    HealthController,
    VoiceController,
    AuditLogController,
    StaffAppointmentsController,
    CarePlansController,
    CarePlanLinkController,
    EvaluationsController,
  ],
  providers: [
    AvailabilityService,
    BookingService,
    OutcomesService,
    CarePlansService,
    CarePlanLinkService,
    CarePlanTokenService,
    VisitorThrottlerGuard,
    EvaluationsService,
    ReviewsService,
    StaffThrottlerGuard,
    AdminService,
    AgentTokenService,
    ResultsService,
    OffersService,
    ClinicToolsService,
    AuditService,
    AppointmentStatusService,
    AuthService,
    SessionGuard,
    StaffGuard,
    PatientThrottlerGuard,
    NotificationsService,
    NotificationsWorker,
    RetentionService,
    RetentionWorker,
    StaffDashboardService,
    DoctorResolver,
    AppointmentResolver,
    // Swapped for fakes in tests.
    { provide: Clock, useClass: SystemClock },
    { provide: EmailSender, useFactory: () => emailSenderFromEnv() },
    // A factory: HttpAgentClient's constructor takes optional test seams, not Nest providers.
    { provide: AgentClient, useFactory: () => new HttpAgentClient() },
    // Runs at startup: without GROQ_API_KEY and STT_MODEL the API refuses to start.
    { provide: SpeechToTextProvider, useFactory: () => speechToTextFromEnv() },
    { provide: APP_FILTER, useClass: SchedulingErrorFilter },
    { provide: APP_PIPE, useFactory: createValidationPipe },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(cookieParser(), JsonOnlyMiddleware).forRoutes('*path');
  }
}
