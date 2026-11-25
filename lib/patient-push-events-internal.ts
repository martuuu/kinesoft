import "server-only";
/**
 * [PP · PUSH] Avisos al PACIENTE (plan §33 §5.1 «Push al paciente», D-PP-16, D-PP-17, G2; ADR-039 reusado).
 *
 * Entradas (todas nunca tiran; las del cron devuelven conteos para el log `cron.done`):
 *   • `runPatientReminders24h(now)`: etapa del cron diario (`/api/cron/daily`, 08:00 AR) → turnos de MAÑANA.
 *   • `runPatientDayReminders(now)`: el cron horario (`/api/cron/hourly`, GitHub Actions, D-PP-26) → turnos de HOY, en
 *     los consultorios cuya `Tenant.patientDayReminderHour` ya llegó (PP-W3F2: `≤` la hora AR; una corrida atrasada o
 *     salteada se recupera en la siguiente y la marca por turno evita el doble aviso).
 *   • `notifyPatientsOfClinicBookingChanges(tenantId, refs, by)`: turno movido o cancelado POR EL CONSULTORIO (paso 5
 *     de `afterBookingsCommitted`, handoff H-PUSH-1). Lo que hace el propio paciente desde el portal no le avisa a él.
 *   • `notifyPatientDocumentShared({ tenantId, documentId })`: documento compartido (handoff H-PUSH-2).
 *   • `notifyPatientPaymentCredited({ tenantId, chargeId })`: pago acreditado (handoff H-PUSH-3).
 *
 * Canal (G2): push si la persona tiene un dispositivo; si no (o si el push no llegó a ningún dispositivo), mail con
 * `buildPatientBookingMail` (K-MAIL). Documento y pago son SOLO push: el documento ya tiene su mail propio (FC-2d, el
 * staff elige el canal al compartir) y el pago tiene el comprobante de Mercado Pago; un mail más sería ruido.
 *
 * Contratos:
 *   • Payload sin PHI (§5.1): consultorio + fecha y hora; lo arma `patientPushPayload` (puro), que ni recibe servicio,
 *     profesional, plan, documento ni montos.
 *   • D-PP-16: un aviso por persona + evento (+ día en los recordatorios). Dos turnos de mañana = UN push «tenés 2
 *     turnos»; el mail sí sale por turno (cada uno con su link de gestión).
 *   • Idempotencia del cron con las marcas de M27 (`Booking.patientDayReminderSentAt` / `patientReminder24hSentAt`):
 *     se RESERVA antes de mandar con un UPDATE condicional (`… IS NULL OR <marca vieja>` → RETURNING), así dos
 *     corridas simultáneas (reintento de GitHub, disparo a mano) no mandan las dos: la segunda espera el commit de la
 *     primera y no ve filas. PP-W3F5 (M3 del revisor de W3): lo reservado que NO salió (mail fallido después de los
 *     reintentos, o cortado por el presupuesto) se des-reserva al final (`… = NULL WHERE <marca> = <now de ESTA
 *     corrida>`) y la próxima corrida lo vuelve a tomar. Lo que no tiene canal (sin email válido, entorno que no manda)
 *     NO se des-reserva: no va a salir nunca y se re-escanearía en cada corrida.
 *   • Mails (PP-W3F4): de a 2 en paralelo (el límite por defecto de Resend es 2 por segundo) y, ante un 429, se
 *     reintenta respetando `Retry-After` mientras quede presupuesto. Vale para el cron y para el paso 5.
 *   • Las marcas se escriben por SQL crudo SIN mover `updatedAt` (H-MIG de M27, como las respuestas de WhatsApp de
 *     M15): el `@updatedAt` de Prisma daría «stale» a la Secretaria que tiene el drawer abierto.
 *   • PP-W3F9 (B1): toda fecha que entra a un SQL crudo va como `(<iso>::timestamptz AT TIME ZONE 'UTC')`, como el resto
 *     del repo: las columnas son `timestamp` sin zona escritas en UTC, y un `Date` pelado se convierte con la zona de la
 *     sesión de Postgres (si no es UTC, la ventana, la reserva y la marca se corren de horas).
 *   • Canal service (`prismaService`, BYPASSRLS): no hay Actor (cron, webhook, después del commit); `tenantId` a mano en
 *     cada WHERE y JOIN. Logs solo con ids y conteos: ni emails, ni endpoints, ni tokens, ni nombres.
 */
import { Prisma } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { env, whatsappMode } from "@/lib/env";
import { logger } from "@/lib/logger";
import { sendEmail } from "@/lib/email";
import "@/lib/email/log";
import {
  buildPatientBookingMail,
  type PatientBookingMailDto,
  type PatientBookingMailEvent,
} from "@/lib/booking-patient-notify-internal";
import { bookingManageLinkPath, signBookingIcsToken, signBookingManageToken } from "@/lib/booking-manage-token";
import { clinicBookingWizard } from "@/lib/portal-paths";
import { portalClinicLogoUrl } from "@/lib/portal-identity-internal";
import { clinicPwaBrandOf, clinicPwaIconUrl, clinicPwaIconVersion } from "@/lib/portal-pwa";
import { isSiteSlugShape } from "@/lib/clinic-site-logic";
import { RESERVED_SLUGS } from "@/lib/onboarding-logic";
import { publicSurfacesOpenFor } from "@/lib/public-booking-internal";
import { TENANT_ACCESS_SELECT } from "@/lib/tenant-access";
import { toArMobileE164 } from "@/lib/phone-e164";
import { publicClinicPhone } from "@/lib/public-insured-contact";
import { publicPractitionerName } from "@/lib/display-name";
import type { BookingChangeRef } from "@/lib/booking-events-internal";
import type { BookingChangeBy } from "@/lib/push-events-logic";
import {
  patientChangeCandidates,
  isDayReminderHourNow,
  arHourOf,
  nextDayWindowAR,
  patientNotificationPrefs,
  patientPushDedupeKey,
  patientPushPayload,
  REMINDER_24H_MARK_MAX_LEAD_MS,
  sameDayWindowAR,
  type PatientPushEvent,
} from "@/lib/patient-push-logic";
import { sendPushToUser, usersWithPushDevices } from "@/lib/web-push-internal";

