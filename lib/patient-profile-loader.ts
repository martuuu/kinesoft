/**
 * PF2-b (C-PF8) · Loader de `/pacientes/[id]`: una tx para el perfil.
 *
 * Antes (PF-0b): ~12 transacciones por carga. Cada lector (`getPatientCore`, turnos, conteo, EVA, planes, saldos,
 * profesionales, el turno del deep link, el nombre del `generateMetadata`) abría su `runWithRls`, y cada uno volvía a
 * resolver el acceso al paciente (paciente + ajustes + membresía + share) en su propia tx. Con un pool chico se
 * serializaban y una lectura lenta tiraba P2028 al resto (AUDIT `runwithrls-interactive-tx-per-read`).
 *
 * Ahora (presupuesto C-PF8: ≤ 3):
 *  1. `runWithRls(tenantId, tx => loadPatientProfile(actor, tx, input))`: acceso UNA vez, core y todos los slices.
 *  2. `listInsurers` (lib/insurers.ts, de PF2-d): queda con su `unstable_cache` y su tx propia solo en frío.
 *  3. `getPatientClinicalHome` (FC-2b, §24.2 hallazgo 3): la «clinical home» de la HC (resumen + primera página de la
 *     timeline + turnos candidatos del compositor + deep link) en 1 tx propia. Antes era `getPatientClinicalSummary`
 *     y la timeline se pedía desde el cliente después del mount (una 4ª tx y un fetch en cascada). Sigue fuera de la
 *     tx 1 porque `lib/clinical-notes*.ts` no admite `tx` sin tocar AUDIT §5.51-55 (excepción escrita en C-PF8). El
 *     perfil sigue en exactamente 3 tx y pf2-profile-budget fija además el techo de sentencias de esta tx.
 * `generateMetadata` y la página comparten la carga por `cache()` de React (mismo request): el nombre sale del core.
 *
 * Visibilidad: tiene que dar EXACTAMENTE lo mismo que los lectores públicos. El nivel sale de
 * `patientAccessFor(actor, patientId, tx)` y cada slice usa el MISMO cuerpo que su lector público
 * (`lib/patients-profile-internal.ts`, al que delegan los de `lib/patients.ts`). Planes y saldos replican
 * `getPatientPlans` / `getPatientPlanBalances` de `lib/plans-read.ts` (archivo de otra sesión, "use server") con sus
 * mismos helpers de `lib/plans-read-internal.ts`; la paridad la fija tests/integration/pf2-profile-budget.test.ts.
 */
import "server-only";
import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { runWithRls, type DbClient } from "@/lib/rls";
import type { Actor } from "@/lib/session";
import type { Capability } from "@/lib/capabilities";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { modulesFor } from "@/lib/tenant-modules";
import { patientAccessFor, type AccessLevel } from "@/lib/visibility";
import { bookablePractitionerWhere } from "@/lib/practitioner-scope";
import {
  loadPlansInTx,
  mayReadPatientPlans,
  pendingConfirmationSessionIdsInTx,
  projectPatientPlansAndBalances,
} from "@/lib/plans-read-internal";
import { loadClinicalScope } from "@/lib/clinical-visibility-internal";
import type { ClinicalScope } from "@/lib/clinical-visibility-types";
import {
  PatientIdInput,
  PatientPlansInput,
  PLAN_READ_COPY,
  type PatientPlanBalances,
  type PlanDTO,
  type PlanReadResult,
} from "@/lib/plans-read-types";
import { parseProfilePlanParams, type SearchParamsLike } from "@/lib/plans-deeplink";
import {
  patientBillableCountInTx,
  patientBookingsAllInTx,
  patientBookingsSummaryInTx,
  patientCoreInTx,
} from "@/lib/patients-profile-internal";
import type { PatientAdminCore, PatientBasic } from "@/lib/patients-types";
import type { PatientFullCore } from "@/lib/patient-clinical-summary-types";
import { listInsurers } from "@/lib/insurers";
import { getPatientClinicalHome } from "@/lib/clinical-notes-read";
import type { PatientClinicalHome } from "@/lib/clinical-notes-types";
import { publicPractitionerName } from "@/lib/display-name";
import type { PatientShareBooking } from "@/lib/patient-share-types";
import { notLapsedPublicHoldSql } from "@/lib/booking-visibility";

