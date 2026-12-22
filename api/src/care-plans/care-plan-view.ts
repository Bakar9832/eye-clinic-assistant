import { clinicSettings } from '../clinic-settings.js';
import type { PrismaClient } from '../generated/prisma/client.js';

/**
 * A care plan as the patient reads it: the same shape on the private link, under
 * Results and in the chat's card. Only a SENT plan is ever turned into this.
 */
export interface PatientCarePlan {
  clinic: { name: string; phone: string; emergencyPhone: string };
  visit: { date: string; type: string };
  doctorName: string;
  version: number;
  sentAt: string;
  /** Corrected after it was first sent: the patient is told, like an edited result. */
  edited: boolean;
  items: { position: number; name: string; directions: string }[];
}

export async function patientCarePlan(prisma: PrismaClient, planId: string): Promise<PatientCarePlan | null> {
  const plan = await prisma.carePlan.findUnique({
    where: { id: planId },
    include: {
      items: { orderBy: { position: 'asc' } },
      createdBy: { select: { displayName: true } },
      appointment: { select: { startsAt: true, appointmentType: { select: { name: true } } } },
    },
  });
  if (!plan || plan.status !== 'SENT' || !plan.sentAt) return null;
  const settings = await clinicSettings(prisma);
  return {
    clinic: { name: settings.name, phone: settings.clinicPhone, emergencyPhone: settings.emergencyPhone },
    visit: { date: plan.appointment.startsAt.toISOString(), type: plan.appointment.appointmentType.name },
    doctorName: plan.createdBy.displayName,
    version: plan.version,
    sentAt: plan.sentAt.toISOString(),
    edited: plan.version > 1,
    items: plan.items.map((i) => ({ position: i.position, name: i.name, directions: i.directions })),
  };
}
