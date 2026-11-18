/**
 * Server-side aggregations for the Dashboard KPIs and side cards.
 * All numbers are computed in Postgres / Prisma and scoped to the
 * active tenant.
 */
"use server";

import { mpConnectMode } from "@/lib/env";
import { greetingFirstName } from "@/lib/display-name";
import { unstable_cache } from "next/cache";
import { runWithRls, type DbClient } from "@/lib/rls";
import { getActor, type Actor } from "@/lib/session";
import { getMemberAccess, memberCapabilitiesForActor } from "@/lib/authz";
import { isClinicalMember } from "@/lib/roles";
import { modulesFor } from "@/lib/tenant-modules";
import { bulkPatientAccess } from "@/lib/visibility";
import { loadClinicalScope } from "@/lib/clinical-visibility-internal";
import { liveProgramWhere, liveSessionWhere } from "@/lib/plan-predicates";
import { planSessionOrdinals } from "@/lib/plan-display";
import { getUserPreferences } from "@/lib/preferences";
import {
  getParticularCopagoCents,
  loadPractitionerPricesInTx,
  practitionerPriceKey,
  resolveBookingCopagoCents,
} from "@/lib/billing-internal";
import { tags, ttl } from "@/lib/cache-tags";
import { toARDateKey, toARDow, localToARIso, arIsoWeekKey } from "@/lib/datetime-ar";
import {
  NO_PRACTITIONER_SCOPE,
  adherencePctOf,
  countBookings,
  dashboardScopeToken,
  dashboardWindows,
  greetingHonorific,
  nextApptTimeLabel,
  recentCondFor,
  recentCondPatientIds,
  resolveDashboardScope,
  scopeNeedsSharedView,
  weekBars,
  type ChartBar as LogicChartBar,
  type ChartRange as LogicChartRange,
  type CountsScope,
  type RecentCondRef,
} from "@/lib/dashboard-logic";
import { formatARS } from "@/lib/format";
import type { KpiKey, Preferences } from "@/lib/preferences-constants";
import { RevenueRangeSchema } from "@/lib/preferences-schemas";
import {
  revenuePeriod,
  revenueScopeFor,
  revenueScopeKey,
  summarizeRevenue,
  type RevenueAmounts,
  type RevenueRange,
  type RevenueScope,
  type RevenueScopeKind,
  type RevenueSummary,
} from "@/lib/dashboard-revenue";
import type { ActionResult } from "@/lib/validation";
import { Prisma } from "@prisma/client";
import {
  manualFeeCollectedItemsSql,
  manualPlanDepositCollectedItemsSql,
  insurerCollectedCentsSql,
  manualCollectedNetCentsSql,
  manualCollectedWhereSql,
  onlineChargeRowSql,
} from "@/lib/caja-collected-sql";
import { dayWindow } from "@/lib/availability/day";
import { notLapsedPublicHoldWhere } from "@/lib/booking-visibility";
import { cajaScopeFor, cashTodayFrom } from "@/lib/caja-logic";
import { collectedLedgerInTx } from "@/lib/caja-internal";
import type { CashTodayRow, CashTodaySummary, CollectedGroup, PlanLedger } from "@/lib/caja-types";
import { PORTAL_WINDOWS_NOTICE_KEY, portalWindowsNeedSetup } from "@/lib/portal-windows-notice";

function startOfDay(d: Date) {
  // AR midnight of the AR day containing `d`, anchored to the business tz
  // so ranges don't drift on a UTC host.
  return new Date(localToARIso(`${toARDateKey(d)}T00:00:00`));
}

function startOfWeek(d: Date) {
  // Monday as week start (Argentina convention). AR has no DST, so stepping
  // back whole days in ms keeps us on AR midnight.
  const x = startOfDay(d);
  const day = (toARDow(x) + 6) % 7; // 0 = Monday
  return new Date(x.getTime() - day * 86_400_000);
}

/** A quién destina un profesional lo de hoy («destina $X a …» de la tarjeta). Sin OS (D-CF2-16). */
export type CashTodayGiven = { practitionerId: string; practitionerName: string; cents: number };
export type DashboardCashTodayRow = CashTodayRow & { givenTo: CashTodayGiven[] };
/** `CashTodaySummary` + el destinatario de lo que destina cada fila (asignable a `CashTodaySummary`). */
export type DashboardCashToday = Omit<CashTodaySummary, "rows"> & { rows: DashboardCashTodayRow[] };

export type DashboardData = {
  greetingName: string;
  /**
   * CF5-D (decisión 3): honorífico del saludo («Klga.», «Dr.», «Lic.» de respaldo en Kine) o `null` (Secretaria, Titular
   * que no atiende, General sin honorífico cargado). Lo arma `greetingHonorific` (`lib/dashboard-logic.ts`) con
   * `Practitioner.honorific`, leído en el mismo `select` de la ficha propia (0 sentencias más). Antes la pantalla le
   * ponía «Lic.» a cualquiera en un consultorio de Kine. Opcional en el TIPO solo por los fixtures de render de otras
   * sesiones (como `cashToday`): `loadDashboard` SIEMPRE lo setea.
   */
  greetingHonorific?: string | null;
  /**
   * CF5-D (decisión 2): el actor tiene `plans.manage`. Sin eso no se dibujan los KPIs de planes («Planes en curso»,
   * «Cerca del alta») ni el recordatorio de altas, y sus números viajan en 0 (salen de la entrada `"all"` del cache que
   * comparte con el Titular). Opcional en el tipo por los fixtures (ausente = `true`, lo de antes de CF5).
   */
  seesPlans?: boolean;
  /**
   * PL-Z (FX4): el switch «Aparece en el turnero online» del propio profesional va en el menú de perfil (el
   * Profesional no tiene Configuración). `null` = el actor no tiene ficha de profesional (Secretaria, Admin que no
   * atiende). Se lee FUERA del `unstable_cache` de los counts: es por usuario y cambia con su propio toggle.
   */
  ownPublicBooking: { practitionerId: string; enabled: boolean; myMp?: boolean } | null;
  todayCount: number;
  /**
   * CF5-ZF3 (ZB-8): de quién son los números (`"all"` = todo el consultorio, `"own"` = los del profesional). El título
   * de Inicio dice «Hoy hay N …» o «Hoy tenés N …» (`todayHeadlineLead`). Sale del scope YA resuelto adentro del cache
   * (también la vista compartida del profesional, que el token del Actor no sabe): 0 sentencias más. Opcional en el
   * TIPO solo por los fixtures de render (ausente = «Hoy tenés», lo de antes): `loadDashboard` siempre lo trae.
   */
  countsScope?: CountsScope;
  weeklyBars: { d: string; c: number; a: number }[];
  pinned: {
    activePatients: number;
    weekSessions: number;
    activePrograms: number;
    /** [PF2-a] `null` sin turnos con resultado en la semana (realizados + ausentes = 0): no hay adherencia. */
    adherencePct: number | null;
    newPatientsMonth: number;
    nearingDischarge: number;
  };
  pinnedKpis: KpiKey[];
  /**
   * A2b-S-vis: `access` por fila. Las filas "basic" (paciente ni asignado
   * ni compartido) llegan SIN diagnóstico ni progreso del plan (`cond: ""`,
   * 0/0) y sin id del próximo turno: el QuickMenu es de solo lectura.
   *
   * S14: "full" acá exige además `clinical.read` (`planTitleFor`): la
   * condición y el título del plan son clínicos. La Secretaria (nivel `admin`
   * de PD-13) recibe la fila "basic". `cond` vacío ("") = el "nulo" de §10
   * S14: se mantiene `string` para no cambiar el contrato de la UI.
   * `sessionsDone`/`sessionsTotal` = ordinal de la sesión cerrada entre las
   * vivas / sesiones vivas (M13, mismo número que el chip `Kine · 3/10`), no
   * `Session.index` / `totalSessions`.
   */
  recent: {
    id: string;
    name: string;
    cond: string;
    sessionsDone: number;
    sessionsTotal: number;
    nextBookingId: string | null;
    nextBookingAt: Date | null;
    /** Optimistic lock del próximo turno (`expectedUpdatedAt` de setBookingStatus). */
    nextBookingUpdatedAt: Date | null;
    access: "full" | "basic";
  }[];
  next: {
    id: string;
    time: string;
    name: string;
    tag: string;
  }[];
  /**
   * S14r: ingresos del MES AR (KPI `monthRevenue`) = MP + copagos cobrados a
   * mano, con la obra social aparte (`lib/dashboard-revenue.ts`). Antes:
   * `monthRevenueCents`/`revenuePrevMonthCents`/`privateShare`/`insurerShare`,
   * que solo sumaban los `Payment` de MP.
   *
   * SR-D5I: acotado por `revenueScope`. `null` = el rol no ve ingresos
   * (Secretaria): la UI no renderiza ni la KPI ni el widget.
   */
  monthRevenue: RevenueSummary | null;
  /** S14r: el widget en el período que eligió el usuario (`dashboardPrefs.revenueRange`). `null` como `monthRevenue`. */
  revenue: RevenueSummary | null;
  /**
   * SR-D5I: de quién son los ingresos de arriba (`revenueScopeFor`): `tenant`
   * (todo el consultorio), `own` (los turnos del profesional: la UI titula
   * "Tus ingresos…") o `none`. Solo el tipo: el id del profesional no viaja.
   */
  revenueScope: RevenueScopeKind;
  /**
   * CF2 (D-CF2-16/17, sesión P-D): tarjeta «Cobrado hoy» de la Secretaria = scope `desk` de la caja (`cajaScopeFor`:
   * `billing.collect` sin `billing.manage`): copagos + online de HOY por profesional con lo que destina/recibe, sin OS.
   * `null` para cualquier otro rol (Titular/Admin/Facturación tienen `/caja` y el widget de Ingresos; el profesional,
   * sus ingresos). Es la única enmienda a SR-D5I: `revenue`/`monthRevenue` siguen `null` para la Secretaria.
   *
   * Opcional en el TIPO solo para no tocar los fixtures de render de otras sesiones (`dashboard-modules`, `mb1d`,
   * `pf1-dashboard`, `revenue-card`): `loadDashboard` SIEMPRE lo setea (objeto o `null`).
   *
   * Cache: NO va en `dashboard:counts`. Esa clave es por tenant + token de visibilidad, y la Secretaria comparte el
   * token con Facturación (desde CF5-D, `"all"`, también con el Titular): cacheada ahí, los demás heredarían la
   * tarjeta, y un cobro (que no
   * siempre revalida el tag `dashboard`: el webhook de MP no lo hace) quedaría viejo hasta el TTL. Se calcula en la
   * tx de la página, por request, como los ingresos: nunca más vieja que la carga.
   */
  cashToday?: DashboardCashToday | null;
  reminderDismissed: boolean;
  reminderKey: string;
  /**
   * [PP-STAFF1] R10 (E9): aviso «Configurá los plazos del portal» en Inicio. `true` solo con `tenant.sensitive` (quien
   * los puede configurar), sin soporte, con los DOS plazos del portal en NULL y sin descarte vigente del usuario
   * (`PORTAL_WINDOWS_NOTICE_KEY`). Por usuario: fuera del cache de los counts. Opcional en el TIPO por los fixtures de
   * render de otras sesiones (ausente = sin aviso); `loadDashboard` siempre lo setea.
   */
  portalWindowsNotice?: boolean;
};

