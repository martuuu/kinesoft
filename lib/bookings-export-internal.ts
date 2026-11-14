/**
 * Export `.ics` de la agenda (A2a-S06).
 *
 * Vivía en `lib/bookings.ts` ("use server"): como toda export de un archivo de
 * actions, era invocable como RPC desde cualquier cliente logueado, salteando
 * el rate-limit (10/min) y el tope de 90 días que aplica la ruta
 * `app/api/agenda/export`. Ahora es `server-only` y la ÚNICA puerta es esa ruta.
 *
 * Acceso básico = solo ver (decisión del dueño, 30-sep): de las filas cuyo
 * paciente el actor ve en modo `basic` sale nombre, hora y servicio; notas,
 * título y descripción (pueden llevar contexto clínico) se enmascaran, igual
 * que en `listBookingsInRange`.
 *
 * P0-S02p (Planes E1/C8): el detalle sale campo por campo según
 * `bookingFieldAccess` (la misma regla que la agenda: con paciente, acceso
 * full **y** `clinical.read`). Antes gateaba solo con `access !== "full"`: la
 * Secretaria (ASSISTANT, sin `clinical.read`) con "Consultorio común"
 * recibía full y exportaba título/descripción/notas clínicas de todo el
 * tenant. Mirar `clinical.read` (y no solo el nivel) es lo que además oculta
 * el título/descripción de un turno guest a la Secretaria; la nota de un guest
 * la escribe el staff y sí sale.
 *
 * ES4 S24i (V1-D18): un turno de plan sale como «Kine · Sesión 3/10 ·
 * <servicio> · <paciente>». Disciplina y contador los ve todo el que ve el
 * turno, igual que el chip de la agenda; por eso se reusa la MISMA proyección
 * (`loadAgendaPlanProjection`) y no un cálculo propio: ordinal M13 por fecha
 * entre las sesiones vivas (`planSessionOrdinals`, el que usa el portal),
 * total = vivas (no la caché `totalSessions`), sesión archivada → sin número,
 * `tenantId` a mano en cada query, y sin el módulo `planes` (vertical General)
 * todo neutro → sin «Sesión». La proyección nunca selecciona la autorización
 * de la OS (E2) y acá el título del plan no se usa aunque venga (el chip
 * tampoco lo muestra): un calendario externo no es lugar para contexto clínico.
 *
 * BC2 (C-HCR9, sesión R-AG): con paciente, título/descripción/notas son HC del PROFESIONAL DEL TURNO. `full` pasó a
 * ser DATOS (C-HCR1: Titular, co-titular, a cargo, `sharedPatientView`, un turno conmigo, un grant) y ya no alcanza:
 * el detalle sale solo si el turno es del actor o tiene un AUTHOR/CUSTODY vivo de ese profesional sobre el paciente
 * (`bookingTextVisible` del resolver único, C-HCR3: UNA sentencia para todos los pacientes del rango). Sin texto
 * clínico ajeno en el `.ics`.
 */
import "server-only";
import { runWithRls } from "@/lib/rls";
import { bulkPatientAccess } from "@/lib/visibility";
import { capabilitiesForMembership, MEMBER_ACCESS_SELECT } from "@/lib/capabilities";
import { bookingFieldAccess } from "@/lib/booking-field-access";
import { loadClinicalScope } from "@/lib/clinical-visibility-internal";
import { bookingTextVisible } from "@/lib/clinical-visibility-logic";
import { loadAgendaPlanProjection } from "@/lib/agenda-plan-projection-internal";
import { disciplineShortLabel } from "@/lib/plan-display";
import type { Actor } from "@/lib/session";
import { BRAND_NAME } from "@/lib/brand";
import { notLapsedPublicHoldWhere } from "@/lib/booking-visibility";
import { icsSequenceFromVersion } from "@/lib/calendar-links";

