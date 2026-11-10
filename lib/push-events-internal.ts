import "server-only";
import { Prisma } from "@prisma/client";
// Corre después del commit, sin tx y a veces sin Actor (turnero, webhook): canal service (BYPASSRLS), `tenantId` a mano
// en cada WHERE. Los ids de profesional vienen de refs que armó el server, nunca del input del cliente.
import { prismaService } from "@/lib/db";
import { webPushVapid } from "@/lib/env";
import { logger } from "@/lib/logger";
import type { BookingChangeRef } from "@/lib/booking-events-internal";
import { sanitizeNotificationPrefs } from "@/lib/notification-prefs";
import {
  bookingEventsPushPayload,
  bookingPushCandidates,
  isPatientOwnerRecipient,
  patientEventsPushPayload,
  prefKeyForBooking,
  type BookingChangeBy,
  type BookingPushItem,
} from "@/lib/push-events-logic";
import type { PushPayload, PushSendResult } from "@/lib/web-push-types";
// No arrastra `web-push`: el sender lo carga con `import()` solo si hay VAPID y dispositivos.
import { sendPushToUser } from "@/lib/web-push-internal";

/**
 * CF4 (plan §31, diseño A.2/A.3/A.5): envío de los avisos push por evento. Dos entradas:
 *   • `runBookingPushStep`: el paso 4 de `afterBookingsCommitted` (turno nuevo para vos, cancelado, movido, llegó).
 *   • `notifyPatientPush`: llamada explícita de los writers de pacientes (paciente nuevo / asignado), que no tienen ref.
 *
 * Contrato (el mismo que el aviso de CF2, `booking-pro-notify-internal.ts`):
 *   • NUNCA tira: corre con el turno o el paciente ya escrito; un push service caído no puede volver la acción un error.
 *   • Tope total de tiempo (`PUSH_EVENTS_TIMEOUT_MS`, 2 s para «Llegó»): el caller lo ESPERA (Vercel congela la lambda
 *     al responder y Next 14.2 no tiene `after()`), así que su latencia la paga quien tocó el botón. Lo que siga en
 *     vuelo al vencer se abandona.
 *   • UNA sentencia de destinatarios por llamada (más `sendPushToUser`: 1 + 1 por dispositivo, solo para quien tiene
 *     dispositivo). Sin VAPID: 0 sentencias.
 *   • Log `push.events`: solo ids y conteos. Nada del paciente, ni endpoints, ni emails.
 */

export const PUSH_EVENTS_TIMEOUT_MS = 3000;
/** «Llegó»: el botón de Recepción es crítico en latencia (la Secretaria marca varios seguidos). */
export const PUSH_EVENTS_RECEPTION_TIMEOUT_MS = 2000;
/** Un «Llegó» de hace una hora no sirve: el paciente ya está atendido. */
export const PUSH_ARRIVAL_TTL_SECONDS = 900;
/** Por entrega dentro de «Llegó»: deja margen a la query de destinatarios dentro de los 2 s. */
const RECEPTION_SEND_TIMEOUT_MS = 1500;

export type PushEventsOutcome = {
  status: "off" | "skipped" | "done" | "timeout" | "error";
  recipients: number;
  sent: number;
  failed: number;
};

const empty = (status: PushEventsOutcome["status"]): PushEventsOutcome => ({ status, recipients: 0, sent: 0, failed: 0 });

type Delivery = { userId: string; payload: PushPayload };

/** Manda en paralelo y suma. `allSettled`: un destinatario roto no se lleva puesto al resto. */
async function deliverAll(
  deliveries: readonly Delivery[],
  opts: { timeoutMs?: number; ttlSeconds?: number }
): Promise<PushEventsOutcome> {
  if (deliveries.length === 0) return empty("skipped");
  const results = await Promise.allSettled(deliveries.map((d) => sendPushToUser(d.userId, d.payload, opts)));
  const out: PushEventsOutcome = { status: "done", recipients: deliveries.length, sent: 0, failed: 0 };
  for (const r of results) {
    if (r.status === "rejected") {
      out.failed += 1;
      continue;
    }
    const v: PushSendResult = r.value;
    out.sent += v.sent;
    out.failed += v.failed;
  }
  return out;
}

/**
 * Corre `work` con tope total y sin tirar nunca. `meta` va al log tal cual: solo ids y conteos.
 */