/**
 * Cacheable inner shape — everything that derives purely from tenantId,
 * visibility scope and date markers. Excludes per-user bits
 * (`greetingName`, `pinnedKpis`, `reminderDismissed`, `reminderKey`)
 * which the outer wrapper layers on top.
 */
type DashboardCounts = Omit<
  DashboardData,
  | "greetingName"
  | "greetingHonorific"
  | "seesPlans"
  | "pinnedKpis"
  | "reminderDismissed"
  | "reminderKey"
  | "portalWindowsNotice"
  | "recent"
  | "next"
  | "revenue"
  | "monthRevenue"
  | "revenueScope"
  | "ownPublicBooking"
  | "cashToday"
> & {
  // Filas crudas: el enmascarado por acceso se aplica FUERA del cache, por
  // request. Si se hiciera adentro, un share revocado seguiría mostrando el
  // diagnóstico hasta que venza el TTL, y la clave de cache tendría que
  // incluir los shares del actor.
  //
  // BC2 R-DASH (C-HCR2/C-HCR3): `cond` es la condición del caso de Diagnóstico de su AUTOR. La fila cruda lleva el
  // autor y el paciente del caso (solo ids) para que el resolver la nulifique por request (`recentCondFor`): este
  // cache se comparte por token de scope (el Titular y la vista compartida caen en `"all"`), no por actor. Opcionales
  // en el TIPO porque una entrada cacheada antes del deploy no los trae: sin autor, la condición no sale (lado seguro).
  recent: (Omit<DashboardData["recent"][number], "access"> & RecentCondRef)[];
  next: (DashboardData["next"][number] & { patientId: string | null; serviceName: string })[];
};

/** Filas de «Pacientes recientes» y cuántas sesiones cerradas se miran para juntar esos pacientes distintos. */
const RECENT_ROWS = 4;
const RECENT_SCAN = 40;

/**
 * El token de scope de los counts SIN query: `dashboardScopeToken` (`lib/dashboard-logic.ts`, puro, con el porqué).
 * La membresía sale del Actor (`getMemberAccess`, misma fila de la foto: cero queries).
 *
 * PF2-a: `SHARED_VIEW_PENDING` (profesional clínico que no es Titular) se resuelve ADENTRO de la tx de los counts, solo
 * en un miss: antes el scope salía de `visibilityForActor` en una tx propia previa a los counts y eran 3 tx en serie
 * como mínimo (C-PF8: ≤ 2 en frío). Un profesional de un consultorio con vista compartida tiene así su propia entrada
 * (mismos números que la de `"all"`): más cardinalidad, ninguna mezcla. Cambiar `sharedPatientView` revalida
 * `/dashboard` (`setSharedPatientView`), y eso vence estas entradas (tag implícito de la ruta en `unstable_cache`).
 *
 * CF5-D: quien no atiende y el soporte → `"all"` (antes su token «propio»: ceros). Ver `dashboardScopeToken`.
 */
async function countsScopeTokenFor(actor: Actor): Promise<string> {
  return dashboardScopeToken(await getMemberAccess(actor), !!actor.support, actor.practitionerId);
}

/**
 * Turnos que cuenta el dashboard para un scope: todos, los del profesional o
 * ninguno (condición imposible, nunca `practitionerId: null`). Lo comparten la
 * carga inicial y `getSessionsChart` (EV1-A) para que el gráfico no cambie de
 * universo al tocar el rango.
 */
function bookingScopeWhere(scope: "all" | string): Prisma.BookingWhereInput {
  if (scope === "all") return {};
  if (scope === NO_PRACTITIONER_SCOPE) return { id: { in: [] } };
  return { practitionerId: scope };
}

/**
 * Heavy DB work — wrapped in `unstable_cache` so repeated dashboard hits
 * within `ttl.micro` (60s) re-use the result. Cache key includes
 * `tenantId + scope + dayKey`; the scope token (`countsScopeTokenFor`) is
 * `all`, a practitionerId, `no-practitioner` or `pending-shared:<pid>`.
 *
 * Cannot read cookies/headers/getActor inside — all inputs are
 * primitives so the wrapper can serialise them into the cache key.
 *
 * PF2-a (C-PF8): UNA transacción propia con las lecturas en serie (antes 8 `runWithRls` en paralelo + 1 del copago
 * particular = 9 tx por miss, y con el pool chico, P2028 en la presión de pool). Es propia y no la de la página a
 * propósito: en un miss VENCIDO Next devuelve lo viejo y recalcula en segundo plano, después de la respuesta, cuando
 * la tx de la página ya cerró. Y la página no la anida: los counts se resuelven ANTES de abrir la suya (con
 * `connection_limit=1` una tx esperando otra conexión adentro de otra tx es un deadlock hasta el `maxWait`).
 */