/** Turnos del perfil `admin` (mismo tope que pedía la página: 100). */
export const PROFILE_ADMIN_BOOKINGS = 100;
/** Turnos de Resumen del perfil `full` (mismo tope que pedía la página: 5). */
export const PROFILE_RECENT_BOOKINGS = 5;

/**
 * EV2-3a · deep link `?tab=evoluciones&turno=<bookingId>`: el id se valida con el mismo molde que el resto de los ids
 * de URL y solo se mira con el módulo `evoluciones`. Puro (sin base): lo usan la página y `generateMetadata` para
 * pedir la MISMA carga (misma clave de `cache()`).
 *
 * FC (§24.7, FC-3d): la HC pasa a ser la pestaña inicial, así que `?turno=` también vale SIN `tab` (y con el alias
 * `?tab=hc`). Con OTRA pestaña no: `?tab=planes&nuevo=1&turno=` es «crear plan desde el turno» (lib/plans-deeplink.ts)
 * y no tiene que abrir la ficha. Sin `clinical.read` el deep link igual sale null (gate de `getPatientClinicalHome`);
 * la fila del turno de la tx 1 es la que la ficha `full` ya ve en Turnos.
 */
export function profileNoteBookingId(actor: Actor, searchParams: SearchParamsLike): string | null {
  if (!modulesFor(actor.entitlements).has("evoluciones")) return null;
  const { tab } = parseProfilePlanParams(searchParams);
  const raw =
    searchParams instanceof URLSearchParams
      ? searchParams.get("turno")
      : typeof searchParams.turno === "string"
        ? searchParams.turno
        : null;
  const hcTab = tab === null || tab === "evoluciones" || tab === "hc";
  return hcTab && raw && /^[A-Za-z0-9_-]{1,64}$/.test(raw) ? raw : null;
}

const PRACTITIONER_INCLUDE = { user: { select: { fullName: true, email: true } } } as const;
type PractitionerRow = Prisma.PractitionerGetPayload<{ include: typeof PRACTITIONER_INCLUDE }>;

export type ProfileNoteBookingRow = {
  id: string;
  scheduledFor: Date;
  status: Prisma.BookingGetPayload<object>["status"];
  service: { name: string } | null;
};

export type PatientProfileTx =
  | { access: "none" }
  | { access: "basic"; core: PatientBasic }
  | {
      access: "admin";
      core: PatientAdminCore;
      bookingsPage: Awaited<ReturnType<typeof patientBookingsAllInTx>>;
      /** null = sin módulo `planes` (no se pidió). */
      plans: PlanReadResult<PlanDTO[]> | null;
      balances: PlanReadResult<PatientPlanBalances> | null;
    }
  | {
      access: "full";
      /** BC2 (R22): DATOS + «Mi diagnóstico» de quien mira + los resúmenes por autor que el resolver deja ver. */
      core: PatientFullCore;
      plans: PlanReadResult<PlanDTO[]> | null;
      balances: PlanReadResult<PatientPlanBalances> | null;
      recentBookings: Awaited<ReturnType<typeof patientBookingsSummaryInTx>>;
      /**
       * CF3 (D-CF3-8, SH-S): el próximo turno REAL (futuro, no cancelado ni ausente), para el recordatorio del menú
       * del teléfono. `recentBookings` no sirve: son los 5 más lejanos (`scheduledFor desc`), con turnos a meses el
       * próximo no está. Forma mínima, sin título ni notas (ver `PatientShareBooking`).
       */
      nextBooking: PatientShareBooking | null;
      billableCount: number;
      practitioners: PractitionerRow[];
      noteBookingRow: ProfileNoteBookingRow | null;
    };

/**
 * La carga del perfil dentro del `tx` que abre el que llama (C-PF8). Sin `runWithRls` propio. Las sentencias corren
 * en serie (una conexión): primero el acceso y el core (cortan temprano: "none" no lee nada más, `basic` nada más que
 * su proyección), después los slices del nivel.
 */