export async function exportBookingsIcs(
  actor: Actor,
  opts: { from: Date; to: Date }
): Promise<string> {
  const { rows, caps, access, planFields, scope } = await runWithRls(actor.tenantId, async (tx) => {
    const [rows, membership] = await Promise.all([
      tx.booking.findMany({
        where: {
          tenantId: actor.tenantId,
          scheduledFor: { gte: opts.from, lt: opts.to },
          status: { notIn: ["CANCELLED"] },
          // CF4 (E2, TPX): la reserva temporal vencida sin pago no va al calendario (`isLapsedPublicHold`).
          AND: [notLapsedPublicHoldWhere(new Date())],
        },
        select: {
          id: true,
          scheduledFor: true,
          durationMin: true,
          status: true,
          patientId: true,
          // BC2 (C-HCR9): de quién es el texto del turno.
          practitionerId: true,
          serviceId: true,
          programId: true,
          sessionId: true,
          guestName: true,
          notes: true,
          title: true,
          description: true,
          // [MB2-ZF2] fila 29: la versión de la fila, para la SEQUENCE (ver abajo).
          createdAt: true,
          updatedAt: true,
          patient: { select: { firstName: true, lastName: true } },
          service: { select: { name: true, discipline: true } },
        },
        orderBy: { scheduledFor: "asc" },
      }),
      tx.membership.findUnique({
        where: { userId_tenantId: { userId: actor.userId, tenantId: actor.tenantId } },
        select: MEMBER_ACCESS_SELECT,
      }),
    ]);
    const patientIds = [...new Set(rows.map((b) => b.patientId).filter((id): id is string => !!id))];
    const access = await bulkPatientAccess(actor, patientIds, tx);
    // BC2 (C-HCR3): +1 sentencia por export (0 sin `clinical.read`), no por fila.
    const scope = await loadClinicalScope(tx, actor, patientIds);
    // Sin membresía → set vacío (AUDIT §5.35: capabilities fallan cerrado) →
    // sin detalle clínico.
    // PL-1 (H-PL1): por miembro: un Titular que no atiende exporta sin detalle clínico.
    const caps = capabilitiesForMembership(membership);
    // Disciplina precargada desde el `select` del servicio (ya filtrado por el
    // turno del tenant): la proyección se ahorra la query de `Service`.
    const planFields = await loadAgendaPlanProjection(
      tx,
      actor,
      rows.map((b) => ({
        id: b.id,
        patientId: b.patientId,
        serviceId: b.serviceId,
        programId: b.programId,
        sessionId: b.sessionId,
        serviceDiscipline: b.service.discipline,
      })),
      caps
    );
    return { rows, caps, access, planFields, scope };
  });
  const clinical = caps.has("clinical.read");

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    // PRODID identifica al generador; ASCII imprimible sin barras para no romper el formato `-//Org//Producto//Idioma`.
    `PRODID:-//${BRAND_NAME.replace(/[^\x20-\x7E]|\//g, "")}//ES//ES`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
  ];
  const stamp = ics(new Date());
  for (const b of rows) {
    const end = new Date(b.scheduledFor.getTime() + b.durationMin * 60_000);
    const who = b.patient ? `${b.patient.firstName} ${b.patient.lastName}` : b.guestName ?? "Reserva";
    // Paciente sin entrada en el mapa = no es del tenant: se trata como basic
    // (mismo default que listBookingsInRange) → todo oculto.
    const fields = bookingFieldAccess({
      clinical,
      access: b.patientId ? access.get(b.patientId) ?? "basic" : "none",
      hasPatient: !!b.patientId,
      // BC2 (C-HCR9): un turno ajeno (sin AUTHOR/CUSTODY de su profesional) sale sin detalle.
      bookingPractitionerVisible: b.patientId ? bookingTextVisible(scope, { patientId: b.patientId, practitionerId: b.practitionerId }) : false,
    });
    const detail = [
      fields.title === "rw" ? b.title : null,
      fields.description === "rw" ? b.description : null,
      fields.notes === "rw" ? b.notes : null,
    ]
      .filter((s): s is string => !!s && s.trim() !== "")
      .join("\n");
    lines.push(
      "BEGIN:VEVENT",
      `UID:${b.id}@kinesoft`,
      // [MB2-ZF2] fila 29 (revisor B1 de W2): la MISMA SEQUENCE que el `.ics` suelto del drawer (C-CAL,
      // `lib/calendar-links.ts`). Los dos comparten el UID; sin SEQUENCE el export valía 0 y el calendario descartaba
      // la agenda exportada como «más vieja» que un turno bajado suelto (que ya traía segundos desde el alta), así que
      // una reprogramación posterior no llegaba por el export. La secuencia del staff es esa (crece con `updatedAt`):
      // no puede volver a un contador chico (PP) sin quedar «más vieja» que lo que ya está guardado.
      `SEQUENCE:${icsSequenceFromVersion(b.createdAt, b.updatedAt)}`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${ics(b.scheduledFor)}`,
      `DTEND:${ics(end)}`,
      `SUMMARY:${escapeIcs([planPrefix(planFields.get(b.id)?.plan ?? null), b.service.name, who].filter(Boolean).join(" · "))}`,
      detail ? `DESCRIPTION:${escapeIcs(detail)}` : "",
      `STATUS:${b.status === "CONFIRMED" ? "CONFIRMED" : "TENTATIVE"}`,
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return lines.filter(Boolean).join("\r\n") + "\r\n";
}

/**
 * «Kine · Sesión 3/10» (contrato S24i, literal del brief: «n/N», no el «n de N»
 * del aria). Legacy sin disciplina → «Plan · Sesión 2/8», como el chip. Lee
 * solo disciplina y contador: el `title` del plan no entra nunca.
 */
function planPrefix(plan: { discipline: Parameters<typeof disciplineShortLabel>[0] | null; ordinal: number; totalLive: number } | null): string | null {
  if (!plan) return null;
  const disc = plan.discipline ? disciplineShortLabel(plan.discipline) : "Plan";
  return `${disc} · Sesión ${plan.ordinal}/${plan.totalLive}`;
}

function ics(d: Date) {
  return d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

function escapeIcs(s: string) {
  // Per RFC 5545: backslash, comma, semicolon must be escaped; newlines
  // become literal "\n". Backslashes must be escaped FIRST so we don't
  // double-escape the ones we add.
  return s
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}