const _loadDashboardCounts = unstable_cache(
  async (
    tenantId: string,
    scopeToken: string, // "all", a practitionerId, NO_PRACTITIONER_SCOPE or SHARED_VIEW_PENDING + id
    dayKey: string, // ISO yyyy-mm-dd, anchors the date ranges
    // S14 (enmienda EV0): sin el módulo `planes` (consultorio General) no se
    // consulta TreatmentProgram ni Session y esos KPIs valen 0. Va como
    // argumento porque adentro del cache no hay actor.
    withPlans: boolean
  ): Promise<DashboardCounts> => {
    // `dayKey` is the AR "YYYY-MM-DD"; los bordes van anclados a la hora de pared AR (`dashboardWindows`).
    // CF5-D: `now` es el reloj REAL del cálculo (antes, las 12:00 AR del día: «Próximos» perdía los turnos de la
    // mañana y mostraba los de la tarde que ya pasaron). Con el TTL de 60 s, el mismo margen que `lapsedCut`.
    const DAY_MS = 86_400_000;
    const clock = new Date();
    const { today, tomorrow, weekStart, nextWeekStart, monthStart, upcomingFrom: now } = dashboardWindows(dayKey, clock);

    return runWithRls(tenantId, async (tx) => {
      // PF2-a: el profesional ve todo solo con la vista compartida del consultorio (`visibilityForActor`).
      let scope: "all" | string = scopeToken;
      if (scopeNeedsSharedView(scopeToken)) {
        const t = await tx.tenant.findUnique({ where: { id: tenantId }, select: { sharedPatientView: true } });
        scope = resolveDashboardScope(scopeToken, t?.sharedPatientView === true);
      }
      const seesAll = scope === "all";
      // IAM-4a: sin profesional, condiciones imposibles (no `IS NULL`): los KPIs «propios» valen 0.
      const noPractitioner = scope === NO_PRACTITIONER_SCOPE;
      const bookingWhere = bookingScopeWhere(scope);
      // El `assignedPractitionerId: null` de acá es a propósito (pacientes «del consultorio» que todo profesional
      // cuenta), y solo con un profesional real: nunca como sustituto de un actor sin profesional.
      const patientWhere: Prisma.PatientWhereInput = seesAll
        ? {}
        : noPractitioner
          ? { id: { in: [] } }
          : { OR: [{ assignedPractitionerId: scope }, { assignedPractitionerId: null }] };

      // En una tx interactiva las sentencias van en serie por la misma conexión: el `Promise.all` de antes no
      // ganaba nada salvo conexiones (mismo razonamiento que `revenueAmountsInTx`). Mismas sentencias.
      // CF4 ZF1 (ZA-2): la reserva del turnero vencida sin pago no es un turno (E2: «no aparece»; `isLapsedPublicHold`).
      // Inicio la contaba en «Turnos de hoy» y la listaba en «Próximos turnos» con el nombre del paciente, aunque la
      // agenda ya no la muestra. El corte usa el reloj REAL: con el cache de 60 s una reserva que vence en ese minuto
      // puede verse hasta el próximo refresco. Mismas sentencias.
      const lapsedCut = notLapsedPublicHoldWhere(clock);
      const todayCount = await tx.booking.count({
        where: {
          tenantId,
          ...bookingWhere,
          scheduledFor: { gte: today, lt: tomorrow },
          status: { not: "CANCELLED" },
          AND: [lapsedCut],
        },
      });
      const weekBookings = await tx.booking.findMany({
        where: {
          tenantId,
          ...bookingWhere,
          scheduledFor: { gte: weekStart, lt: nextWeekStart },
          AND: [lapsedCut],
        },
        select: { scheduledFor: true, status: true },
      });
      // "Activo" = ACTIVE **y** no archivado (`liveProgramWhere`, §2.4).
      const activePatients = withPlans
        ? await tx.patient.count({
            where: {
              tenantId,
              ...patientWhere,
              programs: { some: { status: "ACTIVE", ...liveProgramWhere } },
            },
          })
        // EV1-A: sin planes "Pacientes activos" valía 0 siempre. En General la
        // misma KPI es "Pacientes atendidos" (`GENERAL_KPI_COPY`): pacientes
        // distintos con un turno realizado en los últimos 30 días, con el mismo
        // scope de turnos que `todayCount`. Una sola query acotada por fecha;
        // no se agrega para Kine. CF5-D (decisión 1): «realizado» = COMPLETED o
        // CONFIRMED que ya pasó, como en las barras (`bookingOutcome`): un
        // consultorio que nunca marca «Realizado» veía 0 atendidos.
        : (
            await tx.booking.findMany({
              where: {
                tenantId,
                ...bookingWhere,
                patientId: { not: null },
                scheduledFor: { gte: new Date(tomorrow.getTime() - 30 * DAY_MS), lt: tomorrow },
                OR: [{ status: "COMPLETED" }, { status: "CONFIRMED", scheduledFor: { lte: clock } }],
              },
              distinct: ["patientId"],
              select: { patientId: true },
            })
          ).length;
      const activePrograms = withPlans
        ? await tx.treatmentProgram.count({
            where: {
              tenantId,
              status: "ACTIVE",
              ...liveProgramWhere,
              ...(seesAll ? {} : { patient: patientWhere }),
            },
          })
        : 0;
      // CF5-D (decisión 10): «cerca del alta» = la ÚLTIMA sesión viva del plan es esta semana (lunes→domingo AR): una
      // sesión viva en la semana y ninguna viva desde el lunes que viene. Antes contaba cualquier plan activo con una
      // sesión cerrada (casi todos), y el recordatorio decía «N pacientes terminan su plan esta semana». Misma
      // sentencia (un `count` con dos subconsultas), misma tx: el presupuesto de `pf2-dashboard-budget` no se mueve.
      const nearingDischarge = withPlans
        ? await tx.treatmentProgram.count({
            where: {
              tenantId,
              status: "ACTIVE",
              ...liveProgramWhere,
              AND: [
                { sessions: { some: { ...liveSessionWhere, scheduledFor: { gte: weekStart, lt: nextWeekStart } } } },
                { sessions: { none: { ...liveSessionWhere, scheduledFor: { gte: nextWeekStart } } } },
              ],
              ...(seesAll ? {} : { patient: patientWhere }),
            },
          })
        : 0;
      const newPatientsMonth = await tx.patient.count({
        where: {
          tenantId,
          ...patientWhere,
          createdAt: { gte: monthStart },
        },
      });
      // Sesión viva de un plan vivo: una archivada (o de un plan archivado)
      // no es "reciente" ni tiene ordinal (M13).
      //
      // [PF2-a] Uno por PACIENTE (la sesión cerrada más reciente de cada uno). Antes `take: 4` sobre sesiones: un
      // paciente con 3 sesiones cerradas seguidas ocupaba 3 de las 4 filas (lo vio el revisor visual de PF2).
      // Prisma no tiene `distinct` por un campo de la relación (`program.patientId`), así que va en dos pasos:
      // ids livianos de las últimas sesiones → las 4 primeras de pacientes distintos → la carga completa de esas.
      const recentIds: string[] = [];
      if (withPlans) {
        const latest = await tx.session.findMany({
          where: {
            ...liveSessionWhere,
            program: { tenantId, ...liveProgramWhere },
            completedAt: { not: null },
          },
          orderBy: [{ completedAt: "desc" }, { id: "asc" }],
          take: RECENT_SCAN,
          select: { id: true, program: { select: { patientId: true } } },
        });
        const seen = new Set<string>();
        for (const r of latest) {
          if (seen.has(r.program.patientId)) continue;
          seen.add(r.program.patientId);
          recentIds.push(r.id);
          if (recentIds.length === RECENT_ROWS) break;
        }
      }
      // BC2 R-DASH: `select` y no `include` (mismas sentencias): antes se leían enteras la sesión (notas, rpe, dolor),
      // el plan (notas), el paciente (notas y diagnóstico, congelados desde M32) y el caso (notas). Nada de eso viajaba,
      // pero tampoco tiene que salir de la base para armar una fila de Inicio.
      const recentSessions = recentIds.length
        ? await tx.session.findMany({
            where: { id: { in: recentIds }, program: { tenantId } },
            orderBy: [{ completedAt: "desc" }, { id: "asc" }],
            select: {
              id: true,
              program: {
                select: {
                  // Para el ordinal (M13) y el total de vivas, como el chip de la agenda.
                  sessions: {
                    where: liveSessionWhere,
                    select: { id: true, index: true, scheduledFor: true, archivedAt: true },
                  },
                  patient: {
                    select: {
                      id: true,
                      firstName: true,
                      lastName: true,
                      bookings: {
                        where: {
                          scheduledFor: { gte: now },
                          status: { notIn: ["CANCELLED", "COMPLETED"] },
                          // CF4 ZF1 (ZA-2): el próximo turno de «Recientes» tampoco es una reserva vencida.
                          AND: [lapsedCut],
                        },
                        orderBy: { scheduledFor: "asc" },
                        take: 1,
                        select: { id: true, scheduledFor: true, updatedAt: true },
                      },
                    },
                  },
                  // El autor y el paciente del caso: con eso el resolver decide si la condición se ve (C-HCR2).
                  case: {
                    select: {
                      authorId: true,
                      patientId: true,
                      diagnoses: {
                        select: { condition: { select: { name: true } } },
                        take: 1,
                        orderBy: { rank: "asc" },
                      },
                    },
                  },
                },
              },
            },
          })
        : [];
      const nextAppts = await tx.booking.findMany({
        where: {
          tenantId,
          ...bookingWhere,
          scheduledFor: { gte: now },
          status: { notIn: ["CANCELLED", "COMPLETED"] },
          AND: [lapsedCut],
        },
        orderBy: { scheduledFor: "asc" },
        take: 3,
        // CF3 ZF1 (B5): solo lo que arma la línea (nombre, servicio, escalera del copago). Antes `include` traía la fila
        // entera del paciente (DNI, teléfono, notas…) y del servicio a un snapshot cacheado. Misma sentencia.
        select: {
          id: true,
          patientId: true,
          practitionerId: true,
          serviceId: true,
          scheduledFor: true,
          guestName: true,
          copagoCents: true,
          patient: {
            select: {
              firstName: true,
              lastName: true,
              coverages: {
                select: { insurer: true, copagoCents: true, insurerRef: { select: { name: true, copagoCents: true, isParticular: true } } },
                orderBy: { id: "desc" },
                take: 1,
              },
            },
          },
          service: { select: { name: true, priceCents: true } },
        },
      });
      // SR-D5I: los ingresos del mes (S14r) ya NO van acá. Este cache se
      // comparte por `scope` de VISIBILIDAD de pacientes ("all" para OWNER/
      // ADMIN y para cualquier rol con `sharedPatientView`), que no es el
      // scope de la plata: un PRACTITIONER con `sharedPatientView` caía en la
      // entrada "all" del OWNER. Salen de la tx de la página (`revenueSummaryInTx`).
      const particularCopago = await getParticularCopagoCents(tenantId, tx);
      // CF3 PR-C2 (D-CF3-1): precio del profesional de los ≤ 3 próximos turnos, en una sentencia y solo si hay turnos
      // (el presupuesto del dashboard es de transacciones, pf2-dashboard-budget: esta va en la misma tx). CF3 ZF1 (M1):
      // también los invitados, que se cobran con la escalera del particular (= lo que congela `toggleBilling`).
      // Este snapshot cachea con TTL `micro` y el tag del dashboard: un precio nuevo se ve al vencer, como el resto.
      const practitionerPrices = await loadPractitionerPricesInTx(
        tx,
        tenantId,
        nextAppts.map((b) => ({ practitionerId: b.practitionerId, serviceId: b.serviceId }))
      );

      // CF5-D: el resultado de cada turno es `bookingOutcome` (lib/dashboard-logic.ts), el mismo que el gráfico por
      // rango (`getSessionsChart`). Antes: CONFIRMED futuro = realizado y CANCELLED = ausente.
      const bars = weekBars(weekBookings, weekStart, clock);
      const weekSessions = bars.reduce((s, b) => s + b.c, 0);
      // [PF2-a] D4 de VX0-b: sin turnos con resultado no hay adherencia que mostrar (`null`, nunca 100 sobre 0).
      const adherencePct = adherencePctOf(bars);

      return {
        todayCount,
        countsScope: seesAll ? "all" : "own",
        weeklyBars: bars,
        pinned: {
          activePatients,
          weekSessions,
          activePrograms,
          adherencePct,
          newPatientsMonth,
          nearingDischarge,
        },
        recent: recentSessions.map((s) => ({
          id: s.program.patient.id,
          name: `${s.program.patient.firstName} ${s.program.patient.lastName}`,
          // [PF2-a] D6 de VX0-b: el diagnóstico (condición de rango 1 del caso) o vacío, que la UI muestra como
          // «Sin diagnóstico cargado». Antes caía al título del plan, que no es un diagnóstico.
          cond: s.program.case?.diagnoses[0]?.condition?.name ?? "",
          // BC2 R-DASH: de quién es esa condición (ids). Se nulifica FUERA del cache, por actor (`recentCondFor`).
          condAuthorId: s.program.case?.authorId ?? null,
          condPatientId: s.program.case?.patientId ?? null,
          // [P2-S14] antes: `s.index` / `totalSessions`, que con sesiones
          // archivadas (index fijo) no coincidía con el chip de la agenda.
          sessionsDone: planSessionOrdinals(s.program.sessions).get(s.id) ?? 0,
          sessionsTotal: s.program.sessions.length,
          nextBookingId: s.program.patient.bookings[0]?.id ?? null,
          nextBookingAt: s.program.patient.bookings[0]?.scheduledFor ?? null,
          nextBookingUpdatedAt: s.program.patient.bookings[0]?.updatedAt ?? null,
        })),
        next: nextAppts.map((b) => ({
          id: b.id,
          patientId: b.patientId,
          serviceName: b.service.name,
          // CF5-ZF3 (ZB-7): la lista son los 3 próximos de cualquier día; si no es hoy, la hora va con el día
          // («Mañana 09:00», «jue 13/11 09:00»). Antes solo la hora, bajo un subtítulo «Hoy».
          time: nextApptTimeLabel(b.scheduledFor, dayKey),
          name: b.patient
            ? `${b.patient.firstName} ${b.patient.lastName}`
            : b.guestName ?? "Sin asignar",
          // "Servicio - ObraSocial - $Copago" — same billing line as the
          // agenda. Particular (no coverage/guest) uses the service price.
          tag: (() => {
            const coverage = b.patient?.coverages[0];
            const insurer = coverage?.insurerRef;
            // Only the real insurer name surfaces — particular/uninsured
            // turnos drop the segment (never print the word "Particular").
            // CF3 ZF1 (B5): la fila «Particular» del catálogo se reconoce por `isParticular`, no por el nombre (un
            // consultorio que la renombra la veía impresa). El nombre solo queda para la cobertura de texto libre
            // sin fila (legado), que no tiene el flag.
            const os = insurer ? (insurer.isParticular ? "" : insurer.name) : coverage?.insurer ?? "";
            const obraSocial = !insurer && os.toLowerCase() === "particular" ? "" : os;
            const copagoCents = resolveBookingCopagoCents({
              bookingOverride: b.copagoCents,
              coverageOverride: coverage?.copagoCents ?? null,
              hasCoverage: !!coverage,
              insurerCopago: insurer ? insurer.copagoCents : null,
              particularCopago,
              servicePriceCents: b.service.priceCents,
              practitionerPriceCents: practitionerPrices.get(practitionerPriceKey(b.practitionerId, b.serviceId)) ?? null,
              insurerIsParticular: insurer?.isParticular === true,
            });
            // HD-14: el formatter compartido (como la agenda), no un `toLocaleString` propio: con centavos muestra
            // «$ 1.500,50» y no el redondeo a pesos (HD-15).
            const copago = formatARS(copagoCents);
            return [b.service.name, obraSocial, copago].filter(Boolean).join(" - ");
          })(),
        })),
      };
    });
  },
  ["dashboard:counts"],
  // Tags are static here; the per-tenant invalidation is achieved by the
  // dashboard mutations (createBooking, etc.) calling
  // `revalidateTag(tags.dashboard(tenantId))`. The wrapper itself is keyed
  // by tenantId in `keyParts` so different tenants get separate slots.
  // Anidado en el `taggedFetcher` de abajo: cuando el de afuera se recalcula,
  // Next corre este callback con `fetchCache: "force-no-store"` y este cache se
  // saltea (next 14.2 `unstable-cache.js`), así que el tag de afuera manda.
  { revalidate: ttl.micro }
);

