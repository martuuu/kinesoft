import { runCronRoute } from "@/lib/cron-jobs-internal";
import { runHourly } from "@/lib/patient-push-events-internal";

export const runtime = "nodejs";
// Nunca estático ni cacheado: un cron que responde desde cache no corre el job.
export const dynamic = "force-dynamic";
// Presupuesto de trabajo 45 s (`PATIENT_REMINDER_HOURLY_BUDGET_MS`) dentro del techo de Vercel Hobby (60 s).
export const maxDuration = 60;

/**
 * PP (PUSH, G2 / D-PP-17 / D-PP-26) · `GET /api/cron/hourly`: aviso del mismo día al paciente.
 *
 * Por qué una ruta aparte y no `vercel.json#crons`: en Vercel Hobby los crons corren una vez por día y a hora inexacta
 * (EXTERNAL-CONFIG), y el aviso sale a la hora que eligió cada consultorio (`Tenant.patientDayReminderHour`, 6..11 AR).
 * La dispara cada hora un workflow programado de GitHub Actions (`.github/workflows/cron-hourly.yml`) con
 * `Authorization: Bearer $CRON_SECRET`; la autorización es la MISMA del cron diario (`runCronRoute` →
 * `lib/cron-auth.ts`: comparación en tiempo constante, 401 sin el secreto, 503 si falta en Production, nada corre).
 * Idempotente con `Booking.patientDayReminderSentAt`: un reintento de GitHub o un disparo a mano no duplica avisos.
 */
export function GET(req: Request): Promise<Response> {
  return runCronRoute(req, "hourly", runHourly);
}