// ── Constantes ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Techo de turnos por corrida de recordatorios (hoy son decenas por día; con más, el resto queda `truncated`). */
export const PATIENT_REMINDER_SCAN_LIMIT = 1000;
/** Push en paralelo dentro del cron: los push services toleran esto sin 429, y acota el tiempo total. */
const SEND_CONCURRENCY = 5;
/**
 * PP-W3F4 (M3 del revisor de W3): mails en paralelo. Resend limita a 2 pedidos por segundo por defecto; con 5 en
 * paralelo los 429 se comían los avisos de respaldo (sin reintento y con la marca ya puesta: no salían nunca).
 */
const MAIL_CONCURRENCY = 2;
/** Intentos por mail ante un 429 (el primero + 2 reintentos), siempre dentro del presupuesto de la corrida. */
const MAIL_MAX_ATTEMPTS = 3;
/** Espera mínima entre reintentos (un `Retry-After: 0` no es «ya»); sin header, 1 s (la ventana de Resend). */
const MAIL_RETRY_MIN_MS = 250;
const MAIL_RETRY_DEFAULT_MS = 1000;
/** Presupuesto de la etapa de 24 h dentro del cron diario (45 s en total; los cobros se llevan 30). */
export const PATIENT_REMINDER_DAILY_BUDGET_MS = 10_000;
/** Presupuesto del cron horario (función de 60 s en Vercel Hobby; solo corre esto). */
export const PATIENT_REMINDER_HOURLY_BUDGET_MS = 45_000;
/** Tope de los avisos que corren DESPUÉS de una acción del staff (el caller los espera; Vercel congela al responder). */
export const PATIENT_EVENTS_TIMEOUT_MS = 3000;
/** Tope de un mail o un push dentro de los avisos del staff (deja margen dentro de los 3 s). */
const EVENT_SEND_TIMEOUT_MS = 2500;

// ── Lectura de turnos (una sentencia por lote) ───────────────────────────────────────────────────────────────────

/** Lo que se lee del turno: la allow-list del mail (C-PP6) + lo que decide canal y audiencia. Nada clínico. */
type BookingNotifyRow = {
  id: string;
  tenantId: string;
  patientId: string;
  scheduledFor: Date;
  durationMin: number;
  status: string;
  idempotencyKey: string;
  firstName: string | null;
  patientEmail: string | null;
  userId: string | null;
  accountEmail: string | null;
  /** Cuenta del portal usable (C-PP1): existe, no deshabilitada, no superadmin, sin Membership en ningún consultorio. */
  accountOk: boolean;
  notificationPrefs: unknown;
  practitionerFullName: string | null;
  locationName: string | null;
  locationAddress: string | null;
  locationCity: string | null;
};

const ROW_SELECT = Prisma.sql`
  SELECT b."id", b."tenantId", b."patientId", b."scheduledFor", b."durationMin", b."status"::text AS "status",
         b."idempotencyKey",
         p."firstName", p."email" AS "patientEmail", p."userId",
         u."email" AS "accountEmail",
         (u."id" IS NOT NULL AND u."disabledAt" IS NULL AND NOT u."isPlatformAdmin"
            AND NOT EXISTS (SELECT 1 FROM "Membership" m WHERE m."userId" = u."id")) AS "accountOk",
         up."notificationPrefs",
         pu."fullName" AS "practitionerFullName",
         l."name" AS "locationName", l."address" AS "locationAddress", l."city" AS "locationCity"
    FROM "Booking" b
    JOIN "Patient" p ON p."id" = b."patientId" AND p."tenantId" = b."tenantId"
    JOIN "Practitioner" pr ON pr."id" = b."practitionerId" AND pr."tenantId" = b."tenantId"
    LEFT JOIN "UserProfile" pu ON pu."id" = pr."userId"
    LEFT JOIN "Location" l ON l."id" = b."locationId" AND l."tenantId" = b."tenantId"
    LEFT JOIN "UserProfile" u ON u."id" = p."userId"
    LEFT JOIN "UserPreferences" up ON up."userId" = p."userId"`;

// ── Marca del consultorio ────────────────────────────────────────────────────────────────────────────────────────

const BRAND_SELECT = {
  id: true,
  name: true,
  slug: true,
  palette: true,
  logoStorageKey: true,
  logoUpdatedAt: true,
  whatsapp: true,
  phone: true,
  publicEmail: true,
  patientDayReminderHour: true,
  ...TENANT_ACCESS_SELECT,
} satisfies Prisma.TenantSelect;
type BrandRow = Prisma.TenantGetPayload<{ select: typeof BRAND_SELECT }>;

/**
 * `logoPath` = el logo del consultorio para los MAILS (absoluto con `appBase`). `iconPath` = el ícono del PUSH (H-PWA-4):
 * el de la app del consultorio (`/portal/c/<slug>/icons/icon-192.png?v=…`, cuadrado y con las iniciales si no hay
 * logo, el mismo que ve el paciente en su pantalla de inicio) solo para un consultorio ACTIVO con slug servible (misma
 * regla que `loadClinicPwaBrand`: si no, la ruta da 404 y el SW cae a su ícono). Path del mismo origen, con la versión
 * vigente (sin el 308 de la ruta sin `?v`).
 */