/** Lo que recibe `DashboardScreen`: los datos, las preferencias y los días con turnos del mes AR en curso. */
export type DashboardPageData = {
  data: DashboardData;
  preferences: Preferences;
  bookingDays: number[];
};

/**
 * PF2-a (C-PF8): la carga de `/dashboard` entera, con el presupuesto de ≤ 2 tx en frío y ≤ 1 en caliente
 * (`tests/integration/pf2-dashboard-budget.test.ts`). Antes la página hacía `Promise.all` de `getDashboardData`,
 * `getUserPreferences` y `getMonthBookingDays`: 15-16 tx en frío y 4 en caliente.
 */
export async function getDashboardPageData(): Promise<DashboardPageData> {
  const actor = await getActor();
  return loadDashboard(actor, { withBookingDays: true });
}

export async function getDashboardData(): Promise<DashboardData> {
  const actor = await getActor();
  return (await loadDashboard(actor, { withBookingDays: false })).data;
}

/**
 * Orden (C-PF8):
 *   1. preferencias (sin tx: `UserPreferences` no tiene RLS) y counts del cache (en un miss, su tx propia) en
 *      paralelo. Ninguno tiene una tx abierta mientras espera al otro.
 *   2. UNA tx de la página, abierta recién con los counts en la mano: acceso por fila (A2b, fuera del cache: un
 *      share revocado se ve en la próxima carga), recordatorio, turnero propio, ingresos y días del calendario.
 * Los ingresos de la carga ya no pasan por `cachedRevenue` (su clave con el scope queda igual para `getRevenue`):
 * cacheados eran 1-2 tx más en cada miss, y adentro de esta tx son sentencias de una tx que ya está abierta.
 * Los días del calendario, igual (`getMonthBookingDays` sigue cacheado para la navegación del mini-calendario).
 */