async function capped(
  event: string,
  meta: Record<string, string | number | null>,
  timeoutMs: number,
  work: () => Promise<PushEventsOutcome>
): Promise<PushEventsOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let out: PushEventsOutcome;
  try {
    const timeout = new Promise<PushEventsOutcome>((resolve) => {
      timer = setTimeout(() => resolve(empty("timeout")), timeoutMs);
    });
    out = await Promise.race([
      work().catch((err): PushEventsOutcome => {
        // Solo el nombre del error: el mensaje de Prisma puede citar valores de la fila.
        safeWarn("push.events_error", { ...meta, event, error: err instanceof Error ? err.name : "unknown" });
        return empty("error");
      }),
      timeout,
    ]);
  } catch {
    out = empty("error");
  } finally {
    clearTimeout(timer);
  }
  if (out.status !== "off" && out.status !== "skipped") {
    const bad = out.status !== "done" || out.failed > 0;
    safeLog(bad, { ...meta, event, ...out });
  }
  return out;
}

function safeLog(bad: boolean, data: Record<string, unknown>): void {
  try {
    logger[bad ? "warn" : "info"]("push.events", data);
  } catch {
    // Loguear nunca rompe la acción.
  }
}

function safeWarn(msg: string, data: Record<string, unknown>): void {
  try {
    logger.warn(msg, data);
  } catch {
    // idem
  }
}

type BookingRecipientRow = {
  practitionerId: string;
  userId: string;
  tenantName: string;
  prefs: unknown;
  hasDevice: boolean;
};

/**
 * Paso 4 del hook. El hook ya chequeó VAPID y `hasBookingPushCandidates` antes de importar este módulo; acá se vuelve
 * a mirar VAPID porque la función es exportada (un caller directo no puede saltear el corte de 0 sentencias).
 */
export async function runBookingPushStep(
  tenantId: string,
  refs: ReadonlyArray<BookingChangeRef>,
  by: BookingChangeBy,
  now: Date = new Date()
): Promise<PushEventsOutcome> {
  try {
    if (!webPushVapid()) return empty("off");
    const candidates = bookingPushCandidates(refs, by, now);
    if (candidates.size === 0) return empty("skipped");

    const all = [...candidates.values()].flat();
    // Un commit de Recepción solo trae «Llegó»: tope corto y TTL corto (A.5).
    const reception = all.every((i) => i.kind === "arrived");
    const timeoutMs = reception ? PUSH_EVENTS_RECEPTION_TIMEOUT_MS : PUSH_EVENTS_TIMEOUT_MS;
    const sendOpts = reception ? { timeoutMs: RECEPTION_SEND_TIMEOUT_MS, ttlSeconds: PUSH_ARRIVAL_TTL_SECONDS } : {};

    return await capped("booking", { tenantId, refs: refs.length, practitioners: candidates.size }, timeoutMs, async () => {
      const ids = [...candidates.keys()];
      // UNA sentencia (A.3): profesional + usuario habilitado + membresía activa en ESTE consultorio + preferencias +
      // si tiene algún dispositivo. Suspendido, invitación sin aceptar o deshabilitado en Plataforma → no aparece.
      const rows = await prismaService.$queryRaw<BookingRecipientRow[]>`
        SELECT p."id" AS "practitionerId", p."userId", t."name" AS "tenantName", u."notificationPrefs" AS "prefs",
               EXISTS (SELECT 1 FROM "PushSubscription" s WHERE s."userId" = p."userId") AS "hasDevice"
          FROM "Practitioner" p
          JOIN "Tenant" t ON t."id" = p."tenantId"
          JOIN "UserProfile" up ON up."id" = p."userId" AND up."disabledAt" IS NULL
          JOIN "Membership" m ON m."tenantId" = p."tenantId" AND m."userId" = p."userId"
                              AND m."disabledAt" IS NULL AND m."acceptedAt" IS NOT NULL
          LEFT JOIN "UserPreferences" u ON u."userId" = p."userId"
         WHERE p."tenantId" = ${tenantId} AND p."id" IN (${Prisma.join(ids)})`;

      const deliveries: Delivery[] = [];
      for (const row of rows) {
        if (!row.hasDevice) continue;
        // Quien hizo el cambio no se avisa a sí mismo aunque el turno sea de otro profesional suyo (no pasa hoy: un
        // usuario tiene un solo profesional por consultorio, pero el filtro por usuario es el que vale).
        if (by.userId && row.userId === by.userId) continue;
        const prefs = sanitizeNotificationPrefs(row.prefs).push;
        const items: BookingPushItem[] = (candidates.get(row.practitionerId) ?? []).filter((i) => prefs[prefKeyForBooking(i.kind)]);
        if (items.length === 0) continue;
        deliveries.push({ userId: row.userId, payload: bookingEventsPushPayload(items, row.tenantName) });
      }
      return deliverAll(deliveries, sendOpts);
    });
  } catch {
    return empty("error");
  }
}

