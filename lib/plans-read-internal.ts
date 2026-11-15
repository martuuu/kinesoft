import { displayMemberName } from "@/lib/display-name";
import "server-only";
import { Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import type { Capability, PatientAccessLevel } from "@/lib/capabilities";
import { canSeePlanAuthorization, planTitleFor } from "@/lib/plan-authz-internal";
import { isLinkedProgram, planSessionOrdinals } from "@/lib/plan-display";
import { dbDateToDayKey } from "@/lib/availability/day";
import { toARDateKey } from "@/lib/datetime-ar";
import type { PlanScheduleV1 } from "@/lib/plans-types";
import { clinicalVisible, isCustodianOf, isPlanTeam, nullIfHidden, sessionClinicalVisible } from "@/lib/clinical-visibility-logic";
import { custodyAuthorDepartedSql } from "@/lib/clinical-visibility-internal";
import type { ClinicalScope } from "@/lib/clinical-visibility-types";
import { PLAN_READ_COPY } from "@/lib/plans-read-types";
import { PLAN_READ_SELECT, balanceOf, loadPlansInTx, type RawPlan } from "@/lib/plans-read-load-internal";
// BC2 W2 (W2-REV-1): la carga y el saldo viven en un archivo sin el resolver (el portal los usa y no puede alcanzar
// `lib/clinical-*`, [FC-1e]); se re-exportan acá para que el resto de los callers no cambie.
export { PLAN_READ_SELECT, balanceOf, loadPlansInTx, type RawPlan };
import type {
  PlanAuthorizationDTO,
  PlanBalanceDTO,
  PlanClinicalView,
  PlanDetailDTO,
  PatientPlanBalances,
  PlanDTO,
  PlanHeaderDTO,
  PlanReadResult,
  PlanReadLevel,
  PlanSessionDTO,
  PlanSessionState,
  SchedulablePlanSession,
} from "@/lib/plans-read-types";

/**
 * Proyección de lecturas de Planes (S14, ES2b P2.0), server-only.
 *
 * Una sola query por lista de planes (`PLAN_READ_SELECT`) y la proyección en
 * memoria, en vez de una query por "sin turno", otra por ordinal y otra por
 * saldo: así la PlanCard, `/planes`, el saldo y el modal de agenda derivan
 * todo de las MISMAS filas y no pueden contradecirse (el "sin turno" de la
 * card y el del filtro de `/planes` son la misma función).
 *
 * Los gates de escritura viven en `lib/plan-authz-internal.ts` (P2-C1) y acá
 * solo se consumen (`planTitleFor`, `canSeePlanAuthorization`). El nivel de
 * LECTURA (`planReadLevel`) es la regla de §5 "Lecturas" y vive acá porque
 * P2-C1 no la publicó como función; está escrita con los mismos predicados
 * positivos (`=== 'full'`) para no abrirle nada al nivel `admin` de PD-13.
 *
 * BC2 · R-PLAN (W2, C-HCR6 + D-HCR-5). Un plan tiene dos partes:
 *   - OPERATIVA (sesiones, fechas, título, cantidad de ejercicios, cuota, saldo, autorización): la ve un profesional
 *     con DATOS `full` del paciente (C-HCR1) y, además, el EQUIPO del plan y quien tenga un turno del plan aunque su
 *     acceso al paciente sea `basic` (`planAccessFor`). El título es operativo para los profesionales y sigue oculto
 *     para los no clínicos (`planTitleFor`, D-HCR-5).
 *   - CLÍNICA (`TreatmentProgram.notes`, `Session.notes`): solo con el scope del resolver único (C-HCR3):
 *     equipo = responsable (o el a cargo si el plan es legacy) ∪ grants `PLAN` ∪ custodio, más quien lee por el
 *     `AUTHOR` del responsable; el suplente ve solo las sesiones que escribió. Se nulifica ACÁ, en el server. Sin scope
 *     (un caller que todavía no lo pasa) lo clínico sale `null`: el lado seguro.
 */

// ─── Nivel de lectura (§5 "Lecturas") ────────────────────────────────────────

/**
 * - `full`: acceso full **y** `clinical.read` (= `planTitleFor` devuelve el
 *   título): DTO completo.
 * - `admin`: proyección administrativa (título null; sin notas, ejercicios,
 *   EVA ni cuotas por sesión) para
 *     · `plans.schedule` + (full o `agenda.operateAll`): la Secretaria agenda
 *       sesiones (misma regla que `assertPlanScheduleInTx`);
 *     · `billing.manage`: Facturación ve el saldo y la autorización (E2).
 * - `null`: nada. Un PRACTITIONER en acceso básico tiene `plans.schedule` pero
 *   ni full ni `operateAll`: no ve planes de pacientes ajenos (su acceso básico
 *   es solo el directorio). `none` = paciente de otro tenant o inexistente.
 */
export function planReadLevel(caps: ReadonlySet<Capability>, access: PatientAccessLevel): PlanReadLevel | null {
  if (access === "none") return null;
  if (access === "full" && caps.has("clinical.read")) return "full";
  if (caps.has("plans.schedule") && (access === "full" || caps.has("agenda.operateAll"))) return "admin";
  if (caps.has("billing.manage")) return "admin";
  return null;
}

/** ¿El rol puede leer planes de ALGÚN paciente? Corta antes de tocar la base. */
export function canReadAnyPlan(caps: ReadonlySet<Capability>): boolean {
  return caps.has("clinical.read") || caps.has("plans.schedule") || caps.has("billing.manage");
}

// ─── Query ───────────────────────────────────────────────────────────────────

// ─── Proyección ──────────────────────────────────────────────────────────────

export type ProjectCtx = {
  caps: ReadonlySet<Capability>;
  /** Acceso EFECTIVO a este plan (`planAccessFor`): decide título y autorización. */
  access: PatientAccessLevel;
  level: PlanReadLevel;
  now: Date;
  /**
   * BC2 (C-HCR3/C-HCR6): scope del resolver para la parte CLÍNICA (notas del plan y de cada sesión). Ausente o `null`
   * → lo clínico sale `null` (lado seguro: un caller que no lo pasa no abre HC ajena).
   */
  scope?: ClinicalScope | null;
  /**
   * CZ-HC (ZB-21): sesiones «de suplente para confirmar» PARA QUIEN MIRA, ya resueltas por
   * `pendingConfirmationSessionIdsInTx`. Ausente → todas `false` (lado seguro: un caller que no la pide no inventa avisos).
   */
  pendingSessionIds?: ReadonlySet<string> | null;
};

// ─── «Pendiente de confirmar» (CZ-HC · ZB-21, C-HCR6) ───────────────────────

/** Alias de tabla del llamador que se interpola crudo: solo identificadores simples, nunca input del usuario. */
function sqlRef(ref: string): Prisma.Sql {
  if (!/^[a-z_][a-z0-9_]*$/i.test(ref)) throw new Error(`[plans-read] alias SQL inválido: ${ref}`);
  return Prisma.raw(ref);
}

/**
 * ¿`practitioner` es del EQUIPO del plan `tp` (C-HCR6)? = responsable (o el a cargo si el plan es legacy) ∪ grant `PLAN`
 * vivo sobre el plan ∪ custodio vivo del responsable cuyo autor ya no atiende (ZA-2). Es el MISMO criterio que
 * `planTeamInTx` (lib/clinical-grants-internal) y que `teamProgramIds` de `loadClinicalScope`, escrito como fragmento para
 * poder ir DENTRO de una sentencia que ya existe (+0, CZ-HC). Nunca NULL (COALESCE): un responsable NULL no hace a nadie
 * del equipo por accidente ni apaga el fragmento con un NULL que se propaga en un `NOT`.
 * `practitioner` es una expresión SQL (una columna o un parámetro); `tp`/`pa` son los alias del plan y su paciente.
 */
export function planTeamMemberSql(practitioner: Prisma.Sql, tpAlias: string, paAlias: string, tenantId: string): Prisma.Sql {
  const tp = sqlRef(tpAlias);
  const pa = sqlRef(paAlias);
  const responsible = Prisma.sql`COALESCE(${tp}."practitionerId", ${pa}."assignedPractitionerId")`;
  return Prisma.sql`COALESCE((${practitioner} = ${responsible}
    OR EXISTS (SELECT 1 FROM "ClinicalAccessGrant" czg
      WHERE czg."tenantId" = ${tenantId} AND czg."revokedAt" IS NULL AND czg."granteePractitionerId" = ${practitioner}
        AND ((czg.scope = 'PLAN' AND czg."programId" = ${tp}.id)
          OR (czg.scope = 'CUSTODY' AND czg."patientId" = ${tp}."patientId" AND czg."authorPractitionerId" = ${responsible}
              AND ${custodyAuthorDepartedSql(Prisma.sql`czg."authorPractitionerId"`, tenantId)})))), FALSE)`;
}

/**
 * «Pendiente de confirmar» de la sesión `s` (C-HCR6, literal: «El suplente escribe lo de su sesión y queda «Pendiente de
 * confirmar» hasta que lo confirma el responsable o un miembro del equipo»): tiene autor clínico, nadie la confirmó y el
 * autor NO es del equipo del plan. Booleano sin autor ni contenido. Es lo que ya calculaba la timeline (INT-W3) y
 * `getSessionDetail` (`!planTeam.has(author)`); ahora sale de UN fragmento para que las tres superficies no diverjan.
 */
export function sessionPendingConfirmationSql(sAlias: string, tpAlias: string, paAlias: string, tenantId: string): Prisma.Sql {
  const s = sqlRef(sAlias);
  return Prisma.sql`(${s}."clinicalAuthorPractitionerId" IS NOT NULL AND ${s}."clinicalConfirmedAt" IS NULL
    AND NOT ${planTeamMemberSql(Prisma.sql`${s}."clinicalAuthorPractitionerId"`, tpAlias, paAlias, tenantId)})`;
}

/**
 * La misma marca, pero SOLO para quien puede confirmar (CZ-HC, ZB-21: el aviso es una tarea, no un dato): `viewer`
 * del equipo del plan, distinto del autor (nunca se confirma lo propio, `Session_clinical_confirm_check`). El llamador
 * ya decidió en JS que lee HC y tiene el módulo Planes (`canConfirmAnySession`); si no, ni arma esto (`FALSE` literal).
 */
export function sessionPendingForViewerSql(
  viewerPractitionerId: string,
  sAlias: string,
  tpAlias: string,
  paAlias: string,
  tenantId: string
): Prisma.Sql {
  const s = sqlRef(sAlias);
  return Prisma.sql`(${sessionPendingConfirmationSql(sAlias, tpAlias, paAlias, tenantId)}
    AND ${s}."clinicalAuthorPractitionerId" <> ${viewerPractitionerId}
    AND ${planTeamMemberSql(Prisma.sql`${viewerPractitionerId}`, tpAlias, paAlias, tenantId)})`;
}

/**
 * ¿Quien mira puede confirmar alguna sesión? `clinical.read` sin soporte y con profesional (el `canRead` del scope) ∧
 * módulo Planes (la barrera de `confirmSessionClinical`). Sin esto la marca es `false` sin consultar nada.
 */
export function canConfirmAnySession(i: {
  canRead: boolean;
  viewerPractitionerId: string | null;
  modules: ReadonlySet<string>;
}): i is { canRead: true; viewerPractitionerId: string; modules: ReadonlySet<string> } {
  return i.canRead && !!i.viewerPractitionerId && i.modules.has("planes");
}

/**
 * Sesiones «de suplente para confirmar» para quien mira, sobre planes YA cargados (`loadPlansInTx`). +0 sentencias en el
 * caso común: los candidatos salen en memoria de lo que ya se leyó (plan del que soy equipo, sesión viva con autor
 * clínico que no soy yo ni el responsable y, si la fila trae `clinicalConfirmedAt`, sin confirmar). Solo si queda alguno
 * se hace UNA sentencia para mirar si su autor es del equipo (grants `PLAN` y custodia de OTROS profesionales, que el
 * scope del actor no trae). Por qué no va en `PLAN_READ_SELECT`: Prisma 5 sin `relationJoins` emite una sentencia por
 * relación, así que leer los grants del plan sumaría una SIEMPRE (también en el portal, que comparte el select).
 */
export async function pendingConfirmationSessionIdsInTx(
  tx: DbClient,
  tenantId: string,
  scope: ClinicalScope | null | undefined,
  plans: readonly RawPlan[]
): Promise<ReadonlySet<string>> {
  const none: ReadonlySet<string> = new Set();
  if (!scope || !canConfirmAnySession(scope)) return none;
  const me = scope.viewerPractitionerId;
  const candidates: string[] = [];
  for (const p of plans) {
    if (!isPlanTeam(scope, p.patientId, p.id)) continue;
    const responsible = p.practitionerId ?? p.patient.assignedPractitionerId ?? null;
    for (const s of p.sessions) {
      const author = s.clinicalAuthorPractitionerId;
      if (s.archivedAt != null || !author || author === me || author === responsible) continue;
      // `clinicalConfirmedAt` viene en `PLAN_READ_SELECT` (+0): una sesión ya confirmada no es candidata y no cuesta la
      // sentencia de abajo (que igual lo vuelve a mirar en SQL).
      if (s.clinicalConfirmedAt != null) continue;
      candidates.push(s.id);
    }
  }
  if (candidates.length === 0) return none;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT s.id
      FROM "Session" s
      JOIN "TreatmentProgram" tp ON tp.id = s."programId" AND tp."tenantId" = ${tenantId}
      JOIN "Patient" pa ON pa.id = tp."patientId" AND pa."tenantId" = ${tenantId}
     WHERE s.id = ANY(${candidates}::text[])
       AND ${sessionPendingForViewerSql(me, "s", "tp", "pa", tenantId)}`;
  return new Set(rows.map((r) => r.id));
}

// ─── Acceso por plan (BC2 · C-HCR6) ──────────────────────────────────────────

/** Lo que `planAccessFor` mira de un plan (todo viene en `PLAN_READ_SELECT`: +0 sentencias). */
export type PlanAccessRow = {
  id: string;
  patientId: string;
  /** Turnos del plan (los de `PLAN_READ_SELECT`). Ausente = el caller ya lo resolvió en `bookedWithViewer`. */
  bookings?: ReadonlyArray<{ practitionerId: string; status: string }>;
  /** «Tengo un turno no cancelado del plan», contado por el caller en su propia sentencia (`getPlanHistory`). */
  bookedWithViewer?: boolean;
  sessions: ReadonlyArray<{ practitionerId: string; clinicalAuthorPractitionerId: string | null }>;
};

/**
 * «Quien tenga un turno del plan» (C-HCR6): un turno NO cancelado del plan conmigo (NO_SHOW cuenta, como en C-HCR1),
 * una sesión del plan a mi nombre o una sesión cuya parte clínica escribí (el suplente). Solo ids del plan ya leído.
 */
export function hasPlanTurn(p: PlanAccessRow, practitionerId: string | null): boolean {
  if (!practitionerId) return false; // IAM-4a: nunca `null === null`
  return (
    p.bookedWithViewer === true ||
    (p.bookings ?? []).some((b) => b.practitionerId === practitionerId && b.status !== "CANCELLED") ||
    p.sessions.some((s) => s.practitionerId === practitionerId || s.clinicalAuthorPractitionerId === practitionerId)
  );
}

/**
 * Acceso EFECTIVO de un profesional a la parte OPERATIVA de un plan (C-HCR6): sus DATOS del paciente (C-HCR1) o, si son
 * `basic`, `full` cuando es del EQUIPO del plan o tiene un turno del plan. Solo amplía a quien lee HC (`scope.canRead`:
 * `clinical.read` + profesional; nunca Secretaria, Facturación, Titular sin agenda ni soporte, C-HCR10). `none`
 * (paciente de otro consultorio) queda `none`. NO abre lo clínico: eso es `planNotesFor` / `sessionNotesFor`.
 */
export function planAccessFor(
  scope: ClinicalScope | null | undefined,
  p: PlanAccessRow,
  access: PatientAccessLevel
): PatientAccessLevel {
  if (access === "none" || access === "full" || !scope?.canRead) return access;
  if (isPlanTeam(scope, p.patientId, p.id) || hasPlanTurn(p, scope.viewerPractitionerId)) return "full";
  return access;
}

/**
 * Contexto de proyección de UN plan (nivel según el acceso efectivo), o `null` si el actor no lo lee. Lo usan
 * `lib/plans-read.ts` y el perfil del paciente (`lib/patient-profile-loader.ts`, R-PAT) para no divergir.
 */
export function planProjectCtxFor(
  v: {
    caps: ReadonlySet<Capability>;
    access: PatientAccessLevel;
    scope: ClinicalScope | null;
    now: Date;
    /** CZ-HC (ZB-21): `pendingConfirmationSessionIdsInTx`. Ausente → ninguna sesión «para confirmar». */
    pendingSessionIds?: ReadonlySet<string> | null;
  },
  p: PlanAccessRow
): ProjectCtx | null {
  const access = planAccessFor(v.scope, p, v.access);
  const level = planReadLevel(v.caps, access);
  return level ? { caps: v.caps, access, level, now: v.now, scope: v.scope, pendingSessionIds: v.pendingSessionIds ?? null } : null;
}

/**
 * ¿Puede haber ALGÚN plan del paciente que el actor lea? Corta antes de cargar planes (mismo «forbidden» que antes)
 * salvo que lea HC: ahí el equipo o un turno del plan pueden abrir un plan con acceso `basic`.
 */
export function mayReadPatientPlans(
  caps: ReadonlySet<Capability>,
  access: PatientAccessLevel,
  scope: ClinicalScope | null
): boolean {
  if (access === "none") return false;
  return planReadLevel(caps, access) !== null || !!scope?.canRead;
}

/** `TreatmentProgram.notes` (clínico, C-HCR6): equipo ∪ AUTHOR del responsable. Nunca en `admin`. */
export function planNotesFor(p: Pick<RawPlan, "id" | "patientId" | "notes">, ctx: ProjectCtx): string | null {
  const visible =
    ctx.level === "full" && !!ctx.scope && clinicalVisible(ctx.scope, { kind: "planClinical", patientId: p.patientId, programId: p.id });
  return nullIfHidden(visible, p.notes);
}

/** `Session.notes` (clínico, C-HCR6): lectores del plan ∪ autor clínico de la sesión (el suplente ve lo suyo). */
function sessionNotesFor(
  p: Pick<RawPlan, "id" | "patientId">,
  s: { notes: string | null; clinicalAuthorPractitionerId: string | null },
  ctx: ProjectCtx
): string | null {
  const visible =
    ctx.level === "full" &&
    !!ctx.scope &&
    sessionClinicalVisible(ctx.scope, { patientId: p.patientId, programId: p.id, clinicalAuthorPractitionerId: s.clinicalAuthorPractitionerId });
  return nullIfHidden(visible, s.notes);
}

type RawSession = RawPlan["sessions"][number];

/** R-LEGACY (§2.3): `schedule` no nulo o algún turno con `programId`. */
export function isRawPlanLinked(p: Pick<RawPlan, "schedule" | "bookings">): boolean {
  return isLinkedProgram({ hasSchedule: p.schedule != null, hasLinkedBooking: p.bookings.length > 0 });
}

function sessionState(s: RawSession, now: Date): PlanSessionState {
  if (s.archivedAt) return "archived";
  if (s.completedAt) return "done";
  const active = s.bookings[0];
  if (!active) return "unbooked";
  return active.scheduledFor.getTime() <= now.getTime() ? "overdue" : "booked";
}

/**
 * Día de una sesión para comparar con la autorización (dayKeys AR, §2.6).
 * Excepción legacy (§2.5): las sesiones del alta vieja quedaron a 00:00Z y
 * cuentan por su fecha UTC; con `toARDateKey` caerían el día anterior. Solo
 * en planes NO vinculados y solo a medianoche UTC exacta: un plan vinculado
 * nunca escribe a 00:00Z (sus sesiones son instantes reales del motor).
 */
export function sessionDayKey(scheduledFor: Date, linked: boolean): string {
  if (!linked && scheduledFor.getUTCHours() === 0 && scheduledFor.getUTCMinutes() === 0 && scheduledFor.getUTCSeconds() === 0) {
    return scheduledFor.toISOString().slice(0, 10);
  }
  return toARDateKey(scheduledFor);
}

/**
 * La vigente con usadas/agendadas (E2). Usadas = realizadas con fecha AR ≥
 * `startsOn`; agendadas = vivas sin cerrar con turno activo ≥ `startsOn`.
 * Fechas de la orden con `dbDateToDayKey` (slice UTC de un `@db.Date`).
 */
export function authorizationOf(p: RawPlan, linked: boolean): PlanAuthorizationDTO | null {
  const a = p.authorizations[0];
  if (!a) return null;
  const startsOn = dbDateToDayKey(a.startsOn);
  let used = 0;
  let scheduled = 0;
  for (const s of p.sessions) {
    if (s.archivedAt) continue;
    if (s.completedAt) {
      if (sessionDayKey(s.scheduledFor, linked) >= startsOn) used += 1;
    } else if (s.bookings[0] && toARDateKey(s.bookings[0].scheduledFor) >= startsOn) {
      scheduled += 1;
    }
  }
  return {
    id: a.id,
    code: a.code,
    authorizedSessions: a.authorizedSessions,
    startsOn,
    expiresOn: dbDateToDayKey(a.expiresOn),
    used,
    scheduled,
  };
}

function practitionerName(p: RawPlan): string | null {
  const u = p.practitioner?.user;
  return u ? displayMemberName(u.fullName) : null; // DIR-0: nunca el email
}

/**
 * Sesiones proyectadas + agregados. Ordinal M13 (`planSessionOrdinals`: por
 * fecha entre las vivas, empate por `index`); "sin turno" = `unbooked` en un
 * plan vinculado (R-LEGACY).
 */
function sessionsOf(p: RawPlan, ctx: ProjectCtx, linked: boolean) {
  const ordinals = planSessionOrdinals(p.sessions);
  const full = ctx.level === "full";
  const sessions: PlanSessionDTO[] = p.sessions.map((s) => {
    const state = sessionState(s, ctx.now);
    const b = s.bookings[0];
    return {
      id: s.id,
      index: s.index,
      ordinal: ordinals.get(s.id) ?? null,
      state,
      sinTurno: linked && state === "unbooked",
      scheduledFor: s.scheduledFor,
      completedAt: s.completedAt,
      archivedAt: s.archivedAt,
      booking: b ? { id: b.id, scheduledFor: b.scheduledFor, status: b.status, updatedAt: b.updatedAt } : null,
      // Título de la sesión: misma regla que el del plan (operativo para los profesionales, D-HCR-5).
      title: planTitleFor(ctx.caps, ctx.access, s.title),
      // BC2 (C-HCR6): clínico → resolver; el suplente ve lo que escribió, no las otras sesiones.
      notes: sessionNotesFor(p, s, ctx),
      priceCents: full ? s.priceCents : null,
      exerciseCount: full ? s._count.exercises : null,
      // CZ-HC (ZB-21): solo `full` y solo lo que ya resolvió `pendingConfirmationSessionIdsInTx` para quien mira (equipo
      // del plan). Sin autor ni texto: la tarjeta dice «N sesiones de suplente para confirmar», nada más.
      pendingConfirmation: full && (ctx.pendingSessionIds?.has(s.id) ?? false),
    };
  });
  return { sessions, ordinals };
}

export function projectHeader(p: RawPlan, ctx: ProjectCtx): PlanHeaderDTO & { _sessions: PlanSessionDTO[] } {
  const linked = isRawPlanLinked(p);
  const { sessions } = sessionsOf(p, ctx, linked);
  const live = sessions.filter((s) => s.archivedAt == null);
  const next = live
    .filter((s) => s.state === "booked" && s.booking)
    .sort((a, b) => a.booking!.scheduledFor.getTime() - b.booking!.scheduledFor.getTime())[0];
  return {
    id: p.id,
    patientId: p.patientId,
    level: ctx.level,
    discipline: p.discipline,
    status: p.status,
    archivedAt: p.archivedAt,
    linked,
    title: planTitleFor(ctx.caps, ctx.access, p.title),
    practitionerId: p.practitionerId,
    practitionerName: practitionerName(p),
    serviceId: p.serviceId,
    serviceName: p.service?.name ?? null,
    locationId: p.locationId,
    totalLive: live.length,
    done: live.filter((s) => s.state === "done").length,
    sinTurno: live.filter((s) => s.sinTurno).length,
    nextSession: next ? { sessionId: next.id, ordinal: next.ordinal!, at: next.booking!.scheduledFor } : null,
    updatedAt: p.updatedAt,
    createdAt: p.createdAt,
    _sessions: sessions,
  };
}

/**
 * BC2 W3 (U-PLAN, C-HCR6): banderas del equipo para la UI. Mismas reglas que `planTeamInTx` (equipo) y
 * `shareClinicalPlan` (responsable, o el a cargo si es legacy, o su custodio; con el módulo Planes). Solo del scope ya
 * cargado: +0 sentencias. La UI las usa para ofrecer; el server vuelve a chequear al escribir.
 */
export function planClinicalFor(
  p: Pick<RawPlan, "id" | "patientId" | "practitionerId"> & { patient: { assignedPractitionerId: string | null } },
  ctx: ProjectCtx
): PlanClinicalView {
  const s = ctx.scope;
  if (ctx.level !== "full" || !s?.canRead) return { team: false, canShare: false };
  const me = s.viewerPractitionerId;
  // = `planResponsibleOf` (lib/clinical-grants-types): copiado y no importado para no arrastrar ese módulo (y su zod)
  // al grafo de /pacientes/[id] ([HCR-UPAT5]). Responsable del plan, o el a cargo si es legacy.
  const responsible = p.practitionerId ?? p.patient.assignedPractitionerId ?? null;
  const canShare =
    !!me && !!responsible && s.modules.has("planes") && (me === responsible || isCustodianOf(s, p.patientId, responsible));
  return { team: isPlanTeam(s, p.patientId, p.id), canShare };
}

/**
 * DTO de la PlanCard. La autorización (E2) se agrega SOLO si el actor la
 * puede ver: si no, la clave no existe (no `undefined`, no `null`), así un
 * `JSON.stringify` o un spread en la UI no pueden filtrarla.
 */
export function projectPlan(p: RawPlan, ctx: ProjectCtx): PlanDTO {
  const { _sessions, ...header } = projectHeader(p, ctx);
  const dto: PlanDTO = {
    ...header,
    notes: planNotesFor(p, ctx),
    pricingMode: p.pricingMode,
    balance: balanceOf(p),
    sessions: _sessions,
  };
  if (canSeePlanAuthorization(ctx.caps, ctx.access)) {
    dto.authorization = authorizationOf(p, header.linked);
  }
  if (ctx.level === "full") dto.clinical = planClinicalFor(p, ctx);
  return dto;
}

/** `getPlanDetail` (solo `full`). */
export function projectPlanDetail(p: RawPlan, ctx: ProjectCtx): PlanDetailDTO {
  if (ctx.level !== "full") throw new Error("projectPlanDetail: solo nivel full");
  return {
    ...projectPlan(p, ctx),
    // `schedule` lo escribe solo el motor (validado con PlanScheduleV1Schema).
    schedule: (p.schedule ?? null) as PlanScheduleV1 | null,
    durationMin: p.durationMin,
    templateId: p.templateId,
    pricePerSessionCents: p.pricePerSessionCents,
    totalPriceCents: p.totalPriceCents,
  };
}

/**
 * Planes + saldos de UN paciente, por plan (BC2, C-HCR6). Única proyección para `getPatientPlans`,
 * `getPatientPlanBalances` y el perfil (`patientPlansAndBalancesInTx`, R-PAT): reciben las MISMAS filas y no pueden
 * divergir (paridad de `pf2-profile-budget`).
 *   - Cada plan sale con SU contexto (`planProjectCtxFor`): con acceso `basic`, solo los planes del equipo o con turno
 *     del actor; lo clínico por el scope.
 *   - `plans`: sin archivados salvo `includeArchived`. `balances`: todos (un plan cerrado puede seguir debiendo).
 *   - «forbidden» igual que antes de BC2: sin nivel por el paciente y sin ningún plan que el actor lea.
 */
export function projectPatientPlansAndBalances(
  all: readonly RawPlan[],
  v: {
    caps: ReadonlySet<Capability>;
    access: PatientAccessLevel;
    scope: ClinicalScope | null;
    now: Date;
    /** CZ-HC (ZB-21): `pendingConfirmationSessionIdsInTx(tx, tenantId, scope, all)`. */
    pendingSessionIds?: ReadonlySet<string> | null;
  },
  opts: { includeArchived?: boolean } = {}
): { plans: PlanReadResult<PlanDTO[]>; balances: PlanReadResult<PatientPlanBalances> } {
  const forbidden = { ok: false as const, error: PLAN_READ_COPY.forbidden };
  if (!mayReadPatientPlans(v.caps, v.access, v.scope)) return { plans: forbidden, balances: forbidden };
  const plans: PlanDTO[] = [];
  const balances: PatientPlanBalances = {
    plans: [],
    totals: { pendingCents: 0, creditCents: 0, collectedCents: 0, inProcessCents: 0 },
  };
  for (const p of all) {
    const ctx = planProjectCtxFor(v, p);
    if (!ctx) continue; // un plan que no lee (otro equipo, acceso `basic`): ni DTO, ni saldo, ni título
    if (opts.includeArchived || p.archivedAt == null) plans.push(projectPlan(p, ctx));
    const balance = balanceOf(p);
    balances.plans.push({ programId: p.id, discipline: p.discipline, status: p.status, title: planTitleFor(v.caps, ctx.access, p.title), balance });
    balances.totals.pendingCents += balance.pendingCents;
    balances.totals.creditCents += balance.creditCents;
    balances.totals.collectedCents += balance.collectedCents;
    balances.totals.inProcessCents += balance.inProcessCents;
  }
  const levelByPatient = planReadLevel(v.caps, v.access) !== null;
  return {
    plans: plans.length === 0 && !levelByPatient ? forbidden : { ok: true, data: plans },
    balances: balances.plans.length === 0 && !levelByPatient ? forbidden : { ok: true, data: balances },
  };
}

/**
 * Allowlist de `listSchedulablePlanSessions` (E1): se arma campo por campo.
 * Solo planes ACTIVE, no archivados y vinculados (el caller filtra en la
 * query; acá se vuelve a mirar `linked` por si un caller futuro no lo hace).
 * Sesiones vivas sin cerrar, con o sin turno (con turno = reprogramar).
 * `practitionerId`: el responsable del plan (ADR-003: el plan referencia
 * `(practitionerId, serviceId) + locationId`); si es null (legacy sin
 * backfill), el de la sesión.
 */
export function schedulableSessionsOf(p: RawPlan): SchedulablePlanSession[] {
  if (p.status !== "ACTIVE" || p.archivedAt != null || !isRawPlanLinked(p)) return [];
  const ordinals = planSessionOrdinals(p.sessions);
  const totalLive = ordinals.size;
  const out: SchedulablePlanSession[] = [];
  for (const s of p.sessions) {
    const ordinal = ordinals.get(s.id);
    if (ordinal == null || s.completedAt != null) continue;
    out.push({
      sessionId: s.id,
      programId: p.id,
      ordinal,
      totalLive,
      discipline: p.discipline,
      serviceId: p.serviceId,
      practitionerId: p.practitionerId ?? s.practitionerId,
      locationId: p.locationId,
      sinTurno: s.bookings.length === 0,
    });
  }
  return out.sort((a, b) => a.ordinal - b.ordinal);
}

// ─── Historial ───────────────────────────────────────────────────────────────

/**
 * Claves del payload de audit que pueden salir en el historial. Los payloads
 * son libres (`program.delete` guarda el título, otros podrían guardar notas):
 * con una allowlist, un payload nuevo con PHI no sale hasta que alguien lo
 * agrega acá a propósito.
 */
const HISTORY_DETAIL_KEYS = ["from", "to", "auto", "index", "fields"] as const;

export function historyDetail(payload: Prisma.JsonValue | null): Record<string, string | number | boolean | string[] | null> {
  const out: Record<string, string | number | boolean | string[] | null> = {};
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return out;
  for (const k of HISTORY_DETAIL_KEYS) {
    const v = (payload as Record<string, Prisma.JsonValue>)[k];
    if (v === undefined) continue;
    if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (Array.isArray(v) && v.every((x) => typeof x === "string")) out[k] = v as string[];
  }
  return out;
}