async function loadDashboard(
  actor: Actor,
  opts: { withBookingDays: boolean }
): Promise<{ data: DashboardData; preferences: Preferences; bookingDays: number[] }> {
  const now = new Date();
  const dayKey = toARDateKey(now);
  const modules = modulesFor(actor.entitlements);
  const withPlans = modules.has("planes");
  // CF5-D: la membresía se lee una vez (sale del Actor, sin query) para el scope y para el saludo.
  const member = await getMemberAccess(actor);
  const scopeToken = dashboardScopeToken(member, !!actor.support, actor.practitionerId);

  // Per-tenant cache via dynamically tagged wrapper. The static
  // `_loadDashboardCounts` provides the underlying compute; this thin
  // wrapper attaches the tenant-scoped tag so `revalidateTag` from a
  // mutation only nukes one tenant's slot, not all.
  //
  // S14 (enmienda EV0): la clave explícita NO lleva los módulos. Un cambio de
  // vertical/plan lo escribe `applyTenantEntitlementsInTx` y su caller revalida
  // `tenantEntitlementTags(tenantId)`, que incluye `tags.dashboard(tenantId)`
  // (el tag de este cache): el slot viejo muere con el cambio y no se sirve
  // un dashboard de General con planes (o al revés) durante el TTL. Ojo: el
  // `withPlans` igual termina en la clave efectiva porque `unstable_cache`
  // serializa los argumentos (`${keyParts}-${JSON.stringify(args)}`); no es
  // la barrera, es un efecto del runtime. La barrera es el tag.
  const taggedFetcher = unstable_cache(
    (tenantId: string, s: string, k: string, plans: boolean) => _loadDashboardCounts(tenantId, s, k, plans),
    ["dashboard:counts", actor.tenantId, scopeToken, dayKey],
    { tags: [tags.dashboard(actor.tenantId)], revalidate: ttl.micro }
  );

  // SR-D5I: el scope de los ingresos sale de las capabilities del miembro (no de la visibilidad, ver
  // `revenueScopeFor`; PL-1: por miembro, H-PL1). Sale del Actor (`Actor.membership`) sin query extra.
  const [counts, prefs, caps] = await Promise.all([
    taggedFetcher(actor.tenantId, scopeToken, dayKey, withPlans),
    getUserPreferences(),
    memberCapabilitiesForActor(actor),
  ]);
  const revenueScope = revenueScopeFor(caps, actor.practitionerId);
  const revenuePid = revenueScope.kind === "own" ? revenueScope.practitionerId : null;
  // CF2 (D-CF2-16): «Cobrado hoy» solo para el scope `desk` de la caja. El soporte nunca (como `loadCajaPage`; además
  // `memberCapabilitiesForActor` ya le saca `billing.*`).
  const withCashToday = !actor.support && cajaScopeFor(caps, actor.practitionerId).kind === "desk";

  // A2b-S-vis: "recientes" sale de las sesiones de TODO el tenant y
  // "próximos" puede incluir pacientes asignados a otro profesional. Se
  // resuelve el acceso por fila (una sola query) y las básicas pierden el
  // diagnóstico/plan, la OS y el copago — igual que en el directorio.
  const patientIds = Array.from(
    new Set([
      ...counts.recent.map((r) => r.id),
      ...counts.next.map((n) => n.patientId).filter((id): id is string => !!id),
    ])
  );
  // Per-user bits computed outside the cache — preferences / reminder
  // dismissal differ per practitioner and would explode cache cardinality.
  // HD-14: semana ISO del día AR (lunes 00:00 AR), no la del host: en Vercel (UTC) el domingo 21:00 AR ya era lunes.
  const reminderKey = `near-discharge:${arIsoWeekKey(now)}`;
  const practitionerId = actor.practitionerId;
  const [arYear, arMonth] = dayKey.split("-").map(Number);
  const tenantId = actor.tenantId;

  const page = await runWithRls(tenantId, async (tx) => {
    const accessMap = await bulkPatientAccess(actor, patientIds, tx);
    // BC2 R-DASH (C-HCR3): el scope clínico SOLO de las filas de «Recientes» que traen una condición y que el actor ve
    // con datos (`full`; las demás salen sin condición igual). 1 sentencia en la tx de la página (0 tx nuevas: C-PF8),
    // y 0 si no hay ninguna o el actor no lee HC (Secretaria, Facturación, Titular sin agenda, soporte).
    const clinicalScope = await loadClinicalScope(tx, actor, recentCondPatientIds(counts.recent, accessMap));
    // Recordatorio pospuesto: fila de DismissedReminder con dismissedUntil > ahora (lo escribe dismissReminder de
    // lib/notifications.ts), con la tx de la página.
    const dismissed = await tx.dismissedReminder.findUnique({
      where: { tenantId_userId_reminderKey: { tenantId, userId: actor.userId, reminderKey } },
      select: { dismissedUntil: true },
    });
    const own = practitionerId
      ? await tx.practitioner.findFirst({
          where: { id: practitionerId, tenantId },
          // CF5-D: + `honorific` para el saludo (decisión 3), en el mismo select: 0 sentencias más.
          select: { id: true, publicBookingEnabled: true, honorific: true },
        })
      : null;
    // S14r: el widget arranca en el período que el usuario dejó elegido. El mes va siempre (KPI); la semana se
    // pide solo si hace falta, con el mismo scope. Con scope `none` no se consulta nada (ni `Payment`).
    const monthRevenue =
      revenueScope.kind === "none" ? null : await revenueSummaryInTx(tx, tenantId, revenuePid, "month", dayKey);
    const revenue =
      revenueScope.kind === "none"
        ? null
        : prefs.dashboard.revenueRange === "month"
          ? monthRevenue
          : await revenueSummaryInTx(tx, tenantId, revenuePid, prefs.dashboard.revenueRange, dayKey);
    const bookingDays = opts.withBookingDays ? await bookingDaysInTx(tx, tenantId, arYear, arMonth - 1) : [];
    // CF2 (P-D): +1 sentencia en esta tx, 0 tx (C-PF8). Hoy AR (`dayWindow`, nunca el día del host), sin OS: la rama
    // de la obra social ni se evalúa con `includeInsurer: false`. `now` = la hora que muestra «Actualizado a las …».
    const cashToday = withCashToday
      ? cashTodayForDesk(await collectedLedgerInTx(tx, tenantId, dayWindow(dayKey), { includeInsurer: false }), now)
      : null;
    // PP-STAFF1 (R10, H-STAFF1-1): +1 sentencia (el Tenant) solo para quien tiene `tenant.sensitive`, y +1 más (su
    // descarte) solo si los dos plazos siguen en NULL. Para el resto de los roles, 0. No hay otra lectura del Tenant en
    // esta tx a la que sumarle las columnas (las entitlements salen del Actor).
    const portalWindowsNotice =
      caps.has("tenant.sensitive") && !actor.support
        ? await (async () => {
            const t = await tx.tenant.findFirst({
              where: { id: tenantId },
              select: { portalCancelMinMinutes: true, portalRescheduleMinMinutes: true },
            });
            if (
              !t ||
              !portalWindowsNeedSetup({
                cancelMinMinutes: t.portalCancelMinMinutes,
                rescheduleMinMinutes: t.portalRescheduleMinMinutes,
              })
            ) {
              return false;
            }
            const d = await tx.dismissedReminder.findUnique({
              where: { tenantId_userId_reminderKey: { tenantId, userId: actor.userId, reminderKey: PORTAL_WINDOWS_NOTICE_KEY } },
              select: { dismissedUntil: true },
            });
            return !d || d.dismissedUntil <= new Date();
          })()
        : false;
    return {
      accessMap,
      clinicalScope,
      portalWindowsNotice,
      reminderDismissed: !!dismissed && dismissed.dismissedUntil > new Date(),
      // TP-3z: `myMp` = existe «Mi Mercado Pago» (cobros online prendidos): el menú de perfil ofrece el ítem solo así.
      ownPublicBooking: own
        ? { practitionerId: own.id, enabled: own.publicBookingEnabled, myMp: mpConnectMode() !== "off" }
        : null,
      ownHonorific: own?.honorific ?? null,
      monthRevenue,
      revenue,
      bookingDays,
      cashToday,
    };
  });

  const isFull = (id: string) => page.accessMap.get(id) === "full";
  // S14: la condición/título del plan es clínica → misma regla que
  // `planTitleFor` (full **y** `clinical.read`). Hoy full ⇒ clinical.read
  // (PD-13), pero si un rol nuevo rompiera esa implicación, la fila igual
  // sale sin dato clínico.
  const seesClinical = (id: string) => caps.has("clinical.read") && isFull(id);
  // `unstable_cache` serializa a JSON: en un hit las fechas vuelven como
  // string. Se rehidratan acá para que el cliente reciba `Date` de verdad.
  const toDate = (d: Date | string | null) => (d ? new Date(d) : null);

  // CF5-D (decisión 2): los KPIs de planes y el recordatorio, solo con `plans.manage`. Quien no lo tiene comparte la
  // entrada `"all"` del cache con el Titular: los números de planes se pisan con 0 acá, por request, y no viajan.
  const seesPlans = caps.has("plans.manage");
  const data: DashboardData = {
    ...counts,
    // CF5-ZF3 (ZB-11, decisión: ocultar): con `planes`, «Pacientes con plan en curso» también es de planes y viaja en 0.
    // En General ese KPI es «Pacientes atendidos» (turnos, no planes) y se queda.
    pinned: seesPlans
      ? counts.pinned
      : {
          ...counts.pinned,
          activePrograms: 0,
          nearingDischarge: 0,
          ...(withPlans ? { activePatients: 0 } : {}),
        },
    seesPlans,
    monthRevenue: page.monthRevenue,
    revenue: page.revenue,
    revenueScope: revenueScope.kind,
    cashToday: page.cashToday,
    // Se arma la fila campo por campo (no `...r`): los ids del autor del caso no viajan al cliente.
    recent: counts.recent.map((r) =>
      seesClinical(r.id)
        ? {
            id: r.id,
            name: r.name,
            // BC2 R-DASH (C-HCR2): `full` = DATOS; la condición es HC de su autor y sale solo si el resolver la deja ver
            // (autor ∪ AUTHOR/CUSTODY hacia mí). Ni el Titular, ni el a cargo, ni «todo el consultorio» suman nada.
            cond: recentCondFor(page.clinicalScope, r),
            sessionsDone: r.sessionsDone,
            sessionsTotal: r.sessionsTotal,
            nextBookingId: r.nextBookingId,
            nextBookingAt: toDate(r.nextBookingAt),
            nextBookingUpdatedAt: toDate(r.nextBookingUpdatedAt),
            access: "full" as const,
          }
        : {
            id: r.id,
            name: r.name,
            cond: "",
            sessionsDone: 0,
            sessionsTotal: 0,
            nextBookingId: null,
            nextBookingAt: toDate(r.nextBookingAt),
            nextBookingUpdatedAt: null,
            access: "basic" as const,
          }
    ),
    // Guest (sin paciente) = operable; con paciente básico → solo servicio.
    next: counts.next.map(({ patientId, serviceName, ...n }) =>
      !patientId || isFull(patientId) ? n : { ...n, tag: serviceName }
    ),
    // DIR-0: sin nombre real el saludo va sin nombre («Hola 👋»), no «Hola, Usuario».
    greetingName: greetingFirstName(actor.practitionerName),
    // CF5-D (decisión 3): «Lic.» de respaldo solo para quien atiende en Kine (`sesiones`, el criterio de la pantalla).
    greetingHonorific: greetingHonorific({
      honorific: page.ownHonorific,
      clinical: !actor.support && !!practitionerId && isClinicalMember(member ?? { role: "PRACTITIONER", clinical: true }),
      kine: modules.has("sesiones"),
    }),
    pinnedKpis: prefs.pinnedKpis,
    reminderDismissed: page.reminderDismissed,
    reminderKey,
    portalWindowsNotice: page.portalWindowsNotice,
    ownPublicBooking: page.ownPublicBooking,
  };
  return { data, preferences: prefs, bookingDays: page.bookingDays };
}