type Brand = { tenantId: string; name: string; slug: string; logoPath: string | null; iconPath: string | null; row: BrandRow };

function brandOf(t: BrandRow, now: Date): Brand {
  const active = isSiteSlugShape(t.slug) && !RESERVED_SLUGS.has(t.slug) && publicSurfacesOpenFor(t, now);
  const iconPath = active
    ? clinicPwaIconUrl(t.slug, "icon-192.png", clinicPwaIconVersion(clinicPwaBrandOf(t)))
    : null;
  return { tenantId: t.id, name: t.name, slug: t.slug, logoPath: portalClinicLogoUrl(t, now), iconPath, row: t };
}

function appBase(): string {
  return env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
}

function errName(err: unknown): string {
  return err instanceof Error ? err.name : "unknown";
}

/** DTO del mail (K-MAIL, allow-list de C-PP6). Mismo armado que RSC (`sendRescheduledMail`); unificarlos es PP-Z (106). */
function mailDtoOf(r: BookingNotifyRow, b: Brand): PatientBookingMailDto {
  const appUrl = appBase();
  const address = [r.locationAddress, r.locationCity].filter((x) => x && x.trim()).join(", ") || null;
  return {
    tenantId: r.tenantId,
    bookingId: r.id,
    // La cuenta del portal primero (el buzón con el que entra); si no es usable (C-PP1), el de la ficha.
    to: (r.accountOk ? r.accountEmail : null) ?? r.patientEmail,
    patientFirstName: r.firstName,
    clinic: {
      name: b.name,
      logoUrl: b.logoPath ? `${appUrl}${b.logoPath}` : null,
      palette: b.row.palette,
      whatsappE164: toArMobileE164(b.row.whatsapp),
      phone: publicClinicPhone(b.row.phone),
      replyTo: b.row.publicEmail,
    },
    practitionerName: publicPractitionerName(r.practitionerFullName),
    scheduledFor: r.scheduledFor,
    durationMin: r.durationMin,
    location: r.locationName || address ? { name: r.locationName, address } : null,
  };
}

/** Link de gestión con un token FRESCO del horario actual (o `null` si no se puede firmar: el mail sale sin botón). */
function manageUrlOf(r: BookingNotifyRow): string | null {
  try {
    const token = signBookingManageToken({ bookingId: r.id, patientId: r.patientId, tenantId: r.tenantId, scheduledFor: r.scheduledFor });
    return `${appBase()}${bookingManageLinkPath(r.id, token)}`;
  } catch {
    return null;
  }
}

function icsTokenOf(r: BookingNotifyRow): string | null {
  try {
    return signBookingIcsToken({ bookingId: r.id, patientId: r.patientId, tenantId: r.tenantId, scheduledFor: r.scheduledFor });
  } catch {
    return null;
  }
}

function bookAgainUrlOf(b: Brand): string | null {
  try {
    return `${appBase()}${clinicBookingWizard(b.slug)}`;
  } catch {
    return null;
  }
}

type MailOutcome = "sent" | "failed" | "skipped" | "no-recipient";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Manda un mail del paciente. PP-W3F4 (M3): ante un 429 de Resend (`rate_limited`) espera lo que pide `Retry-After`
 * (con piso y default) y reintenta, hasta `MAIL_MAX_ATTEMPTS` y solo si la espera entra en `deadlineAtMs`; si no, vuelve
 * `failed` (el cron lo des-reserva). Cualquier otra falla no se reintenta acá: no es pasajera (o la reintenta la próxima
 * corrida). Nunca tira.
 */
async function sendMail(dto: PatientBookingMailDto, event: PatientBookingMailEvent, deadlineAtMs: number): Promise<MailOutcome> {
  try {
    const mail = buildPatientBookingMail(dto, event, { appUrl: appBase() });
    if (!mail) return "no-recipient";
    for (let attempt = 1; ; attempt++) {
      const r = await sendEmail(mail);
      if (r.ok) return "sent";
      if (r.skipped) return "skipped";
      if (r.reason !== "rate_limited" || attempt >= MAIL_MAX_ATTEMPTS) return "failed";
      const waitMs = Math.max(MAIL_RETRY_MIN_MS, typeof r.retryAfterSec === "number" ? r.retryAfterSec * 1000 : MAIL_RETRY_DEFAULT_MS);
      if (Date.now() + waitMs >= deadlineAtMs) return "failed";
      await sleep(waitMs);
    }
  } catch {
    return "failed";
  }
}

