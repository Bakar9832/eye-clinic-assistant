import type { Actor, AuditService } from '../audit/audit.service.js';
import { handoffState } from '../audit/snapshots.js';
import type { PrismaClient } from '../generated/prisma/client.js';

export interface CallbackResult {
  status: 'CALLBACK_REQUESTED' | 'ALREADY_REQUESTED';
  /** Where staff will reach the patient: the account's email, or its phone. */
  contact: string;
}

/**
 * Asks staff to call a logged-in patient back (Handoffs page, kind CALLBACK). Used by the
 * request_callback tool and by the "Request a call back" button, so both follow the same
 * rule: one open request per patient is enough. A new preferred time updates it.
 *
 * If this chat was already handed to staff, that request becomes the call back: the
 * patient asked for one thing, so staff get one item, with both reasons on it. An URGENT
 * alert is never touched.
 */
export async function requestCallback(
  prisma: PrismaClient,
  audit: AuditService,
  input: { patientId: string; conversationId?: string | null; reason: string; preferredTime?: string; actor: Actor; at: Date },
): Promise<CallbackResult> {
  const patient = await prisma.patient.findUniqueOrThrow({ where: { id: input.patientId }, select: { email: true, phone: true } });
  // Every patient has one or the other (CHECK constraint).
  const contact = (patient.email ?? patient.phone)!;
  const open = await prisma.handoffRequest.findFirst({ where: { patientId: input.patientId, kind: 'CALLBACK', status: 'OPEN' } });
  if (open) {
    if (input.preferredTime && input.preferredTime !== open.preferredTime) {
      await prisma.handoffRequest.update({ where: { id: open.id }, data: { preferredTime: input.preferredTime } });
    }
    return { status: 'ALREADY_REQUESTED', contact };
  }

  const handedOver = input.conversationId
    ? await prisma.handoffRequest.findFirst({
        where: { conversationId: input.conversationId, kind: 'HANDOFF', status: 'OPEN' },
        orderBy: { createdAt: 'desc' },
      })
    : null;

  await prisma.$transaction(async (tx) => {
    const request = handedOver
      ? await tx.handoffRequest.update({
          where: { id: handedOver.id },
          data: {
            kind: 'CALLBACK',
            patientId: input.patientId, // empty if it was handed over before the login
            reason: `${handedOver.reason} Call back: ${input.reason}`,
            preferredTime: input.preferredTime,
          },
        })
      : await tx.handoffRequest.create({
          data: {
            kind: 'CALLBACK',
            patientId: input.patientId,
            conversationId: input.conversationId ?? null,
            reason: input.reason,
            preferredTime: input.preferredTime,
            createdAt: input.at,
          },
        });
    // The reason may describe symptoms, so it stays out of the audit log.
    await audit.record(
      {
        actor: input.actor,
        action: 'CALLBACK_REQUESTED',
        entityType: 'HandoffRequest',
        entityId: request.id,
        ...(handedOver ? { before: handoffState(handedOver) } : {}),
        after: handoffState(request),
      },
      tx,
    );
  });
  return { status: 'CALLBACK_REQUESTED', contact };
}