/**
 * CF2 (P-D → INT-P): la tarjeta «Cobrado hoy» es `cashTodayFrom` tal cual (`lib/caja-logic.ts`): desde INT-P la fila
 * ya trae a QUIÉN destina (`CashTodayRow.givenTo`, de la misma liquidación `desk`, sin OS ni ceros), así que no se
 * liquida dos veces. Puro, sobre los grupos ya leídos: 0 sentencias.
 */
function cashTodayForDesk(ledger: { groups: readonly CollectedGroup[]; plan: PlanLedger }, now: Date): DashboardCashToday {
  // PP-PLANPAY-b: con el reparto del pago del plan (P5) de la MISMA sentencia: la tarjeta es la caja `desk` de hoy.
  return cashTodayFrom(ledger.groups, now, ledger.plan);
}

// ──────────────────────────────────────────────────────────────────────
// S14r · Ingresos del período (Mes/Semana) — ver `lib/dashboard-revenue.ts`
// ──────────────────────────────────────────────────────────────────────

/**
 * Montos crudos de `[start, end)` para el tenant, o solo los turnos de
 * `practitionerId` (SR-D5I, scope `own`; `null` = todo el consultorio). El
 * legado, el manual y la OS filtran por el `Booking.practitionerId` ACTUAL del
 * turno: si un turno cobrado se reasigna, su plata se muda con él (decisión
 * documentada en `revenueScopeFor`). El cobro online filtra por su profesional
 * IMPUTADO (`OnlineCharge.practitionerId`, inmutable): un link sin turno no
 * tiene otro, y la plata entró a la cuenta de MP de ese profesional. Todo en la
 * tx del caller y con `tenantId` a mano en el WHERE: en prod la conexión tiene
 * BYPASSRLS y es la única barrera.
 *
 *   - MP legado: `Payment` PAID por `createdAt` (mismo criterio de fecha que
 *     tenía el widget; el webhook no emite el tag `dashboard`, entra por TTL).
 *   - MP online (T5, C-TP11): `OnlineCharge` PAID por `approvedAt` (la fecha
 *     en que MP aprobó, no la de alta del link: un link de octubre pagado en
 *     noviembre es plata de noviembre). Incluye las señas y los links SIN
 *     turno. Scope por el profesional IMPUTADO del cobro (`practitionerId` de
 *     la fila), que para un cobro con turno es el del turno al cobrar. REFUNDED
 *     no suma (la plata volvió).
 *   - Copagos a mano: `paymentStatus PAID` con `copagoPaidAt` en el período,
 *     NETOS de las señas que la recepción vio al cobrar (`settledAt <=
 *     copagoPaidAt`): con seña + resto en efectivo, «Pagado» cobró solo el
 *     resto (C-TP10) y la seña ya sumó en MP. Antes sumaba el copago entero
 *     (doble conteo) y con el filtro viejo de `Payment` el resto se perdía
 *     (hallazgo 4 de §25.2). Una seña acreditada DESPUÉS del cobro a mano no se
 *     resta: la recepción cobró el copago entero y esa seña es un reintegro
 *     pendiente en MP. Se excluyen el turno con `Payment` legado PAID (ya contó
 *     arriba) y el pagado TOTAL online (medio MERCADO_PAGO sin quién cobró: lo
 *     escribe el webhook, ya contó como online); con `COALESCE` porque un cobro
 *     de antes de M12 tiene el medio NULL y es manual. Los cobros marcados
 *     antes de M3a tienen `copagoPaidAt` NULL y no se cuentan: no hay una fecha
 *     de cobro confiable que inventarles (cabecera de la migración). El monto
 *     es `copagoCents`: al marcar cobrado, `setBookingCopagoPaid` congela el
 *     copago resuelto (Q8), así que en una fila con fecha nunca es null.
 *
 *   Las tres van en UNA sentencia (C-TP11; antes dos `aggregate`): sumar la
 *   fuente online no podía costar una sentencia más (`pf2-dashboard-budget`).
 *   - Cargos por ausencia cobrados a mano (BC3, C-AUS5): la rama única de
 *     `lib/caja-collected-sql.ts`, sumada a «a mano» (ver abajo).
 *   - Seña del plan cobrada a mano (CF6b, C-PSM10): ídem, con su rama única
 *     `manualPlanDepositCollectedItemsSql`; sumada a «a mano».
 *   - Obra social (BC3, C-4B; antes 2 consultas Prisma aparte): turnos con
 *     `insurerPaidAt` en el período × lo que pagó la OS (`insurerPaidCents`)
 *     o, si es NULL, el arancel (`Insurer.fixedFeeCents`) de la cobertura
 *     vigente del paciente (la última por id, como `resolvePatientBilling` y la
 *     tab Facturación) resuelto al leer (P11, D-4B-8). Mismo fragmento que Caja
 *     y Reportes, en la MISMA sentencia.
 */