/** Corre `fn` sobre `items` con `limit` en paralelo y corta de lanzar nuevos al pasar `deadlineAtMs`. */
async function pool<T>(items: readonly T[], limit: number, deadlineAtMs: number, fn: (item: T) => Promise<void>): Promise<boolean> {
  let i = 0;
  let truncated = false;
  const worker = async () => {
    while (i < items.length) {
      if (Date.now() >= deadlineAtMs) {
        truncated = true;
        return;
      }
      const item = items[i++]!;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return truncated;
}

// ── Recordatorios (cron) ─────────────────────────────────────────────────────────────────────────────────────────

export type PatientReminderKind = "24h" | "same_day";

export type PatientReminderRunResult = {
  kind: PatientReminderKind;
  /** Hora AR de la corrida (solo el horario la usa para elegir consultorios). */
  arHour: number;
  tenants: number;
  scanned: number;
  /** El paciente lo apagó en Ajustes (solo el mismo día). No se reserva ni se manda. */
  optedOut: number;
  /** Reservados por ESTA corrida (los demás ya tenían la marca: otra corrida los tomó). */
  claimed: number;
  pushes: number;
  pushedBookings: number;
  mails: number;
  /** Reservado pero sin canal: sin push y sin email válido (o el entorno no manda mails), o el mail falló. */
  notSent: number;
  /** PP-W3F5 (M3): reservados que no salieron (mail fallido o cortado por el presupuesto) y se des-reservaron. */
  unreserved: number;
  /**
   * GA WA2-REM (D-WA2-8): turnos del de 24 h que reciben el recordatorio por WhatsApp a las 18:00 y por eso no se
   * reservan ni se mandan por acá. Siempre 0 en el del mismo día y con `WHATSAPP_MODE=off`.
   */
  waCovered: number;
  errors: number;
  truncated: boolean;
};

function emptyResult(kind: PatientReminderKind, now: Date): PatientReminderRunResult {
  return {
    kind,
    arHour: arHourOf(now),
    tenants: 0,
    scanned: 0,
    optedOut: 0,
    claimed: 0,
    pushes: 0,
    pushedBookings: 0,
    mails: 0,
    notSent: 0,
    unreserved: 0,
    waCovered: 0,
    errors: 0,
    truncated: false,
  };
}

const MARK_COLUMN: Record<PatientReminderKind, Prisma.Sql> = {
  "24h": Prisma.raw(`"patientReminder24hSentAt"`),
  same_day: Prisma.raw(`"patientDayReminderSentAt"`),
};

/** PP-W3F9 (B1): un instante como `timestamp` UTC, la forma del repo para comparar y escribir columnas sin zona. */
function utcSql(d: Date): Prisma.Sql {
  return Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

/** La constante pura como literal SQL (es nuestra, entera; no entra nada de afuera). */
const MARK_24H_LEAD_SQL = Prisma.raw(`interval '${Math.round(REMINDER_24H_MARK_MAX_LEAD_MS / 1000)} seconds'`);

/**
 * «Todavía no avisado para ESTE horario» (H-RSC-2 (b), ver `reminderMarkIsCurrent`): la marca vacía o de otro horario.
 * Mismo criterio en la lectura y en la reserva.
 */
function notYetSentSql(kind: PatientReminderKind, dayStart: Date): Prisma.Sql {
  const col = MARK_COLUMN[kind];
  return kind === "same_day"
    ? Prisma.sql`(b.${col} IS NULL OR b.${col} < ${utcSql(dayStart)})`
    : Prisma.sql`(b.${col} IS NULL OR b.${col} < b."scheduledFor" - ${MARK_24H_LEAD_SQL})`;
}

/**
 * Reserva (claim) de los turnos de UN consultorio para este aviso: UPDATE condicional con RETURNING. La marca es
 * `now` de la corrida (no `now()` de la base): la lectura y el «¿ya se mandó hoy?» miran el mismo reloj. SQL crudo:
 * NO mueve `updatedAt` (H-MIG). Repite status, ventana y «no avisado» en el WHERE: si entre la lectura y la reserva
 * el turno se canceló o se movió, no se reserva.
 */
async function claim(
  kind: PatientReminderKind,
  tenantId: string,
  ids: readonly string[],
  win: { from: Date; to: Date; dayStart: Date },
  now: Date,
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const col = MARK_COLUMN[kind];
  const rows = await prismaService.$queryRaw<Array<{ id: string }>>`
    UPDATE "Booking" b SET ${col} = ${utcSql(now)}
     WHERE b."tenantId" = ${tenantId}
       AND b."id" = ANY(${[...ids]}::text[])
       AND b."status" = 'CONFIRMED'
       AND b."scheduledFor" >= ${utcSql(win.from)} AND b."scheduledFor" < ${utcSql(win.to)}
       AND ${notYetSentSql(kind, win.dayStart)}
    RETURNING b."id"`;
  return new Set(rows.map((r) => r.id));
}

/**
 * PP-W3F5 (M3): devuelve a «no avisado» lo que ESTA corrida reservó y no salió. Solo si la marca sigue siendo la suya
 * (`= now` de la corrida): si otra corrida o el staff la cambió en el medio (H-RSC-2 la limpia al reprogramar), no se
 * toca. SQL crudo: no mueve `updatedAt`. Una sentencia por consultorio (`tenantId` a mano).
 */
async function unclaim(kind: PatientReminderKind, tenantId: string, ids: readonly string[], now: Date): Promise<number> {
  if (ids.length === 0) return 0;
  const col = MARK_COLUMN[kind];
  return prismaService.$executeRaw`
    UPDATE "Booking" b SET ${col} = NULL
     WHERE b."tenantId" = ${tenantId}
       AND b."id" = ANY(${[...ids]}::text[])
       AND b.${col} = ${utcSql(now)}`;
}

async function loadReminderRows(
  kind: PatientReminderKind,
  win: { from: Date; to: Date; dayStart: Date },
  tenantIds: readonly string[] | null,
): Promise<BookingNotifyRow[]> {
  const tenantFilter = tenantIds ? Prisma.sql`AND b."tenantId" = ANY(${[...tenantIds]}::text[])` : Prisma.empty;
  return prismaService.$queryRaw<BookingNotifyRow[]>`
    ${ROW_SELECT}
    JOIN "Tenant" t ON t."id" = b."tenantId"
   WHERE b."status" = 'CONFIRMED'
     AND b."scheduledFor" >= ${utcSql(win.from)} AND b."scheduledFor" < ${utcSql(win.to)}
     AND p."archivedAt" IS NULL
     AND t."status" = 'ACTIVE'
     ${tenantFilter}
     -- Audiencia digital (isDigitalAudience): cuenta del portal vinculada o turno sacado en el turnero.
     AND (p."userId" IS NOT NULL OR b."idempotencyKey" LIKE 'pub:%')
     AND ${notYetSentSql(kind, win.dayStart)}
   ORDER BY b."tenantId" ASC, b."scheduledFor" ASC, b."id" ASC
   LIMIT ${PATIENT_REMINDER_SCAN_LIMIT}`;
}

/**
 * Núcleo común de los dos recordatorios. `brands` = consultorios habilitados (abiertos y, en el horario, con la hora
 * que coincide). Lectura → filtro de preferencias → reserva por consultorio → push agrupado (D-PP-16) → mail de lo que
 * no salió por push.
 */
async function runReminders(
  kind: PatientReminderKind,
  now: Date,
  win: { from: Date; to: Date; dayStart: Date },
  brands: Map<string, Brand> | null,
  deadlineAtMs: number,
): Promise<PatientReminderRunResult> {
  const out = emptyResult(kind, now);
  const rows = await loadReminderRows(kind, win, brands ? [...brands.keys()] : null);
  out.scanned = rows.length;
  if (rows.length >= PATIENT_REMINDER_SCAN_LIMIT) {
    out.truncated = true;
    logger.warn("patient_push.reminders_capped", { kind, limit: PATIENT_REMINDER_SCAN_LIMIT });
  }
  if (rows.length === 0) {
    out.tenants = brands?.size ?? 0;
    return out;
  }

  // 24 h: los consultorios salen de los turnos (una lectura más) y se descartan los cerrados (suspendido, de baja).
  let byTenant = brands;
  if (!byTenant) {
    const ids = [...new Set(rows.map((r) => r.tenantId))];
    const ts = await prismaService.tenant.findMany({ where: { id: { in: ids } }, select: BRAND_SELECT });
    byTenant = new Map(ts.filter((t) => publicSurfacesOpenFor(t, now)).map((t) => [t.id, brandOf(t, now)]));
  }
  out.tenants = byTenant.size;

  // G2: el paciente apagó el aviso del mismo día → ni push ni mail (y sin reservar: no se mandó nada).
  const eligible: BookingNotifyRow[] = [];
  for (const r of rows) {
    if (!byTenant.has(r.tenantId)) continue;
    if (kind === "same_day" && r.accountOk && r.userId && !patientNotificationPrefs(r.notificationPrefs).dayReminder) {
      out.optedOut += 1;
      continue;
    }
    eligible.push(r);
  }

  // Reserva por consultorio (`tenantId` a mano en cada UPDATE).
  const claimed: BookingNotifyRow[] = [];
  const groups = new Map<string, BookingNotifyRow[]>();
  for (const r of eligible) {
    const g = groups.get(r.tenantId);
    if (g) g.push(r);
    else groups.set(r.tenantId, [r]);
  }
  // GA WA2-REM (B4, D-WA2-8): el turno que a las 18:00 recibe el recordatorio por WhatsApp no recibe además el mail ni
  // el push de las 08:00 (tres avisos del mismo turno es ruido, y el de WhatsApp es el que trae los botones). La
  // predicción es la MISMA decisión del cron de WhatsApp (`waReminderCoverage` → `reminderWillSend`): si difirieran, un
  // turno podría quedarse sin ninguno. Los cubiertos NO se reservan: si a las 18:00 algo cambió, la marca sigue libre.
  // `import()` dinámico y solo con el canal prendido: con `off` (prod hoy) el módulo ni se carga y la etapa no suma
  // una sentencia. Si la predicción falla, el consultorio sigue por mail/push (mejor un aviso de más que ninguno).
  const waCoverage =
    kind === "24h" && whatsappMode() !== "off" ? (await import("@/lib/whatsapp/coverage-internal")).waReminderCoverage : null;
  for (const [tenantId, all] of groups) {
    if (Date.now() >= deadlineAtMs) {
      out.truncated = true;
      break;
    }
    let list = all;
    if (waCoverage) {
      try {
        const covered = await waCoverage(tenantId, all, now);
        if (covered.size > 0) {
          list = all.filter((r) => !covered.has(r.id));
          out.waCovered += all.length - list.length;
        }
      } catch (err) {
        out.errors += 1;
        logger.warn("patient_push.wa_coverage_failed", { kind, tenantId, error: errName(err) });
      }
    }
    if (list.length === 0) continue;
    try {
      const got = await claim(kind, tenantId, list.map((r) => r.id), win, now);
      for (const r of list) if (got.has(r.id)) claimed.push(r);
    } catch (err) {
      out.errors += 1;
      logger.warn("patient_push.claim_failed", { kind, tenantId, error: errName(err) });
    }
  }
  out.claimed = claimed.length;
  if (claimed.length === 0) return out;

  const event: PatientPushEvent = kind === "same_day" ? "same_day" : "reminder_24h";
  const mailEvent = (r: BookingNotifyRow): PatientBookingMailEvent =>
    kind === "same_day" ? { type: "same_day", manageUrl: manageUrlOf(r) } : { type: "reminder_24h", manageUrl: manageUrlOf(r) };

  // Push: una sentencia para saber quién tiene dispositivo; agrupado por persona + evento + día (D-PP-16).
  const withDevice = await usersWithPushDevices(claimed.filter((r) => r.accountOk && r.userId).map((r) => r.userId!));
  const pushGroups = new Map<string, BookingNotifyRow[]>();
  const toMail: BookingNotifyRow[] = [];
  for (const r of claimed) {
    if (r.accountOk && r.userId && withDevice.has(r.userId)) {
      const key = patientPushDedupeKey(r.userId, event, r.scheduledFor);
      const g = pushGroups.get(key);
      if (g) g.push(r);
      else pushGroups.set(key, [r]);
    } else {
      toMail.push(r);
    }
  }

  // PP-W3F5: lo que llegó a un final (push entregado, mail mandado, o sin canal posible). El resto se des-reserva.
  const settled = new Set<string>();
  const pushTruncated = await pool([...pushGroups.values()], SEND_CONCURRENCY, deadlineAtMs, async (list) => {
    const first = list[0]!;
    const brand = byTenant!.get(first.tenantId)!;
    try {
      const payload = patientPushPayload({
        event,
        clinicName: brand.name,
        slug: brand.slug,
        logoPath: brand.iconPath,
        booking: { id: first.id, scheduledFor: first.scheduledFor },
        count: list.length,
      });
      const res = await sendPushToUser(first.userId!, payload);
      if (res.sent > 0) {
        out.pushes += 1;
        out.pushedBookings += list.length;
        for (const r of list) settled.add(r.id);
        return;
      }
    } catch (err) {
      out.errors += 1;
      logger.warn("patient_push.push_failed", { kind, tenantId: first.tenantId, error: errName(err) });
    }
    // El push no llegó a ningún dispositivo (todos vencidos o caídos): cae al mail, turno por turno.
    toMail.push(...list);
  });

  const mailTruncated = await pool(toMail, MAIL_CONCURRENCY, deadlineAtMs, async (r) => {
    const brand = byTenant!.get(r.tenantId)!;
    const res = await sendMail(mailDtoOf(r, brand), mailEvent(r), deadlineAtMs);
    if (res === "sent") out.mails += 1;
    else out.notSent += 1;
    // `failed` es lo único que puede salir en otra corrida; sin destinatario o con el entorno sin mails, no.
    if (res !== "failed") settled.add(r.id);
  });
  out.truncated = out.truncated || pushTruncated || mailTruncated;

  // PP-W3F5: des-reservar lo que no salió (falló o quedó afuera por el presupuesto), por consultorio.
  const pending = new Map<string, string[]>();
  for (const r of claimed) {
    if (settled.has(r.id)) continue;
    const g = pending.get(r.tenantId);
    if (g) g.push(r.id);
    else pending.set(r.tenantId, [r.id]);
  }
  for (const [tenantId, ids] of pending) {
    try {
      out.unreserved += await unclaim(kind, tenantId, ids, now);
    } catch (err) {
      out.errors += 1;
      logger.warn("patient_push.unclaim_failed", { kind, tenantId, error: errName(err) });
    }
  }
  return out;
}

/**
 * G2 · recordatorio de 24 h (etapa del cron diario, 08:00 AR): turnos CONFIRMED de MAÑANA de la audiencia digital,
 * en consultorios abiertos. Idempotente con `patientReminder24hSentAt`.
 */
export async function runPatientReminders24h(now: Date, deadlineAtMs: number = Date.now() + PATIENT_REMINDER_DAILY_BUDGET_MS): Promise<PatientReminderRunResult> {
  const w = nextDayWindowAR(now);
  return runReminders("24h", now, { from: w.from, to: w.to, dayStart: sameDayWindowAR(now).dayStart }, null, deadlineAtMs);
}

/**
 * G2 / D-PP-17 · aviso del mismo día (cron horario): los consultorios cuya `patientDayReminderHour` ya llegó (≤ la hora
 * AR de `now`, PP-W3F2) y abiertos; turnos CONFIRMED de HOY que todavía no empezaron. Idempotente con
 * `patientDayReminderSentAt`: la corrida de las 9 no le vuelve a avisar a quien avisó la de las 8. Sin consultorios
 * con la hora ya llegada: UNA sentencia y listo.
 */
export async function runPatientDayReminders(now: Date, deadlineAtMs: number = Date.now() + PATIENT_REMINDER_HOURLY_BUDGET_MS): Promise<PatientReminderRunResult> {
  const hour = arHourOf(now);
  // Antes de las 6 (el piso del CHECK de M27) ningún consultorio tiene la hora ya llegada: 0 sentencias. Después de
  // las 11 sí puede haber (una corrida atrasada o salteada de un consultorio de las 11 se recupera, PP-W3F2).
  if (hour < 6) return emptyResult("same_day", now);
  const ts = await prismaService.tenant.findMany({
    where: { patientDayReminderHour: { gte: 6, lte: hour }, status: "ACTIVE" },
    select: BRAND_SELECT,
    orderBy: { id: "asc" },
  });
  const brands = new Map(
    ts.filter((t) => isDayReminderHourNow(t.patientDayReminderHour, now) && publicSurfacesOpenFor(t, now)).map((t) => [t.id, brandOf(t, now)]),
  );
  if (brands.size === 0) return emptyResult("same_day", now);
  const w = sameDayWindowAR(now);
  return runReminders("same_day", now, { from: w.from, to: w.to, dayStart: w.dayStart }, brands, deadlineAtMs);
}

/** Lo que corre `/api/cron/hourly` (forma del resultado para `runCronRoute`). */
export async function runHourly(now: Date): Promise<{ dayReminders: PatientReminderRunResult }> {
  return { dayReminders: await runPatientDayReminders(now) };
}

// ── Avisos por evento (después del commit; nunca tiran, con tope de tiempo) ──────────────────────────────────────

export type PatientEventsOutcome = {
  status: "skipped" | "done" | "timeout" | "error";
  pushes: number;
  mails: number;
};

const skipped = (): PatientEventsOutcome => ({ status: "skipped", pushes: 0, mails: 0 });

/** Corre `work` con tope total y sin tirar nunca. `meta` va al log tal cual: solo ids y conteos. */
async function capped(event: string, meta: Record<string, unknown>, work: () => Promise<PatientEventsOutcome>): Promise<PatientEventsOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<PatientEventsOutcome>((resolve) => {
      timer = setTimeout(() => resolve({ status: "timeout", pushes: 0, mails: 0 }), PATIENT_EVENTS_TIMEOUT_MS);
    });
    const r = await Promise.race([work(), timeout]);
    if (r.status !== "skipped") logger.info("patient_push.event", { event, ...meta, ...r });
    return r;
  } catch (err) {
    logger.warn("patient_push.event_failed", { event, ...meta, error: errName(err) });
    return { status: "error", pushes: 0, mails: 0 };
  } finally {
    clearTimeout(timer);
  }
}

async function withSendTimeout<T>(p: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<T>((resolve) => (timer = setTimeout(() => resolve(fallback), EVENT_SEND_TIMEOUT_MS)))]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Turno movido o cancelado por el consultorio (§5.1). Push si la persona tiene dispositivo (uno por persona + evento,
 * D-PP-16: un día bloqueado con 3 turnos del mismo paciente = un aviso «se cancelaron 3 turnos tuyos»); si no, mail
 * «reprogramado/cancelado por el consultorio» (K-MAIL, `by: "clinic"`) a la audiencia digital. 1 lectura + 1 de
 * dispositivos (0 sin VAPID) + los envíos.
 *
 * PP-W3F12 (B4, default del orquestador): `waNoticed` = los turnos a los que el paso 3 (WhatsApp, en paralelo) ya les
 * ENCOLÓ el aviso de este cambio. A esos no se les manda el mail (sería el mismo aviso dos veces por dos canales); el
 * push sí sale (es al celular y no cuesta nada: D-PP-16 lo agrupa). Se espera recién antes de mandar mails, así el push
 * no se demora; el tope de 3 s de `capped` cubre también esa espera.
 */
export async function notifyPatientsOfClinicBookingChanges(
  tenantId: string,
  refs: ReadonlyArray<BookingChangeRef>,
  by: BookingChangeBy | undefined,
  now: Date = new Date(),
  opts?: { waNoticed?: Promise<ReadonlySet<string>> },
): Promise<PatientEventsOutcome> {
  const cands = patientChangeCandidates(refs, by, now);
  if (cands.length === 0) return skipped();
  return capped("booking_change", { tenantId, refs: cands.length }, async () => {
    // PP-W3F6 (M3): presupuesto propio de los envíos, para decidir si un reintento por 429 todavía entra.
    const sendDeadlineAtMs = Date.now() + EVENT_SEND_TIMEOUT_MS;
    const byId = new Map(cands.map((c) => [c.bookingId, c]));
    const [rows, tenant] = await Promise.all([
      prismaService.$queryRaw<BookingNotifyRow[]>`
        ${ROW_SELECT}
         WHERE b."tenantId" = ${tenantId}
           AND b."id" = ANY(${[...byId.keys()]}::text[])
           AND p."archivedAt" IS NULL
           AND (p."userId" IS NOT NULL OR b."idempotencyKey" LIKE 'pub:%')`,
      prismaService.tenant.findUnique({ where: { id: tenantId }, select: BRAND_SELECT }),
    ]);
    if (!tenant || !publicSurfacesOpenFor(tenant, now)) return skipped();
    const brand = brandOf(tenant, now);
    // El estado que dejó el commit tiene que coincidir con lo que dice el ref: un «cancelled» que ya no está
    // cancelado (lo reactivaron en el medio) o un «moved» que no quedó confirmado no se avisa.
    const live = rows.filter((r) => {
      const c = byId.get(r.id);
      if (!c) return false;
      return c.kind === "cancelled" ? r.status === "CANCELLED" : r.status === "CONFIRMED";
    });
    if (live.length === 0) return skipped();

    const withDevice = await usersWithPushDevices(live.filter((r) => r.accountOk && r.userId).map((r) => r.userId!));
    const pushGroups = new Map<string, BookingNotifyRow[]>();
    const toMail: BookingNotifyRow[] = [];
    for (const r of live) {
      const ev: PatientPushEvent = byId.get(r.id)!.kind === "cancelled" ? "booking_cancelled" : "booking_moved";
      if (r.accountOk && r.userId && withDevice.has(r.userId)) {
        const key = patientPushDedupeKey(r.userId, ev, null);
        const g = pushGroups.get(key);
        if (g) g.push(r);
        else pushGroups.set(key, [r]);
      } else {
        toMail.push(r);
      }
    }

    const res: PatientEventsOutcome = { status: "done", pushes: 0, mails: 0 };
    await Promise.all([
      ...[...pushGroups.values()].map(async (list) => {
        const sorted = [...list].sort((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime());
        const first = sorted[0]!;
        const c = byId.get(first.id)!;
        const payload = patientPushPayload({
          event: c.kind === "cancelled" ? "booking_cancelled" : "booking_moved",
          clinicName: brand.name,
          slug: brand.slug,
          logoPath: brand.iconPath,
          booking: { id: first.id, scheduledFor: first.scheduledFor, prevScheduledFor: c.prevScheduledFor },
          count: sorted.length,
        });
        const sent = await withSendTimeout(sendPushToUser(first.userId!, payload, { timeoutMs: EVENT_SEND_TIMEOUT_MS }), { sent: 0, removed: 0, failed: 0 });
        if (sent.sent > 0) res.pushes += 1;
        else toMail.push(...sorted);
      }),
    ]);
    // B4: lo que WhatsApp ya avisó no va por mail. Sin el paso 3 (o si falló) el set llega vacío.
    const waNoticed = toMail.length > 0 && opts?.waNoticed ? await opts.waNoticed.catch(() => new Set<string>()) : null;
    const mailable = waNoticed ? toMail.filter((r) => !waNoticed.has(r.id)) : toMail;
    // PP-W3F6 (M3): de a 2 (el límite de Resend) y con reintento ante 429 dentro del presupuesto; antes iban todos en
    // paralelo y un día bloqueado con varios pacientes perdía los mails del 3.º en adelante.
    await pool(mailable, MAIL_CONCURRENCY, sendDeadlineAtMs, async (r) => {
      const c = byId.get(r.id)!;
      const ev: PatientBookingMailEvent =
        c.kind === "cancelled"
          ? { type: "cancelled", by: "clinic", refund: null, bookAgainUrl: bookAgainUrlOf(brand) }
          : { type: "rescheduled", by: "clinic", previousScheduledFor: c.prevScheduledFor, manageUrl: manageUrlOf(r), icsToken: icsTokenOf(r) };
      const sent = await withSendTimeout(sendMail(mailDtoOf(r, brand), ev, sendDeadlineAtMs), "failed" as const);
      if (sent === "sent") res.mails += 1;
    });
    return res;
  });
}

/** Cuenta del portal de una ficha, usable para push (C-PP1). Una sentencia, `tenantId` a mano. */
async function pushTargetOfPatient(tenantId: string, patientId: string): Promise<string | null> {
  const rows = await prismaService.$queryRaw<Array<{ userId: string }>>`
    SELECT u."id" AS "userId"
      FROM "Patient" p
      JOIN "UserProfile" u ON u."id" = p."userId"
     WHERE p."tenantId" = ${tenantId} AND p."id" = ${patientId} AND p."archivedAt" IS NULL
       AND u."disabledAt" IS NULL AND NOT u."isPlatformAdmin"
       AND NOT EXISTS (SELECT 1 FROM "Membership" m WHERE m."userId" = u."id")`;
  return rows[0]?.userId ?? null;
}

/**
 * Documento compartido (§5.1). SOLO push (el mail lo manda `deliverPatientDocument`, FC-2d): «Tenés un documento nuevo
 * para ver», sin el nombre del documento. Documento revocado entre el commit y el aviso → nada.
 */
export async function notifyPatientDocumentShared(input: { tenantId: string; documentId: string }, now: Date = new Date()): Promise<PatientEventsOutcome> {
  const { tenantId, documentId } = input;
  if (!tenantId || !documentId) return skipped();
  return capped("document_shared", { tenantId, documentId }, async () => {
    const doc = await prismaService.patientDocument.findFirst({
      where: { id: documentId, tenantId, revokedAt: null },
      select: { patientId: true },
    });
    if (!doc) return skipped();
    return pushOnly(tenantId, doc.patientId, now, (brand) =>
      patientPushPayload({ event: "document_shared", clinicName: brand.name, slug: brand.slug, logoPath: brand.iconPath }),
    );
  });
}

/**
 * Pago acreditado (§5.1). SOLO push (Mercado Pago ya le manda el comprobante): «Recibimos tu pago» + fecha y hora del
 * turno si el cobro es de un turno; nunca el monto ni «del plan». El caller lo llama en la transición a PAID (handoff
 * H-PUSH-3); acá se re-chequea que el cobro esté PAID.
 */
export async function notifyPatientPaymentCredited(input: { tenantId: string; chargeId: string }, now: Date = new Date()): Promise<PatientEventsOutcome> {
  const { tenantId, chargeId } = input;
  if (!tenantId || !chargeId) return skipped();
  return capped("payment_credited", { tenantId, chargeId }, async () => {
    const charge = await prismaService.onlineCharge.findFirst({
      where: { id: chargeId, tenantId, status: "PAID" },
      select: { patientId: true, bookingId: true, booking: { select: { id: true, tenantId: true, scheduledFor: true } } },
    });
    if (!charge) return skipped();
    // Defensa en profundidad sobre BYPASSRLS: el turno tiene que ser de este consultorio.
    const bk = charge.booking && charge.booking.tenantId === tenantId ? charge.booking : null;
    return pushOnly(tenantId, charge.patientId, now, (brand) =>
      patientPushPayload({
        event: "payment_credited",
        clinicName: brand.name,
        slug: brand.slug,
        logoPath: brand.iconPath,
        booking: bk ? { id: bk.id, scheduledFor: bk.scheduledFor } : null,
      }),
    );
  });
}

async function pushOnly(
  tenantId: string,
  patientId: string,
  now: Date,
  build: (brand: Brand) => ReturnType<typeof patientPushPayload>,
): Promise<PatientEventsOutcome> {
  const [userId, tenant] = await Promise.all([
    pushTargetOfPatient(tenantId, patientId),
    prismaService.tenant.findUnique({ where: { id: tenantId }, select: BRAND_SELECT }),
  ]);
  if (!userId || !tenant || !publicSurfacesOpenFor(tenant, now)) return skipped();
  const devices = await usersWithPushDevices([userId]);
  if (!devices.has(userId)) return skipped();
  const sent = await withSendTimeout(sendPushToUser(userId, build(brandOf(tenant, now)), { timeoutMs: EVENT_SEND_TIMEOUT_MS }), {
    sent: 0,
    removed: 0,
    failed: 0,
  });
  return { status: "done", pushes: sent.sent > 0 ? 1 : 0, mails: 0 };
}