type PatientRecipientRow = {
  userId: string;
  role: string;
  grantCoOwner: boolean;
  isAssignee: boolean;
  tenantName: string;
  prefs: unknown;
  hasDevice: boolean;
};

/**
 * Paciente nuevo / asignado (D-CF4-2). Destinatarios:
 *   • staff crea: el profesional asignado (si no es quien lo cargó) + Titular(es) (OWNER y co-titular), menos el actor;
 *   • turnero crea: solo Titular(es), menos el profesional asignado (ya le llega «Nuevo turno online» de CF2);
 *   • reasignación (`assigned`): solo el profesional nuevo.
 * Una persona que es Titular Y asignada recibe UN aviso, el de asignada («a tu cargo»).
 */
export async function notifyPatientPush(
  tenantId: string,
  by: BookingChangeBy,
  e: { kind: "new" | "assigned"; patientId: string; assignedPractitionerId: string | null; source: "staff" | "turnero" }
): Promise<PushEventsOutcome> {
  try {
    if (!webPushVapid()) return empty("off");
    if (e.kind === "assigned" && !e.assignedPractitionerId) return empty("skipped");
    // Asignarse a uno mismo no avisa: sin query.
    if (e.kind === "assigned" && by.practitionerId && e.assignedPractitionerId === by.practitionerId) return empty("skipped");

    return await capped(
      "patient",
      { tenantId, patientId: e.patientId, kind: e.kind, source: e.source },
      PUSH_EVENTS_TIMEOUT_MS,
      async () => {
        const assigned = e.assignedPractitionerId;
        const ownersToo = e.kind === "new";
        // UNA sentencia: membresías activas de ESTE consultorio que son Titular(es) (si corresponde) o el usuario del
        // profesional asignado. El rol de co-titular se decide en JS con `isPatientOwnerRecipient` (una sola regla).
        const rows = await prismaService.$queryRaw<PatientRecipientRow[]>`
          SELECT m."userId", m."role"::text AS "role", m."grantCoOwner",
                 (p."id" IS NOT NULL) AS "isAssignee", t."name" AS "tenantName", u."notificationPrefs" AS "prefs",
                 EXISTS (SELECT 1 FROM "PushSubscription" s WHERE s."userId" = m."userId") AS "hasDevice"
            FROM "Membership" m
            JOIN "Tenant" t ON t."id" = m."tenantId"
            JOIN "UserProfile" up ON up."id" = m."userId" AND up."disabledAt" IS NULL
            LEFT JOIN "Practitioner" p ON p."tenantId" = m."tenantId" AND p."userId" = m."userId"
                                      AND p."id" = ${assigned}::text
            LEFT JOIN "UserPreferences" u ON u."userId" = m."userId"
           WHERE m."tenantId" = ${tenantId} AND m."disabledAt" IS NULL AND m."acceptedAt" IS NOT NULL
             AND (p."id" IS NOT NULL
                  OR (${ownersToo}::boolean AND (m."role" = 'OWNER' OR (m."role" = 'PRACTITIONER' AND m."grantCoOwner"))))`;

        const deliveries: Delivery[] = [];
        for (const row of rows) {
          if (!row.hasDevice) continue;
          if (by.userId && row.userId === by.userId) continue;
          if (!sanitizeNotificationPrefs(row.prefs).push.patientNew) continue;
          let role: "assignee" | "owner";
          if (e.kind === "assigned") {
            if (!row.isAssignee) continue;
            role = "assignee";
          } else if (e.source === "turnero") {
            // Al asignado ya le llega el aviso del turno online (CF2): no se duplica.
            if (row.isAssignee || !isPatientOwnerRecipient(row)) continue;
            role = "owner";
          } else {
            if (row.isAssignee) role = "assignee";
            else if (isPatientOwnerRecipient(row)) role = "owner";
            else continue;
          }
          deliveries.push({
            userId: row.userId,
            payload: patientEventsPushPayload({ patientId: e.patientId, kind: e.kind, role, tenantName: row.tenantName }),
          });
        }
        return deliverAll(deliveries, {});
      }
    );
  } catch {
    return empty("error");
  }
}