export async function loadPatientProfile(
  actor: Actor,
  tx: DbClient,
  input: { patientId: string; noteBookingId: string | null }
): Promise<PatientProfileTx> {
  const { patientId } = input;
  const access = await patientAccessFor(actor, patientId, tx);
  // BC2 · R-PAT (C-HCR3): el scope del resolver UNA vez por carga, solo con `full` (DATOS): lo usan el core («Mi
  // diagnóstico» y los resúmenes por autor), el texto de los turnos (C-HCR9) y las notas de los planes (C-HCR6). +1
  // sentencia en el perfil `full`; `admin` y `basic` no la gastan (nunca ven HC).
  const scope = access === "full" ? await loadClinicalScope(tx, actor, [patientId]) : null;
  const core = await patientCoreInTx(tx, actor, patientId, access, scope);
  if (!core) return { access: "none" };
  if (core.access === "basic") return { access: "basic", core };

  const modules = modulesFor(actor.entitlements);
  const plansEnabled = modules.has("planes");
  const caps = await memberCapabilitiesForActor(actor);

  // P0-S07v · nivel `admin` (PD-13): turnos (con estado de cobro) y, con el módulo `planes`, planes en su proyección
  // `admin` (sin título ni notas, S14) y saldos, para agrupar Turnos por plan (H1 de S22f). Ningún slice clínico.
  if (core.access === "admin") {
    const bookingsPage = await patientBookingsAllInTx(tx, actor, patientId, access, PROFILE_ADMIN_BOOKINGS);
    const pb = plansEnabled ? await patientPlansAndBalancesInTx(tx, actor, caps, patientId, access, null) : null;
    return { access: "admin", core, bookingsPage, plans: pb?.plans ?? null, balances: pb?.balances ?? null };
  }

  const pb = plansEnabled ? await patientPlansAndBalancesInTx(tx, actor, caps, patientId, access, scope) : null;
  const recentBookings = await patientBookingsSummaryInTx(tx, actor, patientId, access, PROFILE_RECENT_BOOKINGS, scope);
  // CF3 (SH-S): +1 sentencia en el perfil `full` (una sola: servicio, profesional y sede van en el JOIN). Presupuesto
  // pf2-profile: techo 37 → 38, el máximo que permitía el brief. `admin` ya trae `nextBookingAt` y sus 100 turnos.
  const [nextBooking = null] = await patientUpcomingBookingsInTx(tx, actor.tenantId, patientId, 1);
  const billableCount = await patientBillableCountInTx(tx, actor, patientId, access);
  // CF (§28, decisión 4): ya no se leen los `EvaScore` (la pestaña EVA y la card de Resumen salieron de la app). Era
  // una sentencia por carga de un perfil `full` con `evaluaciones`; pf2-profile-budget fija el techo nuevo.
  const practitioners = await tx.practitioner.findMany({
    // Solo miembros con la invitación aceptada: un profesional removido
    // (membresía borrada) conserva su fila Practitioner y seguía en los
    // pickers. Mismo filtro que `listPractitioners` (lib/bookings.ts):
    // IAM-2e, solo roles clínicos sin suspender (la Secretaria no atiende).
    where: bookablePractitionerWhere(actor.tenantId, { includeDisabledFilter: true }),
    include: PRACTITIONER_INCLUDE,
    orderBy: { createdAt: "asc" },
  });
  // EV2-3a: el turno del deep link se proyecta solo si es de ESTE paciente y del consultorio (fecha, estado y
  // servicio: lo que la ficha `full` ya ve en Turnos).
  const noteBookingRow = input.noteBookingId
    ? await tx.booking.findFirst({
        where: { id: input.noteBookingId, tenantId: actor.tenantId, patientId },
        select: { id: true, scheduledFor: true, status: true, service: { select: { name: true } } },
      })
    : null;
  return {
    access: "full",
    core,
    plans: pb?.plans ?? null,
    balances: pb?.balances ?? null,
    recentBookings,
    nextBooking: nextBooking ? shareBookingOf(nextBooking) : null,
    billableCount,
    practitioners,
    noteBookingRow,
  };
}

/** Fila de `patientUpcomingBookingsInTx`: lo justo para compartir, más el profesional (para el permiso de cobro). */
export type UpcomingBookingRow = {
  id: string;
  scheduledFor: Date;
  durationMin: number;
  practitionerId: string;
  serviceName: string;
  practitionerFullName: string | null;
  locationName: string | null;
  telemedicineUrl: string | null;
};

/** Tope duro de `patientUpcomingBookingsInTx` (el menú pide 5; `UPCOMING_SHARE_MAX`). */
const UPCOMING_TAKE_MAX = 20;