// Gate de SR (SRZ): antes cada período abría 3 `runWithRls` en paralelo y
// `loadRevenue` pedía 2 períodos = 6 transacciones interactivas por llamada.
// Desde SR-D5I el mes corre EN PARALELO con los counts del dashboard (que ya
// abren las suyas), y con el pool chico la integración completa daba "Unable to
// start a transaction in the given time" (maxWait 2 s): el mismo riesgo en prod
// con varios usuarios a la vez. Ahora es UNA transacción por resumen, con las
// lecturas en serie adentro (en una tx interactiva comparten la conexión: el
// `Promise.all` no ganaba nada salvo conexiones). Mismas sentencias, 1 BEGIN.
async function revenueAmountsInTx(
  tx: DbClient,
  tenantId: string,
  start: Date,
  end: Date,
  withInsurer: boolean,
  practitionerId: string | null
): Promise<RevenueAmounts> {
  // `tenantId` a mano SIEMPRE; el profesional se suma encima, nunca lo reemplaza.
  // C-TP11 literal (enmienda TP-ZF1 M1: una seña reintegrada DESPUÉS del cobro a mano se sigue restando del manual —
  // la recepción cobró solo el resto y la seña ya salió de MP al reintegrarse; antes el manual volvía al copago entero y
  // Ingresos contaba de más). CF5 (M26, sesión EFF): el LATERAL va por el turno y el efecto EFECTIVOS del cobro
  // (`lib/online-charge-effective-sql.ts`) y «visto al cobrar» = `COALESCE(imputedAt, settledAt) <= copagoPaidAt`: un
  // cobro imputado a este turno antes del cobro a mano se resta como una seña; con `c."bookingId"` seguía en el turno de
  // origen y el manual del destino sumaba el copago entero (la plata dos veces). Mismo cambio en `collectedGroupsInTx`
  // (lib/caja-internal.ts): Caja total = Ingresos (`[CF2-PS2-2]`, `[CF5-EFF1]`). PP-PLANPAY-b: desde M28 el «cobrado de
  // antemano» (señas + asignaciones de pagos del plan vistas al cobrar) y la fila de un cobro online (P5-a: pago del plan
  // con la cuenta del consultorio → «Consultorio», no el profesional) salen de `lib/caja-collected-sql.ts`, el MISMO
  // helper que interpola Caja: la paridad ya no depende de copiar la SQL (`[PP-PLANPAY-b4]`). Los bordes viajan como ISO y se convierten a la hora de pared UTC de las columnas `timestamp(3)`
  // (mismo molde que `lib/booking-rooms-internal.ts`): un `Date` crudo dependería del TimeZone de la sesión.
  const $t = tenantId;
  const $prof = practitionerId;
  const $start = start.toISOString();
  const $end = end.toISOString();
  const S = Prisma.sql`(${$start}::timestamptz AT TIME ZONE 'UTC')`;
  const E = Prisma.sql`(${$end}::timestamptz AT TIME ZONE 'UTC')`;
  // BC3 [AUS-$] (C-AUS5): el cargo por ausencia cobrado A MANO es la rama `manualFeeCollectedItemsSql`, la MISMA que
  // interpolan Caja y Reportes (fila = el profesional del cargo, por `paidAt`, neta de la seña aplicada); suma en
  // «a mano». El cobrado por MP ya está en `onlineMp` (su link es un `OnlineCharge` PAID). C-4B [AUS-4B6]: la OS pasa de
  // Prisma (`groupBy` + `coverage.findMany`: no veía `insurerPaidCents`) a esta misma sentencia con
  // `insurerCollectedCentsSql` = `COALESCE(insurerPaidCents, arancel resuelto al leer)`, el fragmento de Caja y Reportes
  // (−1/−2 sentencias por período; sin OS, `withInsurer` false, la subconsulta ni se evalúa). `::bigint` + `Number`:
  // un `sum()::int` se desbordaba en $21,4 M por período (molde de `collectedLedgerInTx`).
  // CF6b [CF6-PSM-$] (C-PSM10): la seña del plan cobrada A MANO es la rama `manualPlanDepositCollectedItemsSql`, la
  // MISMA que interpolan Caja y Reportes (fila = el responsable al crearla, por `paidAt`); suma en «a mano», en la misma
  // sentencia (+0). Sus asignaciones a turnos ya restan del cobro a mano del turno (`manualCollectedNetCentsSql`); la
  // saldada por MP cuenta como el pago del plan en `onlineMp`.
  const [money] = await tx.$queryRaw<
    {
      legacyMp: bigint | number;
      onlineMp: bigint | number;
      manualNet: bigint | number;
      feeManual: bigint | number;
      depositManual: bigint | number;
      insurer: bigint | number;
    }[]
  >`
    SELECT
      COALESCE((SELECT sum(p."amountCents") FROM "Payment" p JOIN "Booking" b ON b."id" = p."bookingId"
         WHERE b."tenantId" = ${$t} AND (${$prof}::text IS NULL OR b."practitionerId" = ${$prof}) AND p."status" = 'PAID'
           AND p."createdAt" >= ${S} AND p."createdAt" < ${E}), 0)::bigint AS "legacyMp",
      COALESCE((SELECT sum(c."amountCents") FROM "OnlineCharge" c
         JOIN "MpAccount" ma ON ma."id" = c."mpAccountId" AND ma."tenantId" = c."tenantId"
         WHERE c."tenantId" = ${$t} AND (${$prof}::text IS NULL OR ${onlineChargeRowSql("c", "ma")} = ${$prof}) AND c."status" = 'PAID'
           AND c."approvedAt" >= ${S} AND c."approvedAt" < ${E}), 0)::bigint AS "onlineMp",
      COALESCE((SELECT sum(${manualCollectedNetCentsSql("b")}) FROM "Booking" b
         WHERE b."tenantId" = ${$t} AND (${$prof}::text IS NULL OR b."practitionerId" = ${$prof})
           AND b."copagoPaidAt" >= ${S} AND b."copagoPaidAt" < ${E}
           AND ${manualCollectedWhereSql("b")}), 0)::bigint AS "manualNet",
      COALESCE((SELECT sum(fm."cents") FROM ${manualFeeCollectedItemsSql($t, S, E)} fm
         WHERE (${$prof}::text IS NULL OR fm."pid" = ${$prof})), 0)::bigint AS "feeManual",
      COALESCE((SELECT sum(dm."cents") FROM ${manualPlanDepositCollectedItemsSql($t, S, E)} dm
         WHERE (${$prof}::text IS NULL OR dm."pid" = ${$prof})), 0)::bigint AS "depositManual",
      COALESCE((SELECT sum(${insurerCollectedCentsSql("b", $t)}) FROM "Booking" b
         WHERE ${withInsurer}::boolean AND b."tenantId" = ${$t} AND (${$prof}::text IS NULL OR b."practitionerId" = ${$prof})
           AND b."patientId" IS NOT NULL AND b."insurerPaidAt" >= ${S} AND b."insurerPaidAt" < ${E}), 0)::bigint AS "insurer"`;
  return {
    mpCents: Number(money?.legacyMp ?? 0) + Number(money?.onlineMp ?? 0),
    manualCents: Number(money?.manualNet ?? 0) + Number(money?.feeManual ?? 0) + Number(money?.depositManual ?? 0),
    insurerCents: Number(money?.insurer ?? 0),
  };
}

/**
 * Resumen del período AR del día `dayKey`, con el anterior para el "vs", en la tx que se le pase. PF2-a: lo usan
 * `loadRevenue` (el miss de `cachedRevenue`, con su propia tx) y la tx única de la carga de `/dashboard`.
 */
async function revenueSummaryInTx(
  tx: DbClient,
  tenantId: string,
  practitionerId: string | null,
  range: RevenueRange,
  dayKey: string
): Promise<RevenueSummary> {
  const p = revenuePeriod(range, new Date(localToARIso(`${dayKey}T00:00:00`)));
  const current = await revenueAmountsInTx(tx, tenantId, p.start, p.end, true, practitionerId);
  // Del anterior solo se compara el total (MP + copagos): la OS no entra en el "vs".
  const previous = await revenueAmountsInTx(tx, tenantId, p.prevStart, p.prevEnd, false, practitionerId);
  return summarizeRevenue(range, current, previous);
}

/** Resumen del período AR del día `dayKey` en su propia tx (miss de `cachedRevenue`). */
function loadRevenue(
  tenantId: string,
  practitionerId: string | null,
  range: RevenueRange,
  dayKey: string
): Promise<RevenueSummary> {
  return runWithRls(tenantId, (tx) => revenueSummaryInTx(tx, tenantId, practitionerId, range, dayKey));
}

/**
 * Cache por tenant + SCOPE + período + día AR, bajo el tag `dashboard` (lo
 * invalidan las mutaciones de turnos y cobros; el tag es por tenant y alcanza
 * a todos los scopes).
 *
 * SR-D5I: el scope va EXPLÍCITO en los `keyParts` (`revenueScopeKey`). Antes
 * la clave era `[tenantId, range, dayKey]`: con ingresos por profesional, A y
 * B compartirían la entrada y el segundo vería la plata del primero hasta el
 * TTL. Que Next también serialice los argumentos es un efecto del runtime, no
 * la barrera. Lo prueba `tests/integration/dashboard-revenue-scope.test.ts`
 * con un Map real (A → B → OWNER → A). El caller nunca pasa `none`.
 */
function cachedRevenue(
  tenantId: string,
  scope: Exclude<RevenueScope, { kind: "none" }>,
  range: RevenueRange,
  dayKey: string
): Promise<RevenueSummary> {
  const practitionerId = scope.kind === "own" ? scope.practitionerId : null;
  return unstable_cache(
    (t: string, pid: string | null, r: RevenueRange, k: string) => loadRevenue(t, pid, r, k),
    ["dashboard:revenue", tenantId, revenueScopeKey(scope), range, dayKey],
    { tags: [tags.dashboard(tenantId)], revalidate: ttl.micro }
  )(tenantId, practitionerId, range, dayKey);
}

