import "server-only";
import { Prisma } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { whatsappMode } from "@/lib/env";
import { reminderWillSend, type WaReminderWillSend } from "@/lib/whatsapp/logic";
import { resolveWaSender } from "@/lib/whatsapp/sender";
import { getLiveAccountsCached, templateStatusOf, type LiveWaAccounts } from "@/lib/whatsapp/account-internal";
import type { WaConsentStatus, WaMode, WaTemplateKey } from "@/lib/whatsapp/types";

/**
 * GA · WA2-REM (B4, D-WA2-8) · ¿Qué turnos de mañana reciben el recordatorio por WhatsApp de las 18:00?
 *
 * Lo preguntan dos lados que NO pueden discrepar:
 *   - el cron de WhatsApp de las 18:00 (`reminders-internal.ts`), que lo encola;
 *   - la predicción de las 08:00 (`runReminders("24h")` de `patient-push-events-internal.ts`), que con esa respuesta
 *     NO manda el mail ni el push del mismo turno (D-WA2-8: si sale por WhatsApp, no sale mail ni push).
 * Si cada uno tuviera su regla, un turno podría quedarse sin mail («sale por WhatsApp», dijo la predicción) y sin
 * WhatsApp (el cron dijo que no). Por eso los dos leen con `loadReminderCandidates` y deciden con `decideReminder`
 * (remitente con `resolveWaSender` + `reminderWillSend`): una sola fuente.
 *
 * Lo que la predicción no puede ver es lo que cambie entre las 08:00 y las 18:00 (el paciente revoca, el consultorio
 * desconecta). Es el mismo riesgo que ya corría el mail de las 08:00 (el turno se cancela a las 10:00) y se acepta: lo
 * que no se acepta es que las dos reglas difieran con los mismos datos.
 *
 * Costo: las cuentas salen del cache (`getLiveAccountsCached`, 0 sentencias en caliente) y lo demás de UNA sentencia
 * por consultorio (turnos + paciente + estado del consultorio + estado de la plantilla del recordatorio de cada cuenta).
 * Lectura por `prismaService` con `tenantId` a mano (cron: sin Actor ni RLS). No lee PHI más allá del teléfono y el
 * consentimiento, que es lo que decide.
 */

const REMINDER_KEY: WaTemplateKey = "BOOKING_REMINDER";

/** Una fila de turno con todo lo que decide el recordatorio (salvo las cuentas, que vienen del cache). */
export type WaReminderCandidate = {
  id: string;
  status: string;
  patientId: string | null;
  practitionerId: string;
  scheduledFor: Date;
  phone: string | null;
  waConsent: WaConsentStatus | null;
  waPhoneE164: string | null;
  tenantStatus: string;
  subscriptionStatus: string;
  /** `accountId → estado` de la plantilla del recordatorio de cada cuenta del consultorio (null si no hay ninguna). */
  templates: Record<string, string> | null;
};

export type WaReminderCandidateFilter =
  | { ids: readonly string[] }
  | { window: { from: Date; to: Date }; limit: number };

/**
 * La sentencia del consultorio. Con `ids` (predicción): esos turnos, sin mirar el estado (lo decide `eligibility`).
 * Con `window` (cron): los CONFIRMED de la ventana con consentimiento GRANTED y número anclado; ese filtro es solo para
 * no traer filas de más, la decisión sigue siendo de `reminderWillSend`.
 */
export async function loadReminderCandidates(tenantId: string, f: WaReminderCandidateFilter): Promise<WaReminderCandidate[]> {
  const where =
    "ids" in f
      ? Prisma.sql`AND b."id" = ANY(${[...f.ids]}::text[])`
      : Prisma.sql`AND b."status" = 'CONFIRMED'
          AND b."scheduledFor" >= ${f.window.from} AND b."scheduledFor" < ${f.window.to}
          AND p."waConsent" = 'GRANTED' AND p."waPhoneE164" IS NOT NULL`;
  const limit = "ids" in f ? Prisma.empty : Prisma.sql`LIMIT ${f.limit}`;
  return prismaService.$queryRaw<WaReminderCandidate[]>`
    SELECT b."id", b."status"::text AS "status", b."patientId", b."practitionerId", b."scheduledFor",
           p."phone", p."waConsent"::text AS "waConsent", p."waPhoneE164",
           t."status"::text AS "tenantStatus", t."subscriptionStatus"::text AS "subscriptionStatus",
           (SELECT json_object_agg(tp."accountId", tp."status"::text)
              FROM "WhatsAppTemplate" tp
             WHERE tp."tenantId" = ${tenantId} AND tp."key"::text = ${REMINDER_KEY}) AS "templates"
      FROM "Booking" b
      JOIN "Tenant" t ON t."id" = b."tenantId"
      JOIN "Patient" p ON p."id" = b."patientId" AND p."tenantId" = b."tenantId"
     WHERE b."tenantId" = ${tenantId}
       ${where}
     ORDER BY b."scheduledFor" ASC, b."id" ASC
     ${limit}`;
}

/**
 * La decisión de UN turno (C-WA2-1 + B4): remitente por `resolveWaSender` (consultorio → profesional del turno), y
 * llaves y plantilla de ESA cuenta por `reminderWillSend` (sin segunda caída: el consultorio ACTIVE con el
 * recordatorio apagado no cae al número del profesional).
 */
export function decideReminder(row: WaReminderCandidate, accounts: LiveWaAccounts, mode: WaMode, now: Date): WaReminderWillSend {
  const sender = resolveWaSender({
    mode,
    clinic: accounts.clinic,
    practitioner: accounts.byPractitioner[row.practitionerId] ?? null,
  });
  const raw = sender ? row.templates?.[sender.account.id] : undefined;
  return reminderWillSend({
    sender,
    template: raw === undefined ? null : templateStatusOf(raw),
    tenant: { status: row.tenantStatus, subscriptionStatus: row.subscriptionStatus },
    booking: { status: row.status, patientId: row.patientId, scheduledFor: row.scheduledFor },
    patient: row.patientId ? { phone: row.phone, waConsent: row.waConsent, waPhoneE164: row.waPhoneE164 } : null,
    now,
  });
}

/**
 * B4 · Los turnos de `rows` (de un mismo consultorio) que recibirán el recordatorio por WhatsApp. Con el canal apagado,
 * conjunto vacío sin una sentencia (el caller igual ni importa este módulo con `off`). `now` = el de la corrida.
 */
export async function waReminderCoverage(tenantId: string, rows: ReadonlyArray<{ id: string }>, now: Date = new Date()): Promise<Set<string>> {
  const out = new Set<string>();
  const mode = whatsappMode();
  if (mode === "off" || !tenantId || rows.length === 0) return out;
  const accounts = await getLiveAccountsCached(tenantId);
  // Sin ninguna cuenta viva no hay remitente posible: ni la sentencia.
  if (!accounts.clinic && Object.keys(accounts.byPractitioner).length === 0) return out;
  const candidates = await loadReminderCandidates(tenantId, { ids: rows.map((r) => r.id) });
  for (const c of candidates) if (decideReminder(c, accounts, mode, now).ok) out.add(c.id);
  return out;
}