/**
 * CF3 (D-CF3-8, SH-S) · los próximos turnos del paciente para compartir: futuros (desde `now`), sin CANCELLED ni
 * NO_SHOW, del más cercano al más lejano. Lo usan el perfil `full` (`nextBooking`, take 1) y `getPatientShareBundle`
 * (take 5). El que llama ya decidió el acceso (`full`/`admin`): acá no se mira.
 *
 * UNA sentencia: con `select` anidado Prisma 5 corre una por relación (servicio, profesional, usuario, sede = +4) y el
 * perfil tiene techo de sentencias (pf2-profile-budget). `tenantId` a mano en el WHERE y en cada JOIN (en prod la
 * conexión tiene BYPASSRLS). NUNCA se seleccionan `title`, `notes` ni `description`: la lista la pide la Secretaria y
 * va al WhatsApp del paciente.
 *
 * La sede: solo si el consultorio tiene más de una activa (subconsulta en la misma sentencia); con una sola, «en
 * Consultorio» en el recordatorio es ruido. El link de la videollamada, solo si el turno es de telemedicina.
 */
export async function patientUpcomingBookingsInTx(
  tx: DbClient,
  tenantId: string,
  patientId: string,
  take: number,
  now: Date = new Date()
): Promise<UpcomingBookingRow[]> {
  const limit = Math.min(Math.max(Math.trunc(take) || 1, 1), UPCOMING_TAKE_MAX);
  return tx.$queryRaw<UpcomingBookingRow[]>`
    SELECT b."id", b."scheduledFor", b."durationMin", b."practitionerId",
      s."name" AS "serviceName",
      u."fullName" AS "practitionerFullName",
      CASE WHEN (SELECT count(*) FROM "Location" lc WHERE lc."tenantId" = b."tenantId" AND lc."active") > 1
        THEN l."name" END AS "locationName",
      CASE WHEN b."isTelemedicine" THEN b."telemedicineUrl" END AS "telemedicineUrl"
    FROM "Booking" b
    JOIN "Service" s ON s."id" = b."serviceId" AND s."tenantId" = b."tenantId"
    JOIN "Practitioner" p ON p."id" = b."practitionerId" AND p."tenantId" = b."tenantId"
    LEFT JOIN "UserProfile" u ON u."id" = p."userId"
    LEFT JOIN "Location" l ON l."id" = b."locationId" AND l."tenantId" = b."tenantId"
    WHERE b."tenantId" = ${tenantId}
      AND b."patientId" = ${patientId}
      AND b."scheduledFor" >= ${now}
      AND b."status" NOT IN ('CANCELLED', 'NO_SHOW')
      -- CF4 (E2, TPX): la reserva temporal vencida sin pago no es un turno para compartir (isLapsedPublicHold).
      AND ${notLapsedPublicHoldSql(now, "b")}
    ORDER BY b."scheduledFor" ASC, b."id" ASC
    LIMIT ${limit}
  `;
}

/** Fila → la forma que viaja al cliente (ISO, nombre público del profesional). */
export function shareBookingOf(r: UpcomingBookingRow): PatientShareBooking {
  return {
    bookingId: r.id,
    startsAt: r.scheduledFor.toISOString(),
    serviceName: r.serviceName,
    practitionerName: publicPractitionerName(r.practitionerFullName),
    durationMin: r.durationMin,
    locationName: r.locationName?.trim() || null,
    telemedicineUrl: r.telemedicineUrl?.trim() || null,
  };
}

/**
 * Réplica en-tx de `getPatientPlans({ patientId })` + `getPatientPlanBalances({ patientId })` (lib/plans-read.ts,
 * archivo "use server" de otra sesión) con sus mismos helpers, en UNA lectura de planes: los dos piden los planes del
 * paciente con el mismo `select` y el mismo orden, y solo difieren en que la lista excluye archivados
 * (`liveProgramWhere` = `{ archivedAt: null }`, lib/plan-predicates.ts) y los saldos no. Se filtra en memoria con el
 * mismo predicado; la paridad (con un plan archivado en el fixture) la fija tests/integration/pf2-profile-budget.test.ts.
 *
 * Mismos cortes que los lectores públicos: id inválido → `invalid`; sin nivel de lectura de planes (caps del miembro
 * + acceso) → `forbidden`. El que llama ya miró el módulo `planes`.
 *
 * BC2 · R-PAT (R35, C-HCR6): misma proyección POR PLAN que `getPatientPlans` / `getPatientPlanBalances` de R-PLAN
 * (`planProjectCtxFor` + `projectPlan` con el scope): la parte operativa por el acceso efectivo al plan y las notas del
 * plan y de cada sesión solo para el equipo (∪ AUTHOR del responsable; el suplente, lo suyo). `scope` = el del loader
 * (`null` en la rama `admin`: no lee HC, lo clínico sale `null`).
 */