/**
 * S14r: el widget de ingresos al cambiar Mes/Semana (mismo patrón que
 * `getSessionsChart`). Gate = el del resto del dashboard (`getActor`, tenant
 * del Actor y `where: { tenantId }` a mano adentro). No persiste la elección:
 * eso es `updateDashboardPrefs` (`lib/preferences.ts`), que la UI llama junto.
 *
 * SR-D5I: el scope sale del ACTOR (rol → capabilities), nunca de un parámetro
 * del cliente. Sin acceso (Secretaria) devuelve error sin consultar nada.
 */
export async function getRevenue(range: RevenueRange): Promise<ActionResult<RevenueSummary>> {
  const actor = await getActor();
  const parsed = RevenueRangeSchema.safeParse(range);
  if (!parsed.success) return { ok: false, error: "Período inválido." };
  const scope = revenueScopeFor(await memberCapabilitiesForActor(actor), actor.practitionerId);
  if (scope.kind === "none") return { ok: false, error: "No tenés acceso a los ingresos del consultorio." };
  return { ok: true, data: await cachedRevenue(actor.tenantId, scope, parsed.data, toARDateKey(new Date())) };
}

// ──────────────────────────────────────────────────────────────────────
// Sessions chart — refetchable from the client via range toggle
// ──────────────────────────────────────────────────────────────────────

export type ChartRange = LogicChartRange;

export type ChartBar = LogicChartBar;

/** Un balde del gráfico: rótulo y `[start, end)`. */
type ChartBucket = { label: string; start: Date; end: Date };

/** Los baldes del rango para el día AR de `now` (semana por día, mes por semana, 3 meses por mes calendario). */
function chartBuckets(range: ChartRange, now: Date): ChartBucket[] {
  const DAY_MS = 86_400_000;
  const nowKey = toARDateKey(now); // "YYYY-MM-DD" in AR

  if (range === "week") {
    const weekStart = startOfWeek(now); // AR Monday midnight
    return ["L", "M", "M", "J", "V", "S", "D"].map((label, i) => {
      const ds = new Date(weekStart.getTime() + i * DAY_MS);
      return { label, start: ds, end: new Date(ds.getTime() + DAY_MS) };
    });
  }

  if (range === "month") {
    const ym = nowKey.slice(0, 7); // "YYYY-MM" in AR
    const [my, mm] = ym.split("-").map(Number);
    const start = new Date(localToARIso(`${ym}-01T00:00:00`));
    const nextYm = mm === 12 ? `${my + 1}-01` : `${my}-${String(mm + 1).padStart(2, "0")}`;
    const end = new Date(localToARIso(`${nextYm}-01T00:00:00`));
    // Bucket by ISO-week within the month.
    const buckets: ChartBucket[] = [];
    let cur = new Date(start);
    let w = 1;
    while (cur < end) {
      const next = new Date(cur.getTime() + 7 * DAY_MS);
      buckets.push({ label: `S${w}`, start: cur, end: next < end ? next : end });
      cur = next;
      w++;
    }
    return buckets;
  }

  // 3m: bucket by AR calendar month for the last 3 months.
  const [cy, cm] = nowKey.slice(0, 7).split("-").map(Number); // cm is 1-based
  const buckets: ChartBucket[] = [];
  for (let i = 2; i >= 0; i--) {
    // Absolute 0-based month index, normalised across year boundaries.
    const abs = cy * 12 + (cm - 1) - i;
    const sy = Math.floor(abs / 12);
    const sm = abs % 12; // 0-based month
    const startYm = `${sy}-${String(sm + 1).padStart(2, "0")}`;
    const start = new Date(localToARIso(`${startYm}-01T00:00:00`));
    const nextYm = sm === 11 ? `${sy + 1}-01` : `${sy}-${String(sm + 2).padStart(2, "0")}`;
    const end = new Date(localToARIso(`${nextYm}-01T00:00:00`));
    buckets.push({
      label: start.toLocaleDateString("es-AR", { month: "short", timeZone: "America/Argentina/Buenos_Aires" }),
      start,
      end,
    });
  }
  return buckets;
}

export async function getSessionsChart(range: ChartRange): Promise<ChartBar[]> {
  const actor = await getActor();
  const now = new Date();
  // EV1-A: el gráfico cuenta TURNOS (Booking), no `Session`, en los dos
  // verticales. La enmienda EV0 lo apagaba sin el módulo `sesiones` y en
  // General la carga inicial (`weeklyBars`, también de turnos) mostraba datos
  // que se vaciaban al tocar "Semana/Mes/3 meses". Ahora General lo ve como
  // "Turnos" (rótulo en `SessionsChart`) con los mismos números que la carga
  // inicial; Kine no cambia.
  //
  // Mismo scope que `weeklyBars` (`_loadDashboardCounts`): antes esta action
  // contaba TODO el consultorio y un profesional sin «ver todo» veía sus turnos
  // en la carga inicial y los de todos al tocar "Semana".
  //
  // CF5-D: el scope es el MISMO token que los counts (`dashboardScopeToken`), resuelto en la misma tx. Antes salía de
  // `visibilityForActor` (una tx previa) y, para quien no atiende, daba barras en 0 como la carga inicial. Y es UNA tx
  // con UNA lectura del rango entero (antes, 3 meses = 3 tx en serie + la de visibilidad). Cada turno se clasifica con
  // `bookingOutcome`, igual que `weeklyBars`.
  const token = await countsScopeTokenFor(actor);
  const buckets = chartBuckets(range, now);
  const from = buckets[0].start;
  const to = buckets[buckets.length - 1].end;
  const rows = await runWithRls(actor.tenantId, async (tx) => {
    let scope: "all" | string = token;
    if (scopeNeedsSharedView(token)) {
      const t = await tx.tenant.findUnique({ where: { id: actor.tenantId }, select: { sharedPatientView: true } });
      scope = resolveDashboardScope(token, t?.sharedPatientView === true);
    }
    return tx.booking.findMany({
      where: { tenantId: actor.tenantId, ...bookingScopeWhere(scope), scheduledFor: { gte: from, lt: to } },
      select: { scheduledFor: true, status: true },
    });
  });
  return buckets.map((b) => countBookings(rows, b.start, b.end, b.label, now));
}

// ──────────────────────────────────────────────────────────────────────
// MiniCalendar nav — booking days for a given month
// ──────────────────────────────────────────────────────────────────────

/**
 * Días (del mes AR) con algún turno no cancelado, en la tx que se le pase. PF2-a: lo usan el miss de
 * `getMonthBookingDays` (navegación del mini-calendario, cacheada) y la tx única de la carga de `/dashboard`.
 */
async function bookingDaysInTx(tx: DbClient, tenantId: string, y: number, m: number): Promise<number[]> {
  // Anchor the month window to AR midnight so bookings in the AR
  // 21:00–24:00 edge of the first/last day aren't pulled from the
  // wrong calendar month (UTC host is +3h ahead of AR).
  const mm = String(m + 1).padStart(2, "0");
  const start = new Date(localToARIso(`${y}-${mm}-01T00:00:00`));
  const nextY = m === 11 ? y + 1 : y;
  const nextMM = String(m === 11 ? 1 : m + 2).padStart(2, "0");
  const end = new Date(localToARIso(`${nextY}-${nextMM}-01T00:00:00`));
  const rows = await tx.booking.findMany({
    where: {
      tenantId,
      scheduledFor: { gte: start, lt: end },
      status: { notIn: ["CANCELLED"] },
    },
    select: { scheduledFor: true },
  });
  const days = new Set<number>();
  // Derive the day-of-month in AR, not the host tz.
  for (const r of rows) days.add(Number(toARDateKey(r.scheduledFor).slice(8, 10)));
  return Array.from(days).sort((a, b) => a - b);
}

function isValidMonth(year: unknown, monthIndex0: unknown): boolean {
  return (
    Number.isInteger(year) &&
    Number.isInteger(monthIndex0) &&
    (year as number) >= 2000 &&
    (year as number) <= 2100 &&
    (monthIndex0 as number) >= 0 &&
    (monthIndex0 as number) <= 11
  );
}

export async function getMonthBookingDays(
  year: number,
  monthIndex0: number
): Promise<number[]> {
  const actor = await getActor();
  // HD-3: es una action (llamable con cualquier valor por RPC) y la clave de cache lleva `String(year)` /
  // `String(monthIndex0)`: sin validar, cada valor basura abría un slot nuevo por tenant y un mes fuera de rango
  // llegaba a Prisma como `Invalid Date`. Se valida ANTES de armar `unstable_cache`: entrada inválida → `[]` sin clave.
  if (!isValidMonth(year, monthIndex0)) return [];
  const fetcher = unstable_cache(
    async (tenantId: string, y: number, m: number): Promise<number[]> =>
      runWithRls(tenantId, (tx) => bookingDaysInTx(tx, tenantId, y, m)),
    ["booking-days", actor.tenantId, String(year), String(monthIndex0)],
    { tags: [tags.bookingDays(actor.tenantId)], revalidate: ttl.micro }
  );
  return fetcher(actor.tenantId, year, monthIndex0);
}