export async function patientPlansAndBalancesInTx(
  tx: DbClient,
  actor: Actor,
  caps: ReadonlySet<Capability>,
  patientId: string,
  access: AccessLevel,
  scope: ClinicalScope | null
): Promise<{ plans: PlanReadResult<PlanDTO[]>; balances: PlanReadResult<PatientPlanBalances> }> {
  const fail = (error: string) => ({ plans: { ok: false as const, error }, balances: { ok: false as const, error } });
  if (!PatientPlansInput.safeParse({ patientId }).success || !PatientIdInput.safeParse({ patientId }).success) {
    return fail(PLAN_READ_COPY.invalid);
  }
  // PP (H-PPA-4, M28): el saldo con el crédito del plan y los pagos en proceso (`money`, +1 sentencia por lote; sube
  // `FULL_PROFILE_STATEMENTS` 38 → 39). Es la única fuente del crédito en el staff: sin esto, un plan pagado por
  // adelantado sin turnos mostraba «pendiente» la plata que ya está cobrada (y se podía cobrar de nuevo a mano).
  // BC2: si el actor no puede leer ningún plan, ni se cargan (mismo corte que los lectores públicos).
  if (!mayReadPatientPlans(caps, access, scope)) return fail(PLAN_READ_COPY.forbidden);
  const all = await loadPlansInTx(tx, actor.tenantId, { patientId }, { money: true });
  // CZ-HC (ZB-21): «N sesiones de suplente para confirmar»; +0 salvo una sesión candidata para quien mira (entonces +1,
  // CZ-HC-H1). Sin esto la tarjeta del plan del PERFIL daba siempre `false` y se rompía la paridad con `getPatientPlans`.
  const pendingSessionIds = await pendingConfirmationSessionIdsInTx(tx, actor.tenantId, scope, all);
  // La MISMA proyección que `getPatientPlans` / `getPatientPlanBalances` (R-PLAN): paridad exacta, la fija pf2.
  return projectPatientPlansAndBalances(all, { caps, access, scope, now: new Date(), pendingSessionIds });
}

export type PatientProfileData =
  | Exclude<PatientProfileTx, { access: "full" }>
  | (Extract<PatientProfileTx, { access: "full" }> & {
      insurers: Awaited<ReturnType<typeof listInsurers>>;
      /** La tx 3 (FC-2b). null = sin módulo `evoluciones` o sin `clinical.read` (no se ve la HC). */
      clinicalHome: PatientClinicalHome | null;
    });

/**
 * Todo lo que la página lee de la base, con el actor ya resuelto. `cache()` de React: `generateMetadata` y la página
 * piden lo mismo en el mismo request y comparten UNA carga (antes el nombre era otra tx). La clave es
 * (actor, patientId, noteBookingId): el actor es el mismo objeto en el request (`getActor` también es `cache()`).
 *
 * Solo para `full`, después de la tx: obras sociales (cacheadas) y la «clinical home» de la HC, en paralelo.
 */
export const loadPatientProfilePage = cache(
  async (actor: Actor, patientId: string, noteBookingId: string | null): Promise<PatientProfileData> => {
    const base = await runWithRls(actor.tenantId, (tx) => loadPatientProfile(actor, tx, { patientId, noteBookingId }));
    if (base.access !== "full") return base;
    const [insurers, clinicalHome] = await Promise.all([
      listInsurers({ onlyActive: true }),
      // FC-2b: resumen + primera página + compositor + deep link (antes solo el resumen; la timeline la pedía el
      // cliente al montar). Solo en el perfil `full` (nunca en `admin` ni en el básico); el gate de la lectura
      // (`clinical.read` + full) devuelve null al Titular sin agenda.
      modulesFor(actor.entitlements).has("evoluciones")
        ? getPatientClinicalHome(patientId, { noteBookingId, timeline: true })
        : null,
    ]);
    return { ...base, insurers, clinicalHome };
  }
);
