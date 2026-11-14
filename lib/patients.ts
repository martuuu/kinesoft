"use server";

/**
 * Patient domain — server-only queries + Server Actions.
 *
 * Everything is scoped by the actor's tenantId. Reads use `prisma`
 * directly (with an explicit `where: { tenantId }`); writes also go
 * through `prisma` so we can attach computed fields. The Prisma client
 * extension in `lib/db.ts` is reserved for places where we don't want
 * to hand-write the scope (read queries from React Server Components).
 */
import { displayUserName } from "@/lib/display-name";
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { runWithRls } from "@/lib/rls";
import { bookablePractitionerWhere, isActorPractitioner } from "@/lib/practitioner-scope";
import { getActor, writableError, type Actor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { MODULE_DENIED_COPY, modulesFor } from "@/lib/tenant-modules";
import { canWriteClinical, type Capability, type PatientAccessLevel } from "@/lib/capabilities";
import { findUsablePayerPlan } from "@/lib/catalog-validate";
import { auditInTx } from "@/lib/audit";
import { restoreConflictCopy } from "@/lib/archive-logic";
import { logger } from "@/lib/logger";
import { notify, notifyTenantOwners } from "@/lib/notifications-internal";
import { getPractitionerPriceCentsInTx, resolveBookingCopagoCents } from "@/lib/billing-internal";
import { resolveInsurerName } from "@/lib/insurers-internal";
// P0-S02a (E0): `visibilityForActor` salió con `getPatient`, su único uso acá.
import { patientAccessFor, bulkPatientAccess, listPatientShares } from "@/lib/visibility";
import {
  billingPreviewSource,
  type BillingPreviewSource,
  patientBillableCountInTx,
  patientBookingsAllInTx,
  patientBookingsSummaryInTx,
  patientCoreInTx,
  type PatientBookingWithFee,
  resolvePatientBillingInTx,
  seesBookings,
} from "@/lib/patients-profile-internal";
import { clinicalWriteError, hcAccessError } from "@/lib/patient-access-internal";
// BC2 · R-PAT (C-HCR3): toda lectura clínica del perfil pasa por el resolver único.
import { loadClinicalScope } from "@/lib/clinical-visibility-internal";
import type { ClinicalScope } from "@/lib/clinical-visibility-types";
import { clinicalVisible, sessionClinicalVisible } from "@/lib/clinical-visibility-logic";
import { upsertAuthorSummaryInTx } from "@/lib/patient-clinical-summary-internal";
import { CLINICAL_SUMMARY_MAX, type PatientFullCore } from "@/lib/patient-clinical-summary-types";
import {
  activeCliniciansInTx,
  clinicalGrantFailure,
  createClinicalGrantInTx,
  isLiveGrantCollision,
  revokeClinicalGrantsInTx,
} from "@/lib/clinical-grants-internal";
import { env } from "@/lib/env";
import { issueAccessLink } from "@/lib/identity/access-link";
import { sendEmail } from "@/lib/email";
// Registra el sink de EmailLog (cada emisor de mails lo importa: ver lib/email/log.ts).
import "@/lib/email/log";
import { portalInviteEmail } from "@/lib/email/templates";
import { makePortalInviteToken } from "@/lib/portal-invite-token";
import { portalVincularPath } from "@/lib/portal-vincular-copy";
import type { EmailTransportName } from "@/lib/email/types";
import { emailEqualsFilter, sameEmail } from "@/lib/email-match";
import { hashKeyPart, rateLimitAll, rateLimitedMessage } from "@/lib/rate-limit";
import { NotificationKind } from "@prisma/client";
import {
  applyPatientArchivePlansInTx,
  PLAN_CANCEL_MONEY_COPY,
  PlanLifecycleStale,
  type PatientArchivePlansResult,
} from "@/lib/plans-lifecycle-internal";
import { listPatientsDirectory } from "@/lib/patients-list-internal";
import {
  CreatePatientAddressInput,
  PATIENT_ADDRESS_COPY,
  SetPatientAddressInput,
  addressFieldErrors,
  ADDRESS_ORIGIN_TOLERANCE_MS as ADDRESS_ORIGIN_WINDOW_MS,
  patientAddressOrigin,
  samePatientAddress,
  type PatientAddressOrigin,
  type PatientAddressRaw,
  type SetPatientAddressInputRaw,
} from "@/lib/patient-address";
import { patientAddressColumns, patientAddressFromColumns } from "@/lib/portal-pending-changes";
import { ProgramInvariantViolation } from "@/lib/plan-invariants-internal";
import { afterBookingsCommitted, type BookingChangeRef } from "@/lib/booking-events-internal";
// CF4 (PNP, D-CF4-2): push de «Paciente nuevo» / «Te asignaron un paciente». Sin VAPID vuelve con 0 sentencias y sin
// cargar `web-push`; nunca tira (contrato de lib/push-events-internal.ts).
import { notifyPatientPush } from "@/lib/push-events-internal";
import type { BookingChangeBy } from "@/lib/push-events-logic";
import { readOnlyFailure, withReadOnlyResult } from "@/lib/read-only-result";
import {
  DEFAULT_PATIENT_ARCHIVE_PLANS_ACTION,
  PATIENT_ARCHIVE_PLANS_ACTIONS,
  type PatientArchivePlansAction,
} from "@/lib/plans-lifecycle-state";
import {
  PatientCreate,
  PatientCreateOptions,
  PatientUpdate,
  PatientAdminUpdate,
  PATIENT_CLINICAL_KEYS,
  CoverageSet,
  normalizePatientDocumentId,
  type ActionResult,
  type PatientCreateInput,
  type PatientCreateOptionsInput,
  type PatientUpdateInput,
} from "@/lib/validation";

import type {
  ActivityEvent,
  PatientBookingFull,
  PatientCoreWithAccess,
  ListPatientsOptions,
  PatientsPage,
} from "@/lib/patients-types";

/**
 * HD-10 (PV §27): una PÁGINA del directorio (`?page=`, `PATIENTS_PAGE_SIZE` filas) con `total`, `totals` de los pills
 * y `page`/`pageCount` ya recortados. La implementación (dos fases en una `runWithRls`) vive en
 * `lib/patients-list-internal.ts` (server-only) porque el export CSV usa la misma lectura SIN paginar y esa vía no
 * tiene que ser un endpoint RPC (toda export de este archivo lo es).
 */
/**
 * CF4 (diseño A.4): quién hizo el cambio, para que el aviso no le llegue a esa persona. Mismo armado en todos los
 * writers. Función local (no exportada): un archivo `"use server"` exporta solo funciones async.
 */
function changeBy(actor: { userId?: string | null; practitionerId?: string | null }): BookingChangeBy {
  return { userId: actor.userId ?? null, practitionerId: actor.practitionerId ?? null };
}

export async function listPatients(opts: ListPatientsOptions = {}): Promise<PatientsPage> {
  return listPatientsDirectory(opts, "page");
}

/**
 * L9: `plansAction` llega por RPC sin tipo: lo que no sea `pause`/`cancel` se
 * rechaza (null) antes de abrir la tx. Ausente = default `pause`.
 */
function parsePlansAction(v: unknown): PatientArchivePlansAction | null {
  if (v === undefined || v === null) return DEFAULT_PATIENT_ARCHIVE_PLANS_ACTION;
  return (PATIENT_ARCHIVE_PLANS_ACTIONS as readonly unknown[]).includes(v) ? (v as PatientArchivePlansAction) : null;
}

/** Rechazos de L9 que hicieron rollback del archivado entero → resultado, no 500. */
function patientArchivePlansRejection(e: unknown): { ok: false; error: string } | null {
  if (e instanceof PlanLifecycleStale) {
    return { ok: false, error: "Un plan del paciente cambió mientras lo archivabas. Probá de nuevo." };
  }
  if (e instanceof ProgramInvariantViolation) {
    return { ok: false, error: "Un plan del paciente tiene datos inconsistentes y no se pudo archivar. Ya avisamos al equipo técnico." };
  }
  return null;
}

/**
 * PP-W3F7 (M5 del revisor de W3): «cancelar planes» al archivar pasa por P7 (cancela también los futuros con plata
 * propia y anula sus links vivos). Lo mismo que `changePlanStatus` hace con su resultado: el aviso «Plata a resolver»
 * (sin él la recepción no se enteraba de que quedaron señas o cobros para devolver) y el vencimiento de las
 * preferencias DESPUÉS del commit (sin él, el link anulado seguía pagable en MP hasta vencer solo).
 */
function patientArchiveMoneyNotice(plans: PatientArchivePlansResult | null): string | undefined {
  const n = plans?.moneyToResolve.length ?? 0;
  return n > 0 ? PLAN_CANCEL_MONEY_COPY.moneyToResolve(n) : undefined;
}

/** Best effort y nunca tira: el archivado ya quedó; un link anulado igual lo rechazan el guard y el consumidor. */
async function expireArchivedPlanCharges(tenantId: string, chargeIds: readonly string[]): Promise<void> {
  if (chargeIds.length === 0) return;
  // `import()` dentro de la cadena (como `toggleBilling`): el cliente de MP no entra al grafo de cada importador de
  // este módulo, y si no carga cae al mismo `catch`.
  await import("@/lib/mp-connect/account-client")
    .then((m) => m.expirePreferencesBestEffort(tenantId, [...chargeIds]))
    .catch((err) =>
      logger.warn("patient.archive: no se pudieron vencer las preferencias de los links anulados", {
        tenantId,
        err: err instanceof Error ? err.message : String(err),
      })
    );
}

/**
 * Archivar / desarchivar.
 *
 * A2b-S-vis (30-sep) — gate `full`: archivar se trata como mutación de la
 * ficha, no como tarea administrativa libre. Saca al paciente del directorio
 * y de los buscadores de TODO el equipo, así que un profesional con acceso
 * básico (solo ver) no puede hacerlo sobre un paciente ajeno. OWNER/ADMIN
 * siempre tienen `full`, así que la parte administrativa queda cubierta sin
 * un caso aparte; el profesional asignado o con share también puede.
 */
// BO3-F: el cuerpo va en `setPatientArchivedImpl`; el wrapper convierte el ReadOnlyModeError (modo lectura / soporte)
// en `{ ok:false, error }` para que en prod Next no redacte el mensaje (lib/read-only-result.ts).
export async function setPatientArchived(
  ...args: Parameters<typeof setPatientArchivedImpl>
): Promise<ActionResult & { notice?: string }> {
  return withReadOnlyResult(() => setPatientArchivedImpl(...args));
}

async function setPatientArchivedImpl(input: {
  id: string;
  archived: boolean;
  /**
   * L9 (P2-S15): qué pasa con sus planes vivos al ARCHIVAR. Opcional, default
   * `pause` (ACTIVE → PAUSED sin tocar turnos): los callers de antes no
   * cambian. `cancel` = CANCELLED con los futuros impagos cancelados.
   */
  plansAction?: PatientArchivePlansAction;
}): Promise<ActionResult & { notice?: string }> {
  const actor = await getActor();
  const plansAction = parsePlansAction(input.plansAction);
  if (!plansAction) return { ok: false, error: "Acción sobre los planes inválida." };
  let outcome: { denied: string | null; refs: BookingChangeRef[]; plans: PatientArchivePlansResult | null };
  try {
    outcome = await runWithRls(actor.tenantId, async (tx) => {
      const err = await hcAccessError(actor, input.id, tx);
      if (err) return { denied: err, refs: [], plans: null };
      // L9 antes del UPDATE del paciente: `lockPlanPatient` va primero (C2 (0)).
      const plans = input.archived
        ? await applyPatientArchivePlansInTx(tx, actor, { patientIds: [input.id], action: plansAction, now: new Date() })
        : null;
      // ES4-Z (M1, decisión con default): archivar DESVINCULA la cuenta del portal. Una ficha archivada con `userId`
      // ocupaba el único (tenantId, userId): la persona no podía vincular una ficha nueva en ese consultorio (el CAS
      // daba P2002 → «conflict») y tampoco veía la archivada. Reactivar no re-vincula (D-ARC-17): lo hace el próximo
      // login o una invitación.
      // BC4 (C-ARC7/C-ARC8): el desvínculo deja RASTRO (`portalUnlinkedUserId/At`) y el audit lleva el userId (es un id,
      // no PHI): sin él no se sabía a qué cuenta pertenecía la ficha. Una sentencia, como el `updateMany` de antes: el
      // rastro toma el `userId` viejo (en un UPDATE el lado derecho ve la fila de antes).
      const now = new Date();
      const unlinked = input.archived
        ? await tx.$queryRaw<{ userId: string }[]>`
            UPDATE "Patient"
               SET "portalUnlinkedUserId" = "userId", "portalUnlinkedAt" = ${now}, "userId" = NULL, "updatedAt" = ${now}
             WHERE "id" = ${input.id} AND "tenantId" = ${actor.tenantId} AND "userId" IS NOT NULL
            RETURNING "portalUnlinkedUserId" AS "userId"`
        : [];
      // BC4: quién archivó (rastro sin FK); restaurar limpia los dos en el MISMO update (C-ARC1). Un P2002 al restaurar
      // es un DNI vivo igual (únicos parciales de M30/M35) → copy de C-ARC5 en el catch.
      await tx.patient.update({
        where: { id: input.id, tenantId: actor.tenantId },
        data: input.archived
          ? { archivedAt: now, archivedByUserId: actor.userId }
          : { archivedAt: null, archivedByUserId: null },
      });
      for (const u of unlinked) {
        await auditInTx(tx, {
          tenantId: actor.tenantId,
          actorId: actor.userId ?? undefined,
          action: "patient.portal.unlink",
          entity: "Patient",
          entityId: input.id,
          payload: { reason: "archived", userId: u.userId },
        });
      }
      return { denied: null, refs: plans?.refs ?? [], plans };
    });
  } catch (e) {
    const r = patientArchivePlansRejection(e);
    if (r) return r;
    const conflict = input.archived ? null : patientRestoreConflict(e);
    if (conflict) return { ok: false, error: conflict };
    throw e;
  }
  if (outcome.denied) return { ok: false, error: outcome.denied };
  // Post-commit, una vez (enmienda Realtime): solo si L9 canceló turnos.
  // CF4: `by` para el push de los turnos que L9 canceló (las etiquetas de los refs las pone plans-lifecycle, PNW).
  if (outcome.refs.length) await afterBookingsCommitted(actor.tenantId, outcome.refs, { by: changeBy(actor) });
  await expireArchivedPlanCharges(actor.tenantId, outcome.plans?.expireChargeIds ?? []);
  revalidatePath("/pacientes");
  revalidatePath(`/pacientes/${input.id}`);
  const notice = patientArchiveMoneyNotice(outcome.plans);
  return { ok: true, data: undefined, ...(notice ? { notice } : {}) };
}

/**
 * Patient core — base patient + coverages + emergency contacts.
 *
 * **Hot path + access-gated.** Three projections, by `result.access`:
 *  - `full` (owner / shared / OWNER+ADMIN / sharedView): the whole row;
 *  - `admin` (rol sin `clinical.read`: Secretaria, Facturación — PD-13):
 *    `PatientAdminCore`, datos para operar la agenda y cobrar, sin HC;
 *  - `basic` (kine sin acceso): name + DNI + next booking.
 * Pages branch on `result.access`; HC solo con `=== "full"`.
 *
 * Audit log is written here — `patient.read` fires once per page load
 * regardless of which tabs the user navigates into afterwards. Basic and
 * admin access still write the audit row (`patient.read.basic` /
 * `patient.read.admin`) so OWNER/ADMIN can see who looked at whose data.
 */
// BC2 · R-PAT (R22): el `full` trae «Mi diagnóstico» + los resúmenes por autor visibles (`PatientFullCore`).
export async function getPatientCore(
  id: string
): Promise<PatientFullCore | Exclude<PatientCoreWithAccess, { access: "full" }> | null> {
  const actor = await getActor();
  const access = await patientAccessFor(actor, id);
  if (access === "none") return null;
  // PF2-b: el cuerpo vive en `patientCoreInTx` (lib/patients-profile-internal.ts), que también usa el loader del
  // perfil dentro de su tx única. Acá, una tx para las dos lecturas de la rama (antes, una tx por lectura).
  return runWithRls(actor.tenantId, (tx) => patientCoreInTx(tx, actor, id, access));
}

/**
 * Aggregate count of bookings worth showing on the Facturación tab
 * badge — anything that isn't UNPAID counts as "billable". Cheap;
 * keeps the tab count accurate without paying for the full bookings
 * payload until the user actually opens that tab.
 */
export async function getPatientBillableCount(patientId: string) {
  const actor = await getActor();
  const access = await patientAccessFor(actor, patientId);
  // P0-S07sp: el estado de cobro es administrativo (PD-13) → `admin` también.
  if (!seesBookings(access)) return 0;
  return runWithRls(actor.tenantId, (tx) => patientBillableCountInTx(tx, actor, patientId, access));
}

/**
 * Recent bookings — capped at `take`. Used by the Resumen tab.
 *
 * Now carries the billing line (serviceName + obra social + copago) so
 * the patient turnos list can show "Servicio - ObraSocial - $Copago".
 * Copago = insurer copago when insured, else the service price.
 */
export async function getPatientBookingsSummary(patientId: string, take = 5) {
  const actor = await getActor();
  const access = await patientAccessFor(actor, patientId);
  if (!seesBookings(access)) return [];
  // PF2-b: turnos + cobertura + copago Particular en UNA tx (antes, tres).
  return runWithRls(actor.tenantId, (tx) => patientBookingsSummaryInTx(tx, actor, patientId, access, take));
}

/**
 * Full bookings list for the Turnos + Facturación tabs, paginated.
 *
 * A2a-S08: antes devolvía un array cortado en 100 sin avisar — un paciente
 * largo "perdía" sus turnos viejos en Facturación. Ahora devuelve
 * `{ rows, hasMore, nextCursor }`; el perfil muestra "Últimos N · Ver más" y
 * pide la página siguiente con `cursor` = `nextCursor`. Orden estable
 * `scheduledFor desc, id desc` para que el cursor no saltee ni repita filas
 * con el mismo horario. Carries the same billing line as
 * `getPatientBookingsSummary` (service + obra social + copago).
 */
export async function getPatientBookingsAll(patientId: string, take = 100, cursor?: string) {
  const actor = await getActor();
  const access = await patientAccessFor(actor, patientId);
  if (!seesBookings(access)) {
    // BC3 W2 (AUS-P → integrador): el tipo de la fila trae `fee` (cargo por ausencia) para Facturación (AUS-U4).
    return { rows: [] as PatientBookingWithFee[], hasMore: false, nextCursor: null as string | null };
  }
  // PF2-b: turnos + cobertura + copago Particular en UNA tx (antes, tres).
  return runWithRls(actor.tenantId, (tx) => patientBookingsAllInTx(tx, actor, patientId, access, take, cursor));
}

// CF (§28, decisión 4 de Martin, 30-oct): acá vivían `getPatientEvaScores` y, más abajo, `recordEvaScore`. La EVA
// salió de toda la app (pestaña, card de Resumen, Seguimiento y portal); sin llamadores, cada una seguía siendo un
// endpoint RPC en un chunk público que escribía o leía `EvaScore`. Se borran; el modelo y las filas quedan.

// P0-S02a (E0, 04-oct): acá vivía `getPatient`, el wrapper pre-Sprint-16
// que cargaba toda la HC (planes, sesiones, ejercicios, diagnósticos, EVA,
// turnos). Tenía 0 callers pero, por estar en un archivo "use server", seguía
// siendo un endpoint con action-id en un chunk público, y sin gate de acceso
// (`patientWhere = {}`): un profesional básico o la Secretaria leían la HC
// completa por RPC. No se reemplaza: cada pantalla usa su lector con gate
// (`getPatientCore`, `getPatientPlans`…).
// `tests/integration/patients-rpc-surface.test.ts` impide que vuelva.

/**
 * Lightweight name-only fetch for metadata + breadcrumbs. Avoids the
 * audit write so it doesn't double-log every page view.
 */
export async function getPatientName(id: string) {
  const actor = await getActor();
  return runWithRls(actor.tenantId, (tx) => tx.patient.findFirst({
    where: { id, tenantId: actor.tenantId },
    select: { firstName: true, lastName: true },
  }));
}

/**
 * C-IMP1 (BC1), enmendado por BC4 (C-ARC5, literal): el copy de un DNI repetido, venga del único crudo o del
 * normalizado. Sin «(puede estar en Archivados)»: desde M35 los DOS únicos de DNI son parciales de VIVOS, así que un
 * archivado ya no choca (D-IMP-5 cerrado).
 */
const PATIENT_DNI_TAKEN_COPY = "Ya existe un paciente con ese DNI en este consultorio.";

/**
 * P2002 de `Patient` en el alta / edición de la ficha → error por campo. Null si `e` no es un P2002 (el caller cae a su
 * mensaje genérico).
 *
 * BC1 IMP-PAT (C-IMP1, M30) + BC4 (M35): hay DOS únicos de DNI, los dos parciales sobre los vivos
 * (`WHERE "archivedAt" IS NULL`), y los dos dan el mismo copy. Para dos vivos con un DNI que normaliza a algo salta casi
 * siempre el NORMALIZADO (es el índice más viejo; ARC-MIG-H3); el crudo solo con textos que normalizan a NULL («--»):
 *  - el crudo `Patient_tenantId_documentId_live_key` → `meta.target` con `documentId` (o el nombre del índice);
 *  - el normalizado `Patient_tenantId_documentIdNorm_key` → `meta.target = ["tenantId","patient_dni_norm(documentId)"]`
 *    (medido en IMP-MIG): por eso `some(includes)` y no `includes("documentId")`, que no lo matcheaba.
 * Bajo `kinesoft_app` (RLS) Postgres no manda el detalle del índice y Prisma deja `meta.target = null` (medido acá:
 * «Unique constraint failed on the (not available)»). En `createPatient` / `updatePatient` el único que un P2002 puede
 * romper es uno de DNI: no escriben `userId` (`Patient_tenantId_userId_key`) ni `externalId`
 * (`Patient_tenantId_external_key`), y el id lo genera Prisma. Así que sin target y con un DNI en la escritura, es el
 * DNI. Con target conocido que no es de DNI, el genérico.
 * Las ramas de email y teléfono se fueron con M30: esos únicos ya no existen (C-IMP8, familias).
 */
function patientUniqueError(
  e: unknown,
  write: { documentId?: string | null }
): { ok: false; error: string; fieldErrors?: Record<string, string[]> } | null {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") return null;
  const raw = e.meta?.target;
  const target = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? [raw] : null;
  const isDni = target ? target.some((t) => t.includes("documentId")) : Boolean(write.documentId);
  if (isDni) return { ok: false, error: PATIENT_DNI_TAKEN_COPY, fieldErrors: { documentId: ["DNI ya registrado"] } };
  return { ok: false, error: "Ya existe un paciente con esos datos en este consultorio." };
}

/**
 * BC4 (C-ARC5, §G-3): P2002 al RESTAURAR fichas → copy «Hay otro paciente activo con ese DNI…». Restaurar solo cambia
 * `archivedAt`, así que el único que puede saltar es uno de DNI (los dos son parciales de vivos; `userId` y
 * `external_key` ya contaban al archivado). Bajo `kinesoft_app` llega sin `meta.target`: decide el tipo («patient»).
 * Usa la lógica pura de `lib/archive-logic.ts` (no `lib/archive-internal.ts`, que arrastra el dispatcher de todas las
 * áreas a este módulo).
 */
function patientRestoreConflict(e: unknown): string | null {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") return null;
  const raw = e.meta?.target;
  const target = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw : null;
  return restoreConflictCopy({ code: "P2002", message: e.message, target }, "patient");
}

/*
 * Un paciente solo puede quedar "a cargo de" (assignedPractitionerId) un miembro que ATIENDE
 * (`clinicalMembershipWhere`, espejo SQL de `isClinicalMember`): asignar a la Secretaria, a Facturación o
 * (PL-1b) a un Titular/Admin sin agenda no le daría HC (PD-13, decisión 8) y dejaría al paciente sin nadie con
 * full. Hasta PL-1b era `CLINICAL_ROLES` derivado de `capabilitiesFor(role)` (AUDIT §5.35), que por rol incluía
 * a todo OWNER/ADMIN.
 */

/**
 * Alta de paciente.
 *
 * P0-S07sp (Planes E1, PD-09/PD-13) — `opts.assignTo` = el profesional del
 * turno que se agenda desde el modal:
 *  - **Sin `clinical.read`** (Secretaria/ASSISTANT): exige `agenda.operateAll`
 *    (BILLING no crea fichas) y `assignTo` obligatorio. Antes el paciente
 *    quedaba asignado a quien lo creaba (`actor.practitionerId`): la
 *    Secretaria se quedaba con acceso full a la ficha y el kine del turno la
 *    veía en básico. Las notas y el diagnóstico se **ignoran**: un campo se
 *    escribe solo si se puede leer, y la Secretaria no lee HC.
 *  - **OWNER/ADMIN**: `assignTo` opcional (sin él, como hoy: a su cargo).
 *  - **PRACTITIONER**: `assignTo` se ignora y la ficha queda a su cargo, como
 *    hasta hoy. Re-asignar es de OWNER/ADMIN (`assignPatientToPractitioner`):
 *    si no, un kine podría "regalar" la ficha que acaba de cargar.
 *
 * `assignTo` se valida dentro de la tx del alta: del tenant (las FK saltean
 * RLS y en prod la conexión tiene BYPASSRLS), membresía aceptada en un rol
 * clínico y, para la Secretaria, distinto del actor. Si no pasa, no se crea
 * nada.
 */
export async function createPatient(
  raw: PatientCreateInput,
  opts?: PatientCreateOptionsInput,
  // PP-STAFF2 (D-PP-13): domicilio opcional del alta, en la MISMA tx que la ficha (un alta con el domicilio mal
  // cargado no deja la ficha creada a medias). Argumento aparte porque `PatientCreate` es `.strict()` y vive en
  // `lib/validation.ts`; los demás callers (modal de turno, turnero) no lo mandan.
  address?: PatientAddressRaw | null
): Promise<ActionResult<{ id: string }>> {
  const actor = await getActor();
  const parsed = PatientCreate.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Datos inválidos",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }
  const parsedOpts = PatientCreateOptions.safeParse(opts ?? {});
  if (!parsedOpts.success) return { ok: false, error: "Datos inválidos" };
  const parsedAddress = CreatePatientAddressInput.safeParse(address ?? null);
  if (!parsedAddress.success) {
    return {
      ok: false,
      error: PATIENT_ADDRESS_COPY.invalid,
      fieldErrors: addressFieldErrors(parsedAddress.error.flatten().fieldErrors),
    };
  }

  const caps = await memberCapabilitiesForActor(actor);
  const clinical = caps.has("clinical.read");
  if (!clinical && !caps.has("agenda.operateAll")) {
    return { ok: false, error: "Tu rol no puede dar de alta pacientes." };
  }
  const assignTo = !clinical || caps.has("tenant.admin") ? parsedOpts.data.assignTo : undefined;
  if (!clinical && !assignTo) {
    return { ok: false, error: "Elegí el profesional del turno: el paciente queda a su cargo." };
  }

  // Coverage fields aren't `Patient` columns — split them out before the
  // create so Prisma doesn't choke, and use them to seed the primary
  // Coverage inside the same transaction. Notas y diagnóstico se separan
  // también: sin `clinical.read` no se escriben (ver arriba).
  const { insurerId, insurerName, notes, diagnosisTitle, diagnosisNote, ...patientData } = parsed.data;
  const clinicalIgnored = !clinical && Boolean(notes || diagnosisTitle || diagnosisNote);
  try {
    // RLS Etapa 2: create runs under the tenant GUC. The notify+audit
    // calls land outside the transaction since they're fire-and-forget.
    const p = await runWithRls(actor.tenantId, async (tx) => {
      let assignee = actor.practitionerId;
      if (assignTo) {
        // T3c-1b (§23.2/§23.5): reservable Y no deshabilitado. Con solo `clinicalMembershipWhere` se le podía cargar
        // la ficha a un profesional suspendido (`Membership.disabledAt`): nadie que atienda la veía en full.
        const target = await tx.practitioner.findFirst({
          where: { id: assignTo, ...bookablePractitionerWhere(actor.tenantId, { includeDisabledFilter: true }) },
          select: { id: true },
        });
        if (!target || (!clinical && isActorPractitioner(actor, target.id))) return null;
        assignee = target.id;
      }
      // IAM-4a: sin `assignTo` la ficha queda a cargo del actor; un actor sin profesional (rol no clínico, que
      // igual exige `assignTo` arriba) nunca la deja en `null` = «sin asignar» por accidente.
      if (!assignee) return null;
      const created = await tx.patient.create({
        data: {
          ...patientData,
          // BC2 · R-PAT (R23, decisión 1): las notas y el diagnóstico ya NO van a `Patient` (columnas congeladas desde
          // M32, las lee solo el export completo): son el resumen POR AUTOR de quien los escribe (abajo).
          tenantId: actor.tenantId,
          // PP-STAFF2: las 6 columnas juntas (`Patient_address_check`); sin domicilio no se escribe ninguna.
          ...(parsedAddress.data ? patientAddressColumns(parsedAddress.data, new Date()) : {}),
          // Por defecto la ficha queda a cargo de quien la crea, así el modo
          // de visibilidad por kine funciona de entrada; desde el modal va al
          // profesional del turno (`assignTo`). OWNER/ADMIN pueden re-asignar
          // o dejarla en "consultorio común" después.
          assignedPractitionerId: assignee,
        },
      });
      // Seed coverage when an obra social was chosen at creation time.
      let resolvedName = "";
      let resolvedInsurerId: string | null = null;
      if (insurerId) {
        const ins = await tx.insurer.findFirst({
          where: { id: insurerId, tenantId: actor.tenantId },
          select: { id: true, name: true },
        });
        if (ins) {
          resolvedInsurerId = ins.id;
          resolvedName = ins.name;
        }
      } else if (insurerName) {
        // Free-form ("Otra"): normalize + link to the catalogue if it matches.
        const r = await resolveInsurerName(actor.tenantId, insurerName, tx);
        resolvedInsurerId = r.insurerId;
        resolvedName = r.name;
      }
      if (resolvedName) {
        await tx.coverage.create({
          data: { patientId: created.id, insurer: resolvedName, insurerId: resolvedInsurerId },
        });
      }
      // BC2 · R-PAT (R23): notas y diagnóstico del alta = «Mi diagnóstico» de quien la carga (su HC, aunque la ficha
      // quede a cargo de otro: lo clínico es de su autor, decisión 1). Solo un rol que lee HC y atiende (un campo se
      // escribe solo si se puede leer); sin profesional no hay autor (IAM-4a) y se ignoran como con la Secretaria.
      const authorPid = clinical ? actor.practitionerId : null;
      if (authorPid) {
        await upsertAuthorSummaryInTx(tx, {
          tenantId: actor.tenantId,
          patientId: created.id,
          authorPractitionerId: authorPid,
          patch: { notes, diagnosisTitle, diagnosisNote },
        });
      }
      return created;
    });
    if (!p) {
      return {
        ok: false,
        error: "El profesional elegido no está disponible en este consultorio.",
        fieldErrors: { assignTo: ["Profesional inválido"] },
      };
    }
    // [CF-F2] Antes `notify({ userId: actor.userId })`: el aviso le llegaba SOLO a quien cargaba el paciente y el
    // titular no se enteraba («el profesional cargó 4 pacientes y los siguientes 2 no aparecían»). Ahora OWNER/ADMIN
    // activos + el creador, con los filtros de HD-12. Un aviso por paciente. Sin cuerpo: antes iba el email o el DNI,
    // que ahora leerían también los titulares; el nombre del título alcanza para reconocerlo (el link abre la ficha).
    if (actor.userId) {
      await notifyTenantOwners({
        tenantId: actor.tenantId,
        kind: NotificationKind.PATIENT_NEW,
        title: `Nuevo paciente · ${p.firstName} ${p.lastName}`,
        link: `/pacientes/${p.id}`,
        alsoUserId: actor.userId,
      });
    }
    // CF4 (D-CF4-2): push al profesional a cargo (si no es quien lo cargó) y a los Titular(es) sin el actor; el ADMIN
    // no (la campana de arriba sí lo incluye). Después del commit y ESPERADO: Vercel congela la lambda al responder.
    // Tope propio de 3 s y nunca tira, así que un push service caído no vuelve el alta un error.
    await notifyPatientPush(actor.tenantId, changeBy(actor), {
      kind: "new",
      source: "staff",
      patientId: p.id,
      assignedPractitionerId: p.assignedPractitionerId,
    });
    revalidatePath("/pacientes");
    return { ok: true, data: { id: p.id } };
  } catch (e) {
    // BO3-F (handoff 2): modo lectura / soporte → su copy (antes «No pudimos crear el paciente.»).
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    const dup = patientUniqueError(e, { documentId: patientData.documentId });
    if (dup) return dup;
    logger.error("patient.create.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos crear el paciente." };
  }
}

/**
 * Campos de `Patient` que edita `updatePatient` (y que se comparan para el audit). BC2 · R-PAT (R23): sin
 * `notes`/`diagnosisTitle`/`diagnosisNote`, congeladas desde M32: van al resumen del autor (`PatientClinicalSummary`).
 */
const PATIENT_EDITABLE_FIELDS = [
  "firstName",
  "lastName",
  "email",
  "phone",
  "documentId",
  "dateOfBirth",
  // BC1 M30 (IMP-PAT): administrativos; las listas se reemplazan enteras.
  "sex",
  "otherPhones",
  "otherEmails",
] as const;

/**
 * Editar la ficha (drawer "Editar paciente" del perfil).
 *
 * A2a-S08:
 *  - `""` borra los opcionales (→ null) — antes respondía OK y el valor quedaba.
 *  - optimistic lock con `Patient.updatedAt` (`expectedUpdatedAt`): el UPDATE
 *    lleva el `updatedAt` leído en el WHERE, así dos pestañas editando la misma
 *    ficha no se pisan en silencio (la segunda recibe "cambió en otra sesión").
 *  - exige acceso `full` (decisión del dueño 30-sep: acceso básico = solo ver).
 *  - sin audit desde PL-A (recorte PL-D13/PL-D14: editar contacto no es seguridad, plata, acceso ni HC); antes
 *    registraba los nombres de los campos cambiados.
 *
 * T3c-1b (plan §23.5, decisión 1 del 19-oct): rama `admin` para la recepción. Nivel `admin` (rol sin
 * `clinical.read`) + `patients.editAdmin` (Titular sin agenda, Admin, Secretaria; Facturación no) edita la lista
 * cerrada de `PatientAdminUpdate` (nombre, apellido, email, teléfono, DNI, nacimiento; desde BC1 también sexo y
 * otros teléfonos/emails). Si llega CUALQUIER clave clínica (`PATIENT_CLINICAL_KEYS`, también `""`) se rechaza el
 * pedido entero sin escribir nada: hasta T3 la rama full escribía `notes`/`diagnosis*` tal cual, y abrirla a `admin` sin este corte habría dejado que el drawer (que
 * siempre las manda) borrara notas que la Secretaria no ve (§23.2). Mismo lock optimista y sin audit, como la full.
 */
// BO3-F: el cuerpo va en `updatePatientImpl`; el wrapper convierte el ReadOnlyModeError (modo lectura / soporte)
// en `{ ok:false, error }` para que en prod Next no redacte el mensaje (lib/read-only-result.ts).
export async function updatePatient(...args: Parameters<typeof updatePatientImpl>): Promise<ActionResult<{ id: string; updatedAt: string }>> {
  return withReadOnlyResult(() => updatePatientImpl(...args));
}

async function updatePatientImpl(
  raw: PatientUpdateInput
): Promise<ActionResult<{ id: string; updatedAt: string }>> {
  const actor = await getActor();
  const parsed = PatientUpdate.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Datos inválidos",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }
  const { id, expectedUpdatedAt } = parsed.data;
  // T3c-1b: la rama `admin` se decide en la tx (nivel de acceso), pero su parseo es puro y va antes. «Llega» = clave
  // con valor distinto de `undefined` (un `undefined` no escribe nada ni viaja por RPC como valor). Lo que no sea
  // clínico pero quede fuera de la lista cerrada lo rechaza el `.strict()`.
  const rawRecord = raw as Record<string, unknown>;
  const sentKeys = Object.keys(rawRecord).filter((k) => rawRecord[k] !== undefined);
  const sendsClinical = sentKeys.some((k) => (PATIENT_CLINICAL_KEYS as readonly string[]).includes(k));
  const adminParsed = sendsClinical
    ? null
    : PatientAdminUpdate.safeParse(Object.fromEntries(sentKeys.map((k) => [k, rawRecord[k]])));
  const caps = await memberCapabilitiesForActor(actor);
  // RLS Etapa 2: the ownership check + update share the same tx so a
  // race that flipped tenantId between them couldn't slip through. The
  // try/catch surfaces the DNI uniqueness violations (BC1: email/phone ya no son únicos) with a
  // field-specific message instead of crashing the action.
  type Outcome =
    | { kind: "notfound" }
    | { kind: "forbidden" }
    | { kind: "noEditAdmin" }
    | { kind: "clinical" }
    | { kind: "clinicalWrite"; error: string }
    | { kind: "invalid" }
    | { kind: "stale" }
    | { kind: "ok"; changed: string[]; updatedAt: Date };
  let outcome: Outcome;
  try {
    outcome = await runWithRls(actor.tenantId, async (tx): Promise<Outcome> => {
      const before = await tx.patient.findFirst({
        where: { id, tenantId: actor.tenantId },
        select: {
          id: true,
          updatedAt: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          documentId: true,
          dateOfBirth: true,
          sex: true,
          otherPhones: true,
          otherEmails: true,
        },
      });
      if (!before) return { kind: "notfound" };
      const access = await patientAccessFor(actor, id, tx);
      let source: Partial<typeof parsed.data>;
      if (access === "full") {
        source = parsed.data;
        // BC2 · R-PAT (R23, C-HCR1): `full` = DATOS. Las notas y el diagnóstico son HC PROPIA del que edita (su resumen):
        // escribirlas pide además un profesional que quede como autor (`clinicalWriteError`, forma positiva).
        if (sendsClinical) {
          const denied = await clinicalWriteError(actor, id, tx);
          if (denied) return { kind: "clinicalWrite", error: denied };
        }
      } else if (access === "admin") {
        if (!caps.has("patients.editAdmin")) return { kind: "noEditAdmin" };
        if (sendsClinical) return { kind: "clinical" };
        if (!adminParsed?.success) return { kind: "invalid" };
        source = adminParsed.data;
      } else {
        return { kind: "forbidden" };
      }
      const data = Object.fromEntries(
        PATIENT_EDITABLE_FIELDS.filter((f) => f in source).map((f) => [f, source[f]])
      ) as Partial<Pick<typeof parsed.data, (typeof PATIENT_EDITABLE_FIELDS)[number]>>;
      // REV-W2 (BC1): el drawer reenvía el DNI que ya tenía la ficha, y desde IMP-PAT llega NORMALIZADO. Una ficha vieja
      // guardada como «30.123.456» se reescribía como «30123456» en CUALQUIER edición (cambiar el teléfono), y si un
      // archivado tiene «30123456» crudo (el par que `pre.M30` obligó a archivar), el único crudo `(tenantId, documentId)`
      // —que incluye archivados hasta BC4— tiraba P2002 y la edición fallaba con «Ya existe un paciente con ese DNI».
      // Mismo DNI normalizado = no se toca (ni se audita como cambio); solo se escribe un DNI que de verdad cambió.
      if (
        data.documentId !== undefined &&
        before.documentId != null &&
        normalizePatientDocumentId(before.documentId) === data.documentId
      ) {
        delete data.documentId;
      }
      if (expectedUpdatedAt && +before.updatedAt !== +new Date(expectedUpdatedAt)) {
        return { kind: "stale" };
      }
      const prev: Record<string, unknown> = before;
      // BC1: las listas (`otherPhones`/`otherEmails`) se comparan por contenido y orden, no por referencia.
      const same = (a: unknown, b: unknown) =>
        a instanceof Date || b instanceof Date
          ? +(a as Date) === +(b as Date)
          : Array.isArray(a) || Array.isArray(b)
            ? JSON.stringify(a ?? []) === JSON.stringify(b ?? [])
            : (a ?? null) === (b ?? null);
      const changed = PATIENT_EDITABLE_FIELDS.filter((f) => data[f] !== undefined && !same(prev[f], data[f]));
      // T3-Y (decisión de Martin 19-oct, plan §24.17: «Justamente es labor de la secretaria poder cargar y modificar
      // emails»): se revierte el bloqueo de T3-Z A1 (`9f0c8f3`), que rechazaba en la rama admin cambiar o vaciar el
      // email de una ficha sin portal vinculado. El riesgo que lo motivaba (el login del portal vincula por email la
      // ficha sin `userId`, y un tipeo de la recepción se la abría a otra cuenta) lo cubre la red de PD-15: el
      // auto-vínculo exige email VERIFICADO en la cuenta y EXACTAMENTE una ficha que coincida (`sameEmail`,
      // lib/portal-link-internal.ts); con dos o más no vincula (`ambiguous`). El email sigue siendo de la lista
      // cerrada `PatientAdminUpdate` y se guarda normalizado (`patientEmail`: trim + minúsculas).
      // `updatedAt` leído en el WHERE: si otra tx lo movió entre el SELECT y
      // acá (READ COMMITTED), count = 0 → stale en vez de pisar.
      // BC2 · R-PAT: si solo llegaron notas/diagnóstico (van al resumen del autor), `data` queda vacío; igual se mueve
      // `Patient.updatedAt` en el MISMO CAS: el lock optimista del drawer («La ficha cambió en otra sesión») sigue
      // cubriendo las notas como antes, y «Deshacer importación» sigue viendo la ficha como tocada (W0-REV-2).
      const res = await tx.patient.updateMany({
        where: { id, tenantId: actor.tenantId, updatedAt: before.updatedAt },
        data: Object.keys(data).length > 0 ? data : { updatedAt: new Date() },
      });
      if (res.count === 0) return { kind: "stale" };
      // BC2 · R-PAT (R23): notas y diagnóstico → el resumen PROPIO (autor = el profesional del que edita), nunca
      // `Patient` (congeladas) ni el resumen de otro. Solo en la rama `full` (la `admin` ya rechazó las claves clínicas).
      // IAM-4a: el autor por variable local (nunca `clave: actor.practitionerId`); `clinicalWriteError` ya exigió uno.
      const authorPid = actor.practitionerId;
      if (access === "full" && sendsClinical && authorPid) {
        await upsertAuthorSummaryInTx(tx, {
          tenantId: actor.tenantId,
          patientId: id,
          authorPractitionerId: authorPid,
          patch: { notes: parsed.data.notes, diagnosisTitle: parsed.data.diagnosisTitle, diagnosisNote: parsed.data.diagnosisNote },
        });
      }
      const after = await tx.patient.findUniqueOrThrow({ where: { id }, select: { updatedAt: true } });
      return { kind: "ok", changed, updatedAt: after.updatedAt };
    });
  } catch (e) {
    // Solo el DNI que esta edición escribe (rama full o admin: los dos parsean el mismo campo igual).
    const dup = patientUniqueError(e, { documentId: parsed.data.documentId });
    if (dup) return dup;
    logger.error("patient.update.failed", { err: e instanceof Error ? e.message : String(e) });
    throw e;
  }
  if (outcome.kind === "notfound") return { ok: false, error: "Paciente no encontrado." };
  if (outcome.kind === "forbidden") {
    return { ok: false, error: "No tenés acceso completo a este paciente: solo podés verlo." };
  }
  if (outcome.kind === "noEditAdmin") return { ok: false, error: "Tu rol no edita los datos de los pacientes." };
  if (outcome.kind === "clinical") {
    return { ok: false, error: "Las notas y el diagnóstico los edita el profesional a cargo." };
  }
  if (outcome.kind === "clinicalWrite") return { ok: false, error: outcome.error };
  if (outcome.kind === "invalid") {
    // Mismo shape que el parseo de arriba: los `fieldErrors` del `.strict()` (si la clave de más era la única
    // falla, no hay campo que marcar y queda el mensaje general).
    return {
      ok: false,
      error: "Datos inválidos",
      ...(adminParsed && !adminParsed.success ? { fieldErrors: adminParsed.error.flatten().fieldErrors } : {}),
    };
  }
  if (outcome.kind === "stale") {
    return {
      ok: false,
      error: "La ficha cambió en otra sesión mientras la editabas. Cerrá y volvé a abrir para ver los cambios.",
    };
  }
  revalidatePath("/pacientes");
  revalidatePath(`/pacientes/${id}`);
  return { ok: true, data: { id, updatedAt: outcome.updatedAt.toISOString() } };
}

/**
 * PP-STAFF2 (W3, plan §33 §5.5; D-PP-13): domicilio de la ficha desde el perfil («Editar paciente» / «Editar datos»).
 *
 * Cadena de siempre: `getActor()` → zod (`SetPatientAddressInput`, = `Patient_address_check`) → `runWithRls` con
 * `where: { id, tenantId }` a mano (prod es BYPASSRLS) → nivel de acceso → lock optimista → UPDATE → audit en la tx.
 *  - Quién: `full`, o `admin` con `patients.editAdmin` (Secretaria, Admin): el domicilio es un dato administrativo
 *    como el teléfono, la misma regla que `updatePatient`. Facturación (`admin` sin `editAdmin`) y `basic`, no.
 *  - Todo o nada: las 6 columnas salen de `patientAddressColumns` (la misma del pedido de cambio aprobado), así que
 *    nunca queda una ficha con calle y sin provincia; `null` limpia las 6.
 *  - Mismo domicilio que el guardado → ok sin escribir (no mueve `addressUpdatedAt` y no le borra el «origen portal»).
 *  - Audit `patient.address.update` con `{ cleared }` y SIN el domicilio (es dato personal: el visor de actividad dice
 *    que cambió, no adónde).
 */
// BO3-F: wrapper de modo lectura, como el resto de las escrituras de este archivo.
export async function setPatientAddress(
  ...args: Parameters<typeof setPatientAddressImpl>
): Promise<ActionResult<{ updatedAt: string }>> {
  return withReadOnlyResult(() => setPatientAddressImpl(...args));
}

async function setPatientAddressImpl(raw: SetPatientAddressInputRaw): Promise<ActionResult<{ updatedAt: string }>> {
  const actor = await getActor();
  const parsed = SetPatientAddressInput.safeParse(raw);
  if (!parsed.success) {
    const fe = parsed.error.flatten().fieldErrors as Record<string, string[] | undefined>;
    // Los errores de los campos llegan anidados en `address` (zod los aplana por la clave de arriba): se re-leen para
    // devolverlos con el nombre del form.
    const nested = parsed.error.issues.reduce<Record<string, string[]>>((acc, i) => {
      if (i.path[0] === "address" && typeof i.path[1] === "string") (acc[i.path[1]] ??= []).push(i.message);
      return acc;
    }, {});
    return {
      ok: false,
      error: PATIENT_ADDRESS_COPY.invalid,
      fieldErrors: { ...addressFieldErrors(nested), ...(fe.patientId ? { patientId: fe.patientId } : {}) },
    };
  }
  const { patientId, address, expectedUpdatedAt } = parsed.data;
  const caps = await memberCapabilitiesForActor(actor);
  type Outcome =
    | { kind: "error"; error: string }
    | { kind: "unchanged"; updatedAt: Date }
    | { kind: "ok"; updatedAt: Date };
  let out: Outcome;
  try {
    out = await runWithRls(actor.tenantId, async (tx): Promise<Outcome> => {
      const before = await tx.patient.findFirst({
        where: { id: patientId, tenantId: actor.tenantId },
        select: {
          updatedAt: true,
          addressLine: true,
          addressUnit: true,
          addressCity: true,
          addressProvinceCode: true,
          addressPostalCode: true,
        },
      });
      if (!before) return { kind: "error", error: PATIENT_ADDRESS_COPY.notFound };
      const access = await patientAccessFor(actor, patientId, tx);
      if (access === "admin") {
        if (!caps.has("patients.editAdmin")) return { kind: "error", error: PATIENT_ADDRESS_COPY.noEditAdmin };
      } else if (access !== "full") {
        return { kind: "error", error: PATIENT_ADDRESS_COPY.forbidden };
      }
      if (expectedUpdatedAt && +before.updatedAt !== +new Date(expectedUpdatedAt)) {
        return { kind: "error", error: PATIENT_ADDRESS_COPY.stale };
      }
      if (samePatientAddress(patientAddressFromColumns(before), address)) {
        return { kind: "unchanged", updatedAt: before.updatedAt };
      }
      // `updatedAt` leído en el WHERE (como `updatePatient`): si otra tx lo movió entre el SELECT y acá, count = 0.
      const res = await tx.patient.updateMany({
        where: { id: patientId, tenantId: actor.tenantId, updatedAt: before.updatedAt },
        data: patientAddressColumns(address, new Date()),
      });
      if (res.count === 0) return { kind: "error", error: PATIENT_ADDRESS_COPY.stale };
      await auditInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId ?? undefined,
        action: "patient.address.update",
        entity: "Patient",
        entityId: patientId,
        payload: { cleared: address === null },
      });
      const after = await tx.patient.findFirstOrThrow({
        where: { id: patientId, tenantId: actor.tenantId },
        select: { updatedAt: true },
      });
      return { kind: "ok", updatedAt: after.updatedAt };
    });
  } catch (e) {
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    logger.error("patient.address.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: PATIENT_ADDRESS_COPY.failed };
  }
  if (out.kind === "error") return { ok: false, error: out.error };
  if (out.kind === "ok") {
    revalidatePath("/pacientes");
    revalidatePath(`/pacientes/${patientId}`);
  }
  return { ok: true, data: { updatedAt: out.updatedAt.toISOString() } };
}

/**
 * PP-STAFF2: de dónde salió el domicilio actual (perfil: «Lo pidió el paciente desde el portal»). Lectura liviana que el
 * hero pide solo si la ficha tiene domicilio. Ver = cualquier nivel que ya ve el domicilio (`full` o `admin`); `basic`
 * no lo ve. Sin escritura ni audit (el perfil ya registra `patient.read*`).
 */
export async function getPatientAddressOrigin(patientId: string): Promise<PatientAddressOrigin | null> {
  const actor = await getActor();
  if (typeof patientId !== "string" || patientId.length === 0 || patientId.length > 64) return null;
  return runWithRls(actor.tenantId, async (tx) => {
    const p = await tx.patient.findFirst({
      where: { id: patientId, tenantId: actor.tenantId },
      select: { addressUpdatedAt: true },
    });
    if (!p?.addressUpdatedAt) return null;
    const access = await patientAccessFor(actor, patientId, tx);
    if (access !== "full" && access !== "admin") return null;
    const at = p.addressUpdatedAt;
    // Solo los aprobados alrededor de `addressUpdatedAt`: el pedido que lo escribió tiene `decidedAt` en la misma tx.
    const approved = await tx.patientChangeRequest.findMany({
      where: {
        tenantId: actor.tenantId,
        patientId,
        status: "APPROVED",
        decidedAt: {
          gte: new Date(+at - ADDRESS_ORIGIN_WINDOW_MS),
          lte: new Date(+at + ADDRESS_ORIGIN_WINDOW_MS),
        },
      },
      orderBy: { decidedAt: "desc" },
      take: 5,
      select: { decidedAt: true, changes: true },
    });
    return patientAddressOrigin({ addressUpdatedAt: at, approvedAddressRequests: approved });
  });
}

/**
 * Set the patient's active diagnosis (short title + long note). These
 * fields auto-fill the title/description of every NEW turno created for
 * the patient, so the booking-drawer calls this when the practitioner
 * edits the diagnosis inline. Empty strings clear the field (→ null).
 *
 * Same RLS-guarded pattern as the other patient mutations: the ownership
 * check + update share one tenant-GUC transaction; audit + revalidate
 * fire outside it.
 *
 * P0-S07sp (E1): exige `canWriteClinical` (rol con `clinical.read` Y acceso
 * full a ESTE paciente), no solo full (`hcAccessError`). Hoy, con PD-13, un
 * rol sin `clinical.read` nunca llega a full, así que el gate viejo ya lo
 * frenaba; el predicado deja la regla explícita y no depende de cómo
 * `visibility` resuelva el nivel. Mismos mensajes que `hcAccessError`. Importa porque el drawer de la agenda llama esto con
 * "Usar como diagnóstico": con los campos ocultos (null) borraba el
 * diagnóstico del paciente.
 */
// BO3-F: el cuerpo va en `setPatientDiagnosisImpl`; el wrapper convierte el ReadOnlyModeError (modo lectura / soporte)
// en `{ ok:false, error }` para que en prod Next no redacte el mensaje (lib/read-only-result.ts).
export async function setPatientDiagnosis(...args: Parameters<typeof setPatientDiagnosisImpl>): Promise<ActionResult> {
  return withReadOnlyResult(() => setPatientDiagnosisImpl(...args));
}

// HD-3 (PV §27): Next expone todo export de un `"use server"` como RPC; el drawer de la agenda no es el único cliente.
// Sin tope se podía guardar un diagnóstico de megas (viaja a cada turno nuevo como título/descripción) y un no-string
// rompía en `.trim()` con un TypeError que Next redacta. Const no exportada: `lib/validation.ts` es de LG-S esta ola.
// BC2 · R-PAT (R24, PA-5): topes = los del CHECK `PatientClinicalSummary_text_check` de M32 y del zod de la ficha
// (`lib/validation.ts`: 80 el título, 2000 la nota). Antes 200/4000 entraban en `Patient` (sin CHECK); en el resumen un
// título de 81+ daba 23514 en la base.
const PatientDiagnosisSet = z.object({
  patientId: z.string().min(1).max(64),
  title: z.string().max(CLINICAL_SUMMARY_MAX.diagnosisTitle),
  note: z.string().max(CLINICAL_SUMMARY_MAX.diagnosisNote),
});

async function setPatientDiagnosisImpl(
  patientIdArg: string,
  titleArg: string,
  noteArg: string
): Promise<ActionResult> {
  const parsed = PatientDiagnosisSet.safeParse({ patientId: patientIdArg, title: titleArg, note: noteArg });
  if (!parsed.success) {
    return {
      ok: false,
      error: `El diagnóstico es muy largo: hasta ${CLINICAL_SUMMARY_MAX.diagnosisTitle} caracteres el título y ${CLINICAL_SUMMARY_MAX.diagnosisNote} la nota.`,
    };
  }
  const { patientId, title, note } = parsed.data;
  const actor = await getActor();
  // ES4 P4.Z (hallazgo S26b `diagnostico-sin-gate-de-modulo`): sin el módulo `diagnostico` (consultorio GENERAL) la UI
  // no muestra el diagnóstico, pero la action se podía invocar por RPC y escribía. Se corta antes de abrir la tx y
  // como `{ok:false}` (no tira): el drawer de la agenda muestra el error inline en vez de romper el render.
  if (!modulesFor(actor.entitlements).has("diagnostico")) {
    return { ok: false, error: MODULE_DENIED_COPY.diagnostico };
  }
  const caps = await memberCapabilitiesForActor(actor);
  const result = await runWithRls(actor.tenantId, async (tx) => {
    const access = await patientAccessFor(actor, patientId, tx);
    if (access === "none") return { ok: false as const, error: "Paciente no encontrado." };
    if (!canWriteClinical(caps, access)) {
      return { ok: false as const, error: "No tenés acceso completo a este paciente." };
    }
    // BC2 · R-PAT (R24, C-HCR1): escribir HC PROPIA = `full` + un profesional que quede como autor.
    const denied = await clinicalWriteError(actor, patientId, tx);
    // IAM-4a: el autor por variable local (nunca `clave: actor.practitionerId`).
    const authorPid = actor.practitionerId;
    if (denied || !authorPid) return { ok: false as const, error: denied ?? "No tenés acceso completo a este paciente." };
    // «Mi diagnóstico» (decisión 1): el diagnóstico activo es del AUTOR, no del paciente. `Patient.diagnosis*` quedan
    // congeladas (M32); el turno nuevo se autocompleta con el resumen del profesional del turno (C-HCR9, R-AG).
    await upsertAuthorSummaryInTx(tx, {
      tenantId: actor.tenantId,
      patientId,
      authorPractitionerId: authorPid,
      patch: { diagnosisTitle: title.trim() || null, diagnosisNote: note.trim() || null },
    });
    // PL-A (PL-D14, integridad de HC): en la misma tx. Sin el texto (es HC).
    await auditInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId ?? undefined,
      action: "patient.diagnosis.update",
      entity: "Patient",
      entityId: patientId,
    });
    return { ok: true as const };
  });
  if (!result.ok) return { ok: false, error: result.error };
  revalidatePath(`/pacientes/${patientId}`);
  revalidatePath("/agenda");
  return { ok: true, data: undefined };
}

// A2a-S08 (decisión del dueño 30-sep): se quitó `deletePatient`. El borrado
// definitivo de una ficha arrastraba en cascada turnos, cobros, planes y
// archivos sin retorno; la única salida es Archivar (`setPatientArchived`).

// `completeSession` (cierre de sesión en 4 tx, sin gate de acceso ni idempotencia)
// se borró en A2a: no tenía callers y el cierre vive en
// `completeSessionFromSeguimiento` (lib/sessions.ts), atómico e idempotente (H3).

// ──────────────────────────────────────────────────────────────────────
// Coverage (Obra Social) management
// ──────────────────────────────────────────────────────────────────────

/**
 * Set the patient's primary coverage. Either `insurerId` resolves to a tenant
 * Insurer row, OR `insurerName` writes a free-form name (when the practitioner
 * hasn't created the Insurer yet). Neither = "Particular" (sin cobertura).
 *
 * H2 (A2a-S08): antes hacía `deleteMany` + `create` en CADA guardado, así que
 * editar solo el N° de afiliado (o re-guardar una OS "Otra", que el drawer
 * re-enviaba siempre) borraba `Coverage.copagoCents` — el copago propio del
 * paciente — y `validUntil`, y los turnos siguientes cobraban el copago de la
 * OS sin que nadie lo notara. Ahora:
 *  - misma OS → UPDATE en el lugar (conserva copago propio y vigencia);
 *  - OS distinta → UPDATE en el lugar con la OS nueva; el copago propio se
 *    borra SOLO si el caller lo confirma (`resetCopago: true`; la UI lo pide
 *    con useConfirm). La vigencia sí se resetea: era de la credencial vieja.
 *  - pasar a Particular con copago propio conservado → la fila queda como
 *    "Particular" con el override (igual que `setPatientDefaultCopago`).
 * La cobertura sigue siendo single-active (`coverages[0]` = id desc): las
 * filas legacy extra se borran.
 */
/**
 * T3c-1b (plan §23.5): gate de las escrituras administrativas de la ficha (cobertura, copago propio). Pasa `full`
 * (como siempre) o `admin` con `patients.editAdmin` (Titular sin agenda, Admin, Secretaria). Facturación es `admin`
 * sin `editAdmin`: ve la cobertura y cobra, pero no la cambia. Devuelve el mensaje de rechazo o null.
 */
function adminEditDenied(access: PatientAccessLevel, caps: ReadonlySet<Capability>): string | null {
  if (access === "full") return null;
  if (access === "admin") return caps.has("patients.editAdmin") ? null : "Tu rol no edita los datos de los pacientes.";
  return "No tenés acceso completo a este paciente: solo podés verlo.";
}

// BO3-F: el cuerpo va en `setPatientCoverageImpl`; el wrapper convierte el ReadOnlyModeError (modo lectura / soporte)
// en `{ ok:false, error }` para que en prod Next no redacte el mensaje (lib/read-only-result.ts).
export async function setPatientCoverage(...args: Parameters<typeof setPatientCoverageImpl>): Promise<ActionResult> {
  return withReadOnlyResult(() => setPatientCoverageImpl(...args));
}

async function setPatientCoverageImpl(input: {
  patientId: string;
  insurerId?: string;
  insurerName?: string;
  planName?: string;
  /** Plan del catálogo (`PayerPlan`) de la prestadora vinculada al Insurer. */
  payerPlanId?: string;
  memberId?: string;
  resetCopago?: boolean;
}): Promise<ActionResult> {
  const actor = await getActor();

  const parsed = CoverageSet.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Datos de cobertura inválidos.",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }
  const { patientId, insurerId, insurerName, planName, payerPlanId, memberId, resetCopago } = parsed.data;
  const caps = await memberCapabilitiesForActor(actor);

  // RLS-guarded: the ownership check, the insurer lookup and the write of the
  // Coverage row all run inside the same tenant GUC transaction. Previously
  // the ownership check sat OUTSIDE any tx, so a race that flipped the
  // patient's tenantId between check and write could attach coverage to a
  // foreign patient (audit finding: critical race).
  const result = await runWithRls(actor.tenantId, async (tx) => {
    const owned = await tx.patient.findFirst({
      where: { id: patientId, tenantId: actor.tenantId },
      select: { id: true },
    });
    if (!owned) return { ok: false as const, error: "Paciente no encontrado." };
    // T3c-1b (§23.5): la cobertura es dato administrativo; la carga también la recepción (`admin` + `editAdmin`).
    const denied = adminEditDenied(await patientAccessFor(actor, patientId, tx), caps);
    if (denied) return { ok: false as const, error: denied };

    let resolvedName = "";
    let resolvedInsurerId: string | null = null;
    let resolvedIsParticular = false;
    let insurerPayerId: string | null = null;
    if (insurerId) {
      const ins = await tx.insurer.findFirst({
        where: { id: insurerId, tenantId: actor.tenantId },
        select: { id: true, name: true, isParticular: true, payerId: true },
      });
      if (!ins) return { ok: false as const, error: "Obra social no encontrada." };
      resolvedInsurerId = ins.id;
      resolvedName = ins.name;
      resolvedIsParticular = ins.isParticular;
      insurerPayerId = ins.payerId;
    } else if (insurerName) {
      // Free-form ("Otra"): normalize + link to the catalogue if it matches.
      const r = await resolveInsurerName(actor.tenantId, insurerName, tx);
      resolvedInsurerId = r.insurerId;
      resolvedName = r.name;
    }

    // B1 (catálogo): plan de la prestadora. La FK `Coverage.payerPlanId`
    // saltea RLS (y en prod la conexión tiene BYPASSRLS), así que el plan se
    // valida acá, en la misma tx: global o propuesto por ESTE consultorio, no
    // archivado, y de la prestadora vinculada a la OS elegida. Sin OS
    // vinculada al catálogo no hay plan posible (si no, `payerId` vacío
    // aceptaría el plan de cualquier prestadora). Particular nunca lleva plan.
    let resolvedPlan: { id: string; name: string } | null = null;
    if (payerPlanId) {
      if (!resolvedInsurerId || resolvedIsParticular || !insurerPayerId) {
        return { ok: false as const, error: "Plan no encontrado para esta obra social." };
      }
      resolvedPlan = await findUsablePayerPlan(tx, actor.tenantId, payerPlanId, insurerPayerId);
      if (!resolvedPlan) return { ok: false as const, error: "Plan no encontrado para esta obra social." };
    }

    const existing = await tx.coverage.findFirst({
      where: { patientId },
      orderBy: { id: "desc" }, // same "active" row the resolver reads
      select: {
        id: true,
        insurer: true,
        insurerId: true,
        copagoCents: true,
        insurerRef: { select: { isParticular: true } },
      },
    });

    // "Particular" = sin fila o fila apuntando al Insurer isParticular.
    const norm = (s: string) => s.trim().toLowerCase();
    const newIsParticular = !resolvedName || resolvedIsParticular;
    const oldIsParticular = !existing || existing.insurerRef?.isParticular === true;
    const sameOs =
      newIsParticular || oldIsParticular
        ? newIsParticular && oldIsParticular
        : existing!.insurerId && resolvedInsurerId
          ? existing!.insurerId === resolvedInsurerId
          : norm(existing!.insurer) === norm(resolvedName);

    const copagoReset = !sameOs && resetCopago === true && existing?.copagoCents != null;
    const keptCopago = !existing ? null : sameOs || !resetCopago ? existing.copagoCents : null;

    if (existing) {
      // Single-active: drop legacy duplicates, keep the row we update.
      await tx.coverage.deleteMany({ where: { patientId, id: { not: existing.id } } });
    }

    if (!resolvedName) {
      // → Particular sin OS. Si queda un copago propio, se materializa como
      // fila "Particular" con el override (el resolver lo lee por hasCoverage).
      if (existing && keptCopago != null) {
        if (!oldIsParticular) {
          const particular = await tx.insurer.findFirst({
            where: { tenantId: actor.tenantId, isParticular: true },
            select: { id: true, name: true },
          });
          await tx.coverage.update({
            where: { id: existing.id },
            data: {
              insurer: particular?.name ?? "Particular",
              insurerId: particular?.id ?? null,
              planName: null,
              payerPlanId: null,
              memberId: null,
              validUntil: null,
              copagoCents: keptCopago,
            },
          });
        }
      } else if (existing) {
        await tx.coverage.deleteMany({ where: { patientId } });
      }
    } else if (existing) {
      await tx.coverage.update({
        where: { id: existing.id },
        data: {
          insurer: resolvedName,
          insurerId: resolvedInsurerId,
          // `planName` = cache de display: con plan del catálogo, su nombre.
          payerPlanId: resolvedPlan?.id ?? null,
          planName: resolvedPlan?.name ?? (planName?.trim() || null),
          memberId: memberId?.trim() || null,
          copagoCents: keptCopago,
          // La vigencia es de la credencial: se conserva solo con la misma OS.
          ...(sameOs ? {} : { validUntil: null }),
        },
      });
    } else {
      await tx.coverage.create({
        data: {
          patientId,
          insurer: resolvedName,
          insurerId: resolvedInsurerId,
          payerPlanId: resolvedPlan?.id ?? null,
          planName: resolvedPlan?.name ?? (planName?.trim() || null),
          memberId: memberId?.trim() || null,
        },
      });
    }
    // PL-A (plata): la cobertura decide el copago; el audit va en la tx del write.
    await auditInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId ?? undefined,
      action: "patient.coverage.update",
      entity: "Patient",
      entityId: patientId,
      payload: {
        insurer: resolvedName || "Particular",
        insurerId: resolvedInsurerId,
        payerPlanId: resolvedPlan?.id ?? null,
        osChanged: !sameOs,
        copagoReset,
      },
    });
    return {
      ok: true as const,
      resolvedName,
      resolvedInsurerId,
      payerPlanId: resolvedPlan?.id ?? null,
      osChanged: !sameOs,
      copagoReset,
    };
  });

  if (!result.ok) return { ok: false, error: result.error };
  revalidatePath(`/pacientes/${patientId}`);
  revalidatePath("/agenda");
  return { ok: true, data: undefined };
}

/**
 * Billing preview for the booking modal: the patient's obra social + what the
 * turno would charge, computed with THE SAME resolver the booking uses
 * (`resolveBookingCopagoCents`, AUDIT §5 precedence). Prefills the editable
 * copago row when a patient is picked.
 *
 * A2a-S08: antes calculaba `override ?? insurer ?? particular ?? 0` a mano:
 * sin el escalón "precio del servicio", una OS libre sin catálogo mostraba $0
 * en el modal y el turno cobraba el precio del servicio.
 *
 * `serviceId` opcional: sin él se usa el primer servicio del tenant en el
 * orden del modal (`listServices`, nombre asc). El modal lo re-consulta al
 * cambiar de servicio. `source` dice de qué escalón salió el monto.
 *
 * CF3 PR-C2 (D-CF3-1): `practitionerId` opcional = el profesional del turno. Con él entra a la escalera
 * `PractitionerService.priceCents` de ese par (y `source` = «precio del profesional» cuando gana ese escalón), igual
 * que la agenda, el link de pago y el turnero (paridad en tests/integration/cf3-ladder-callers.test.ts). Sin él, la
 * conducta de antes de CF3. Se valida contra el tenant en la misma lectura (`where: { tenantId }`): un id de otro
 * consultorio o inexistente no trae fila y cotiza como sin profesional, sin error (es una lectura de preview).
 * Returns null when the actor has `basic`/`none` access to the patient.
 */
export async function getPatientBillingPreview(
  patientId: string,
  serviceId?: string,
  practitionerId?: string
): Promise<{
  obraSocial: string;
  copagoCents: number;
  source: BillingPreviewSource;
  /** Servicio cuyo precio se usó (el pedido, o el default si no vino). */
  serviceId: string | null;
} | null> {
  const actor = await getActor();
  const access = await patientAccessFor(actor, patientId);
  // T3c-1b (§23.5): el monto y la OS son datos de cobro, no HC: los lee todo nivel `admin` (Secretaria, Admin,
  // Facturación, Titular sin agenda), que es quien carga turnos y cobra. `basic` (kine ajeno) sigue sin verlo.
  if (access !== "full" && access !== "admin") return null;
  // Por RPC llega cualquier cosa: un id que no es un string corto se ignora (= sin profesional), no llega a Prisma.
  const proId = typeof practitionerId === "string" && practitionerId.length > 0 && practitionerId.length <= 64
    ? practitionerId
    : null;
  // Una sola tx (antes eran dos en paralelo: la cobertura con una tx propia y el servicio en otra).
  const { b, service, practitionerPriceCents } = await runWithRls(actor.tenantId, async (tx) => {
    const billing = await resolvePatientBillingInTx(tx, patientId, actor.tenantId);
    const svc = await tx.service.findFirst({
      // BC4 (W2-REV-7, INT-W2): sin `serviceId`, el «primero por nombre» es entre los VIVOS; con id se respeta el pedido
      // (un turno existente puede tener un servicio ya archivado, D-ARC-7).
      where: { tenantId: actor.tenantId, ...(serviceId ? { id: serviceId } : { archivedAt: null }) },
      orderBy: { name: "asc" },
      select: { id: true, priceCents: true },
    });
    const pro = svc && proId ? await getPractitionerPriceCentsInTx(tx, actor.tenantId, proId, svc.id) : null;
    return { b: billing, service: svc, practitionerPriceCents: pro };
  });
  const copagoCents = resolveBookingCopagoCents({
    bookingOverride: null,
    coverageOverride: b.coverageOverride,
    hasCoverage: b.hasCoverage,
    insurerCopago: b.insurerCopago,
    particularCopago: b.particularCopago,
    servicePriceCents: service?.priceCents ?? 0,
    practitionerPriceCents,
    insurerIsParticular: b.isParticular,
  });
  return {
    obraSocial: b.obraSocial,
    copagoCents,
    source: billingPreviewSource(b, practitionerPriceCents),
    serviceId: service?.id ?? null,
  };
}

/**
 * Update the patient's DEFAULT copago — a per-patient override stored on
 * their Coverage row. Triggered by the "¿Actualizar el copago?" prompt in
 * the booking modal ("ambas opciones": the turno keeps its own override, and
 * this makes the new amount the patient's standing value going forward). If
 * the patient has no coverage (Particular), attach a Particular row carrying
 * the override.
 */
// BO3-F: el cuerpo va en `setPatientDefaultCopagoImpl`; el wrapper convierte el ReadOnlyModeError (modo lectura / soporte)
// en `{ ok:false, error }` para que en prod Next no redacte el mensaje (lib/read-only-result.ts).
export async function setPatientDefaultCopago(...args: Parameters<typeof setPatientDefaultCopagoImpl>): Promise<ActionResult> {
  return withReadOnlyResult(() => setPatientDefaultCopagoImpl(...args));
}

async function setPatientDefaultCopagoImpl(input: {
  patientId: string;
  copagoCents: number;
}): Promise<ActionResult> {
  const actor = await getActor();
  // Mismo tope que `BookingCreate.copagoCents` (centavos Int).
  if (!Number.isFinite(input.copagoCents) || input.copagoCents < 0 || input.copagoCents > 100_000_00) {
    return { ok: false, error: "Copago inválido." };
  }
  const copago = Math.round(input.copagoCents);
  const caps = await memberCapabilitiesForActor(actor);
  const result = await runWithRls(actor.tenantId, async (tx) => {
    const owned = await tx.patient.findFirst({
      where: { id: input.patientId, tenantId: actor.tenantId },
      select: { id: true },
    });
    if (!owned) return { ok: false as const, error: "Paciente no encontrado." };
    // T3c-1b (§23.5): el copago propio lo actualiza también la recepción desde el modal del turno.
    const denied = adminEditDenied(await patientAccessFor(actor, input.patientId, tx), caps);
    if (denied) return { ok: false as const, error: denied };
    // `orderBy id desc`: la fila ACTIVA (la que lee el resolver). Sin orden,
    // con filas legacy duplicadas se podía escribir el override en otra.
    const coverage = await tx.coverage.findFirst({
      where: { patientId: input.patientId },
      orderBy: { id: "desc" },
      select: { id: true },
    });
    if (coverage) {
      await tx.coverage.update({ where: { id: coverage.id }, data: { copagoCents: copago } });
    } else {
      // No coverage → Particular. Attach a Particular row with the override.
      const particular = await tx.insurer.findFirst({
        where: { tenantId: actor.tenantId, isParticular: true },
        select: { id: true, name: true },
      });
      await tx.coverage.create({
        data: {
          patientId: input.patientId,
          insurer: particular?.name ?? "Particular",
          insurerId: particular?.id ?? null,
          copagoCents: copago,
        },
      });
    }
    // PL-A (plata): en la misma tx; si el audit falla, el copago no queda.
    await auditInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId ?? undefined,
      action: "patient.copago.update",
      entity: "Patient",
      entityId: input.patientId,
      payload: { copagoCents: copago },
    });
    return { ok: true as const };
  });
  if (!result.ok) return { ok: false, error: result.error };
  revalidatePath(`/pacientes/${input.patientId}`);
  revalidatePath("/agenda");
  return { ok: true, data: undefined };
}

/**
 * Re-assign a patient to another practitioner of the same tenant — or
 * unassign (set to `null` = "consultorio común").
 *
 * Auth: OWNER + ADMIN only (PRACTITIONER could only see their own
 * patients in per-kine mode and shouldn't be able to give them away).
 * The visibility filter already enforces who sees what, so we just
 * enforce the role on write.
 */
// BO3-F: el cuerpo va en `assignPatientToPractitionerImpl`; el wrapper convierte el ReadOnlyModeError (modo lectura / soporte)
// en `{ ok:false, error }` para que en prod Next no redacte el mensaje (lib/read-only-result.ts).
export async function assignPatientToPractitioner(...args: Parameters<typeof assignPatientToPractitionerImpl>): Promise<ActionResult> {
  return withReadOnlyResult(() => assignPatientToPractitionerImpl(...args));
}

/**
 * PL-Z (pendiente b): `.strict()` — un campo de más es un caller roto, no algo que se ignora en silencio — y los ids
 * con tope de largo (antes llegaban crudos a Prisma).
 */
/**
 * T3-Z M2: quién decide «quién ve la HC» (reasignar, compartir) = `tenant.sensitive`. Copy alineado con el de
 * `requireTenantSensitive` (lib/authz.ts) y con «el titular o el administrador» del resto de T3-Z.
 */
const SENSITIVE_WHO = "el titular o el administrador o profesional con «Configuración»";
const SENSITIVE_PATIENT_ACCESS_COPY = (what: string) => `Solo ${SENSITIVE_WHO} puede ${what}.`;

const AssignPatientInput = z
  .object({
    patientId: z.string().min(1).max(64),
    practitionerId: z.string().min(1).max(64).nullable(),
  })
  .strict();

async function assignPatientToPractitionerImpl(raw: {
  patientId: string;
  practitionerId: string | null;
}): Promise<ActionResult> {
  const actor = await getActor();
  // PL-3b (C-PL5): por MIEMBRO, no por rol. Antes `isTenantAdminRole(role)` le dejaba reasignar a un ADMIN al que el
  // Titular le sacó «Configuración». T3-Z M2: `tenant.sensitive` (lo delicado de Configuración), no `tenant.admin`:
  // reasignar decide quién tiene la HC completa, y con `tenant.admin` la Secretaria con «Configuración» se la daba a
  // cualquier profesional, aunque el corte de staff (T3) le saca justo «quién ve la HC». `memberCapabilitiesForActor`
  // y no `requireTenantSensitive`: ahí soporte trae `SUPPORT_CAPS` (con `tenant.sensitive`); acá vale como la
  // Secretaria y no reasigna. `createPatient` con `assignTo` no cambia (el alta de la recepción elige profesional).
  if (!(await memberCapabilitiesForActor(actor)).has("tenant.sensitive")) {
    return { ok: false, error: SENSITIVE_PATIENT_ACCESS_COPY("reasignar pacientes") };
  }
  const parsed = AssignPatientInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Datos inválidos" };
  const input = parsed.data;

  // PL-Z (pendiente b): lectura, validación del profesional, update y audit en UNA tx. Antes eran tres `runWithRls`:
  // el `from` del audit podía ser viejo (otra reasignación en el medio) y el profesional validado podía dejar de
  // atender antes del update. El `FOR UPDATE` del paciente serializa dos reasignaciones simultáneas.
  const res = await runWithRls(actor.tenantId, async (tx) => {
    const locked = await tx.$queryRaw<{ assignedPractitionerId: string | null }[]>`
      SELECT "assignedPractitionerId" FROM "Patient"
      WHERE "id" = ${input.patientId} AND "tenantId" = ${actor.tenantId}
      FOR UPDATE`;
    if (locked.length === 0) return { ok: false as const, error: "Paciente no encontrado." };
    const from = locked[0].assignedPractitionerId;

    if (input.practitionerId) {
      // P0.Z (H-b2): mismo filtro que `createPatient` (`clinicalMembershipWhere`, membresía
      // aceptada). Re-asignar a la Secretaria o a Facturación no les da HC
      // (PD-13) y dejaba al paciente sin profesional con full salvo OWNER/ADMIN.
      // T3c-1b (§23.2/§23.5): además, no deshabilitado (mismo filtro que el alta).
      const prac = await tx.practitioner.findFirst({
        where: { id: input.practitionerId, ...bookablePractitionerWhere(actor.tenantId, { includeDisabledFilter: true }) },
        select: { id: true },
      });
      if (!prac) return { ok: false as const, error: "Elegí un profesional activo del consultorio con acceso clínico." };
    }

    // PL-A (acceso): reasignar cambia quién ve la HC completa → audit en la tx del write.
    // ZA-6 (cierre de BC1, C-IMP7): «Consultorio común» elegido a propósito apaga la auto-asignación del primer turno,
    // igual que «Asignar a…» en lote (`patients-bulk-assign.ts`). Con `null → null` el trigger de M30 no la apagaba
    // (`IS DISTINCT FROM`) y el primer turno lo asignaba igual. A un profesional ya la apaga el trigger.
    await tx.patient.updateMany({
      where: { id: input.patientId, tenantId: actor.tenantId },
      data: {
        assignedPractitionerId: input.practitionerId,
        ...(input.practitionerId === null ? { autoAssignOnFirstBooking: false } : {}),
      },
    });
    await auditInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId ?? undefined,
      action: "patient.reassign",
      entity: "Patient",
      entityId: input.patientId,
      payload: { from, to: input.practitionerId },
    });
    return { ok: true as const, data: undefined, changed: from !== input.practitionerId };
  });
  if (!res.ok) return res;
  // CF4 (D-CF4-2): «Te asignaron un paciente» al profesional NUEVO, después del commit. Re-guardar el mismo profesional
  // (el select del perfil manda el valor actual) o pasar a «sin asignar» no avisa a nadie.
  if (res.changed && input.practitionerId) {
    await notifyPatientPush(actor.tenantId, changeBy(actor), {
      kind: "assigned",
      source: "staff",
      patientId: input.patientId,
      assignedPractitionerId: input.practitionerId,
    });
  }
  revalidatePath(`/pacientes/${input.patientId}`);
  revalidatePath("/pacientes");
  return { ok: true, data: undefined };
}

/**
 * Invitación al portal del paciente (IAM-3c).
 *
 * Antes usaba `inviteUserByEmail` de Supabase: flujo implícito (link a la Site URL = localhost, §19.1 #3),
 * plantilla genérica sin la marca del consultorio, y a un paciente YA vinculado le volvía a mandar un invite
 * que GoTrue rechaza («already registered»): el reenvío fallaba siempre. Ahora, como el resto del bloque IAM
 * (ADR: la app manda los mails, Supabase solo emite tokens):
 *   - link de acceso de un clic con `issueAccessLink({ kind: "magiclink", next: "/portal/c/<slug>" })` a
 *     NUESTRO `/auth/confirm`. Sirve igual para la primera vez y para reenviar: si el paciente no tiene
 *     cuenta, GoTrue la crea sin confirmar [S4] (aceptable: la ficha la cargó el consultorio, y la cuenta
 *     solo se confirma al abrir el link desde su buzón); si ya la tiene, es un magiclink común;
 *   - mail `portal_invite` por `sendEmail`, remitente «<Consultorio> vía <marca>» (`FROM_NAME_SUFFIX`), Reply-To = el email
 *     público del consultorio;
 *   - el resultado dice la verdad (como el staff en IAM-2a): `emailSent` = el transporte lo aceptó;
 *     `transport`/`emailStatus`/`emailReason` explican por qué no (entorno sin mails, proveedor, link no
 *     emitido). `portalUrl` es la URL pública del portal (no lleva token: se puede mostrar para copiar).
 *
 * El vínculo `Patient.userId` NO se hace acá. ES4 S24v (brief §3.4): la invitación lleva un token HMAC de 7 días
 * (`makePortalInviteToken`: esta ficha, este consultorio, este email) y vincula `/portal/vincular` con un POST y CAS.
 * Antes el link iba a `/portal/c/<slug>` y el vínculo dependía del auto-vínculo por email, que desde PD-15 se niega con
 * dos fichas del mismo email (`ambiguous`): justo el caso en que el consultorio tiene que poder decir CUÁL ficha.
 * El mail lleva dos links: el magic link (`next=/portal/vincular?t=…`, vence en 1 h, GoTrue) y el de respaldo a
 * `/portal/vincular?t=…` (7 días; pide entrar con el mismo email). El token no se loguea ni va al audit.
 *
 * Staff ≠ paciente (AUDIT §5.22): si el email es de alguien del equipo de ESTE consultorio, se rechaza con el
 * motivo (dato propio del consultorio). De otros consultorios no se consulta: sería un oráculo cross-tenant.
 */
export async function sendPatientPortalInvite(input: {
  patientId: string;
}): Promise<
  ActionResult<{
    emailSent: boolean;
    portalUrl: string;
    transport: EmailTransportName | null;
    emailStatus: "sent" | "skipped" | "failed" | "blocked";
    emailReason: string | null;
  }>
> {
  const actor = await getActor();
  // BO-Z (A1): emite el link y manda el mail ANTES de escribir nada; sin este corte un consultorio en solo lectura
  // (o una sesión de soporte) mandaba la invitación igual.
  const readOnly = writableError(actor);
  if (readOnly) return { ok: false, error: readOnly };
  // CF3 ZF2: paciente, acceso y equipo en UNA tx (antes eran tres `runWithRls` sueltos: tres BEGIN/COMMIT y tres
  // set_config del GUC por invitación). Mismo orden de cortes y mismos mensajes; el mail y el audit siguen afuera.
  const gate = await runWithRls(actor.tenantId, async (tx) => {
    const patient = await tx.patient.findFirst({
      where: { id: input.patientId, tenantId: actor.tenantId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        userId: true,
        tenant: { select: { slug: true, name: true, publicEmail: true } },
      },
    });
    if (!patient) return { ok: false as const, error: "Paciente no encontrado." };
    // A2a-S08: invitar al portal expone la historia del paciente → acceso `full`.
    if ((await patientAccessFor(actor, patient.id, tx)) !== "full") {
      return { ok: false as const, error: "No tenés acceso completo a este paciente: solo podés verlo." };
    }
    if (!patient.email) {
      return { ok: false as const, error: "El paciente no tiene email cargado." };
    }
    const email = patient.email.trim().toLowerCase();
    const staffHere = await tx.membership.findMany({
      where: { tenantId: actor.tenantId, user: { email: emailEqualsFilter(email) } },
      select: { user: { select: { email: true } } },
      take: 5,
    });
    if (staffHere.some((m) => sameEmail(m.user.email, email))) {
      return {
        ok: false as const,
        error: "Ese email es de alguien del equipo del consultorio: el portal de pacientes es para otro email.",
      };
    }
    return { ok: true as const, patient, email };
  });
  if (!gate.ok) return { ok: false, error: gate.error };
  const { patient, email } = gate;

  // A3a-S-rl: cada llamada manda un mail y no había límite (spam + cuota de
  // envío). 10/h por actor + 1 cada 10 min por destinatario (hash del email,
  // nunca en claro). Va después de los chequeos de acceso para que un rechazo
  // por permisos no consuma cupo.
  const rl = await rateLimitAll([
    { key: `portal-invite:actor:${actor.userId ?? actor.tenantId}`, limit: 10, windowMs: 3_600_000 },
    { key: `portal-invite:to:${hashKeyPart(email)}`, limit: 1, windowMs: 600_000 },
  ]);
  if (!rl.ok) return { ok: false, error: rateLimitedMessage(rl.retryAfterMs) };

  const portalUrl = `${env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}/portal/c/${patient.tenant.slug}`;
  const linked = patient.userId != null;

  let outcome: {
    emailSent: boolean;
    transport: EmailTransportName | null;
    emailStatus: "sent" | "skipped" | "failed" | "blocked";
    emailReason: string | null;
  };
  const appUrl = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  const invitePath = portalVincularPath(
    makePortalInviteToken({ patientId: patient.id, tenantId: actor.tenantId, email })
  );
  const link = await issueAccessLink({ email, kind: "magiclink", next: invitePath });
  if (!link.ok) {
    logger.warn("patient.portal_invite.link_failed", { code: link.code });
    outcome = { emailSent: false, transport: null, emailStatus: "failed", emailReason: `link_${link.code}` };
  } else {
    const r = await sendEmail({
      ...portalInviteEmail({ tenantName: patient.tenant.name, url: link.url, fallbackUrl: `${appUrl}${invitePath}` }),
      kind: "portal_invite",
      to: email,
      tenantId: actor.tenantId,
      entity: "Patient",
      entityId: patient.id,
      fromName: patient.tenant.name,
      replyTo: patient.tenant.publicEmail || null,
      actorId: actor.userId ?? null,
    });
    outcome = r.ok
      ? { emailSent: true, transport: r.transport, emailStatus: "sent", emailReason: null }
      : {
          emailSent: false,
          transport: r.transport,
          emailStatus: r.transport === "blocked" ? "blocked" : r.skipped ? "skipped" : "failed",
          emailReason: r.reason,
        };
  }

  // PL-A (acceso): la invitación no escribe filas propias (el vínculo lo hace el login), así que el audit es el
  // único write y va en su propia tx con el GUC del consultorio (`auditInTx`; no el canal service).
  await runWithRls(actor.tenantId, (tx) =>
    auditInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId ?? undefined,
      // Con la ficha ya vinculada es un reenvío (la actividad del paciente lo muestra distinto).
      action: linked ? "patient.portal_invite.resend" : "patient.portal_invite",
      entity: "Patient",
      entityId: patient.id,
      payload: { emailSent: outcome.emailSent, transport: outcome.transport, emailStatus: outcome.emailStatus, linked },
    })
  );
  return { ok: true, data: { ...outcome, portalUrl } };
}

/**
 * Bulk archive (or unarchive) patients. Validates tenant ownership on
 * every id, so a client can't sneak ids of patients they don't own.
 * Returns the count of rows that actually changed.
 */
// BO3-F: el cuerpo va en `bulkArchivePatientsImpl`; el wrapper convierte el ReadOnlyModeError (modo lectura / soporte)
// en `{ ok:false, error }` para que en prod Next no redacte el mensaje (lib/read-only-result.ts).
export async function bulkArchivePatients(
  ...args: Parameters<typeof bulkArchivePatientsImpl>
): Promise<ActionResult<{ updated: number }> & { notice?: string }> {
  return withReadOnlyResult(() => bulkArchivePatientsImpl(...args));
}

async function bulkArchivePatientsImpl(input: {
  ids: string[];
  archived: boolean;
  /** L9 (P2-S15): igual que en `setPatientArchived`; default `pause`. */
  plansAction?: PatientArchivePlansAction;
}): Promise<ActionResult<{ updated: number }> & { notice?: string }> {
  const actor = await getActor();
  const plansAction = parsePlansAction(input.plansAction);
  if (!plansAction) return { ok: false, error: "Acción sobre los planes inválida." };
  if (input.ids.length === 0) return { ok: true, data: { updated: 0 } };
  if (input.ids.length > 200) {
    return { ok: false, error: "Demasiados pacientes a la vez (máx 200)." };
  }
  // A2b-S-vis: todo-o-nada. Mismo gate `full` que `setPatientArchived`; si
  // algún id es ajeno (otro tenant / inexistente) o de acceso básico, no se
  // archiva NINGUNO y se dice cuántos fallaron. Antes los ids ajenos se
  // descartaban en silencio y los básicos se archivaban.
  const ids = Array.from(new Set(input.ids));
  let outcome:
    | { kind: "missing"; n: number }
    | { kind: "basic"; n: number }
    | { kind: "ok"; count: number; refs: BookingChangeRef[]; plans: PatientArchivePlansResult | null };
  try {
    outcome = await runWithRls(actor.tenantId, async (tx) => {
      const access = await bulkPatientAccess(actor, ids, tx);
      const missing = ids.filter((id) => !access.has(id)).length;
      const basic = ids.filter((id) => access.has(id) && access.get(id) !== "full").length;
      if (missing > 0) return { kind: "missing" as const, n: missing };
      if (basic > 0) return { kind: "basic" as const, n: basic };
      // L9: todos los `lockPlanPatient` en una sentencia, ordenados, antes de
      // cualquier fila (C2 (0)); todo-o-nada con el archivado.
      const plans = input.archived
        ? await applyPatientArchivePlansInTx(tx, actor, { patientIds: ids, action: plansAction, now: new Date() })
        : null;
      // ES4-Z (M1): igual que `setPatientArchived`, archivar desvincula la cuenta del portal, con un audit por ficha.
      // BC4 (C-ARC7/C-ARC8): con rastro (`portalUnlinkedUserId/At`) y el userId en el audit; una sentencia (antes eran
      // dos: buscar las vinculadas y desvincularlas).
      const now = new Date();
      if (input.archived) {
        const linked = await tx.$queryRaw<{ id: string; userId: string }[]>`
          UPDATE "Patient"
             SET "portalUnlinkedUserId" = "userId", "portalUnlinkedAt" = ${now}, "userId" = NULL, "updatedAt" = ${now}
           WHERE "id" = ANY(${ids}::text[]) AND "tenantId" = ${actor.tenantId} AND "userId" IS NOT NULL
          RETURNING "id", "portalUnlinkedUserId" AS "userId"`;
        // `auditInTx` uno por uno (máx. 200) y no `createMany`: así cada fila lleva el `supportSessionId` si lo hay.
        for (const p of [...linked].sort((a, b) => a.id.localeCompare(b.id))) {
          await auditInTx(tx, {
            tenantId: actor.tenantId,
            actorId: actor.userId ?? undefined,
            action: "patient.portal.unlink",
            entity: "Patient",
            entityId: p.id,
            payload: { reason: "archived", userId: p.userId },
          });
        }
      }
      const r = await tx.patient.updateMany({
        where: { id: { in: ids }, tenantId: actor.tenantId },
        data: input.archived
          ? { archivedAt: now, archivedByUserId: actor.userId }
          : { archivedAt: null, archivedByUserId: null },
      });
      return { kind: "ok" as const, count: r.count, refs: plans?.refs ?? [], plans };
    });
  } catch (e) {
    const r = patientArchivePlansRejection(e);
    if (r) return r;
    // BC4 (C-ARC5): restaurar en lote con un DNI vivo igual → copy (todo-o-nada, como el resto del lote), nunca 500.
    const conflict = input.archived ? null : patientRestoreConflict(e);
    if (conflict) return { ok: false, error: conflict };
    throw e;
  }
  if (outcome.kind === "missing") {
    return { ok: false, error: "Algunos pacientes no se encontraron. Recargá la lista." };
  }
  if (outcome.kind === "basic") {
    return {
      ok: false,
      error:
        outcome.n === 1
          ? "No tenés acceso completo a 1 de los pacientes elegidos. No se archivó ninguno."
          : `No tenés acceso completo a ${outcome.n} de los pacientes elegidos. No se archivó ninguno.`,
    };
  }
  // CF4: idem `setPatientArchived` (refs etiquetados por plans-lifecycle, PNW).
  if (outcome.refs.length) await afterBookingsCommitted(actor.tenantId, outcome.refs, { by: changeBy(actor) });
  await expireArchivedPlanCharges(actor.tenantId, outcome.plans?.expireChargeIds ?? []);
  revalidatePath("/pacientes");
  const notice = patientArchiveMoneyNotice(outcome.plans);
  return { ok: true, data: { updated: outcome.count }, ...(notice ? { notice } : {}) };
}

/**
 * Activity feed for a patient — every AuditEvent that touches the
 * patient row OR any of its child entities (PatientFile, Booking,
 * TreatmentProgram, Session, Coverage, EvaScore). Most recent first.
 *
 * A2b-S-vis: exige acceso `full`. Los payloads del audit llevan nombres de
 * archivos, títulos de planes y cambios de diagnóstico: con acceso básico
 * el feed filtraba HC que la ficha misma esconde. Básico/ajeno → `[]`.
 *
 * BC2 · R-PAT (R21, PA-10, C-HCR2/C-HCR3): `full` = DATOS, ya no alcanza para los payloads clínicos. Paciente, turnos y
 * planes van siempre (ids, conteos y nombres de campo: operativos, sin texto); una SESIÓN solo si su parte clínica es
 * visible para quien mira (el payload lleva dolor/esfuerzo: equipo del plan o autor de la sesión) y un ARCHIVO solo si
 * el archivo es visible (el payload lleva su nombre: autor, AUTHOR/custodia o grant FILE). Lo decide el resolver único
 * (+1 sentencia: el scope de este paciente).
 */
// HD-3 (PV §27): tope del feed. Next expone el export como RPC y `take` iba directo de `opts.limit` a Prisma: sin tope
// un cliente pedía todo el audit del paciente, y un negativo hace que Prisma lea desde el FINAL (los más viejos).
// Clamp (no rechazo) como `patientBookingsSummaryInTx`: es una lectura y el llamador real pide 80.
const ACTIVITY_LIMIT_DEFAULT = 60;
const ACTIVITY_LIMIT_MAX = 200;

export async function getPatientActivity(
  patientId: string,
  opts: { limit?: number } = {}
): Promise<ActivityEvent[]> {
  if (typeof patientId !== "string" || !patientId || patientId.length > 64) return [];
  const rawLimit = Math.trunc(Number(opts?.limit)) || ACTIVITY_LIMIT_DEFAULT;
  const limit = Math.min(Math.max(rawLimit, 1), ACTIVITY_LIMIT_MAX);
  const actor = await getActor();
  const loaded = await runWithRls(actor.tenantId, async (tx) => {
    if (await hcAccessError(actor, patientId, tx)) return null;
    const row = await tx.patient.findFirst({
      where: { id: patientId, tenantId: actor.tenantId },
      select: {
        id: true,
        bookings: { select: { id: true } },
        programs: {
          // `clinicalAuthorPractitionerId`: el suplente ve los eventos de SU sesión (C-HCR6).
          select: { id: true, sessions: { select: { id: true, clinicalAuthorPractitionerId: true } } },
        },
        files: { select: { id: true, authorPractitionerId: true } },
      },
    });
    if (!row) return null;
    return { owned: row, scope: await loadClinicalScope(tx, actor, [row.id]) };
  });
  if (!loaded) return [];
  const { owned, scope } = loaded;

  const childEntities: Record<string, string[]> = {
    Patient: [owned.id],
    Booking: owned.bookings.map((b) => b.id),
    TreatmentProgram: owned.programs.map((p) => p.id),
    Session: owned.programs.flatMap((p) =>
      p.sessions
        .filter((s) =>
          sessionClinicalVisible(scope, { patientId: owned.id, programId: p.id, clinicalAuthorPractitionerId: s.clinicalAuthorPractitionerId })
        )
        .map((s) => s.id)
    ),
    PatientFile: owned.files
      .filter((f) => clinicalVisible(scope, { kind: "file", patientId: owned.id, fileId: f.id, authorPractitionerId: f.authorPractitionerId }))
      .map((f) => f.id),
  };

  const orFragments = Object.entries(childEntities)
    .filter(([, ids]) => ids.length > 0)
    .map(([entity, ids]) => ({ entity, entityId: { in: ids } }));

  if (orFragments.length === 0) return [];

  const allEvents = await runWithRls(actor.tenantId, (tx) => tx.auditEvent.findMany({
    where: { tenantId: actor.tenantId, OR: orFragments },
    orderBy: { createdAt: "desc" },
    take: limit,
  }));
  const events = await visibleActivityEvents(actor, owned.id, scope, allEvents);

  // Resolve actor names in a single round-trip.
  const userIds = Array.from(
    new Set(events.map((e) => e.actorId).filter(Boolean) as string[])
  );
  const users = userIds.length
    ? await prisma.userProfile.findMany({
        where: { id: { in: userIds } },
        select: { id: true, fullName: true, email: true },
      })
    : [];
  // DIR-0: el actor puede no ser profesional (Secretaria/Admin) y nunca se muestra su email como nombre.
  const userMap = new Map(users.map((u) => [u.id, displayUserName(u.fullName)]));

  return events.map((e) => ({
    id: e.id,
    action: e.action,
    entity: e.entity,
    entityId: e.entityId,
    createdAt: e.createdAt,
    actorName: e.actorId ? userMap.get(e.actorId) ?? "Sistema" : "Sistema",
    ip: e.ip,
    payload: (e.payload as Record<string, unknown> | null) ?? null,
  }));
}

/** Lo que `visibleActivityEvents` mira de cada evento (`AuditEvent` de Prisma lo cumple). */
type ActivityAuditRow = { entity: string; action: string; actorId: string | null; payload: unknown };

/**
 * BC2 (ZA-3, C-HCR2 / PA-10): los eventos de HC se auditan con `entity: "Patient"` (para que la Actividad los lea por
 * paciente), así que «Patient entra siempre» listaba «Ficha cargada · <autor> · fecha» con `noteId`, tipo y
 * diagnósticos de fichas que el actor NO ve: revelaba que existe HC ajena, de quién y cuándo (más que el
 * `hasHiddenHistory` que frenó W3-REV-6). Quedan solo los eventos de registros visibles:
 *   - con `noteId`/`amendsNoteId` (fichas: crear, editar, enmendar, anular, descargar; `patientDocument.share`) o
 *     `documentId` (documento compartido: revocar, descargar, WhatsApp): su RAÍZ tiene que ser visible (las enmiendas y
 *     los documentos heredan de la raíz, C-HCR2). Las fichas y documentos se resuelven en UNA sentencia, solo si hay
 *     eventos así (0 en el caso de siempre, `[HCR-R-PAT8]`);
 *   - `hc.grant`/`hc.revoke` (llevan `authorPractitionerId`): si el autor del permiso es alguien cuya HC veo entera
 *     (yo, AUTHOR o CUSTODY hacia mí) o el destinatario soy yo;
 *   - `patient.diagnosis.update` (el resumen POR AUTOR, sin texto): si quien lo escribió es un autor que veo.
 * Un evento clínico que no se puede resolver (ficha borrada, payload raro) no se muestra: ante la duda, oculto.
 * El resto (datos, turnos, planes, sesiones y archivos ya filtrados por entidad) pasa igual. Puede devolver menos de
 * `limit` eventos: se filtra después del `take` para no sumar sentencias por fila.
 */
async function visibleActivityEvents<E extends ActivityAuditRow>(
  actor: Actor,
  patientId: string,
  scope: ClinicalScope,
  events: E[]
): Promise<E[]> {
  const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
  const payloadOf = (e: E): Record<string, unknown> =>
    e.payload && typeof e.payload === "object" && !Array.isArray(e.payload) ? (e.payload as Record<string, unknown>) : {};
  const noteIds = new Set<string>();
  const documentIds = new Set<string>();
  for (const e of events) {
    if (e.entity !== "Patient") continue;
    const pl = payloadOf(e);
    for (const k of ["noteId", "amendsNoteId"] as const) {
      const v = str(pl[k]);
      if (v) noteIds.add(v);
    }
    const d = str(pl.documentId);
    if (d) documentIds.add(d);
  }
  // Raíz (id + autor ACTUAL) de cada ficha o documento citado, en una sentencia y con `tenantId`/`patientId` a mano.
  const roots = new Map<string, { rootId: string; rootAuthor: string }>();
  if (noteIds.size > 0 || documentIds.size > 0) {
    const tenantId = actor.tenantId;
    const rows = await runWithRls(tenantId, (tx) => tx.$queryRaw<{ k: string; ref: string; rootId: string; rootAuthor: string }[]>`
      SELECT 'note' AS k, n.id AS ref, r.id AS "rootId", r."authorPractitionerId" AS "rootAuthor"
        FROM "ClinicalNote" n
        JOIN "ClinicalNote" r ON r.id = COALESCE(n."amendsNoteId", n.id) AND r."tenantId" = n."tenantId"
       WHERE n."tenantId" = ${tenantId} AND n."patientId" = ${patientId} AND n.id = ANY(${[...noteIds]}::text[])
      UNION ALL
      SELECT 'doc', d.id, r.id, r."authorPractitionerId"
        FROM "PatientDocument" d
        JOIN "ClinicalNote" n ON n.id = d."noteId" AND n."tenantId" = d."tenantId"
        JOIN "ClinicalNote" r ON r.id = COALESCE(n."amendsNoteId", n.id) AND r."tenantId" = n."tenantId"
       WHERE d."tenantId" = ${tenantId} AND d."patientId" = ${patientId} AND d.id = ANY(${[...documentIds]}::text[])`);
    for (const r of rows) roots.set(`${r.k}:${r.ref}`, { rootId: r.rootId, rootAuthor: r.rootAuthor });
  }
  const rootVisible = (key: string): boolean => {
    const r = roots.get(key);
    return !!r && clinicalVisible(scope, { kind: "note", patientId, rootId: r.rootId, rootAuthorPractitionerId: r.rootAuthor });
  };
  const vs = scope.patients.get(patientId);
  const me = scope.viewerPractitionerId;
  return events.filter((e) => {
    if (e.entity !== "Patient") return true;
    const pl = payloadOf(e);
    const refs = [
      ...(["noteId", "amendsNoteId"] as const).map((k) => str(pl[k])).filter((v): v is string => !!v).map((v) => `note:${v}`),
      ...(str(pl.documentId) ? [`doc:${str(pl.documentId)}`] : []),
    ];
    if (refs.length > 0 && !refs.every(rootVisible)) return false;
    if (e.action === "hc.grant" || e.action === "hc.revoke") {
      const author = str(pl.authorPractitionerId);
      const grantee = str(pl.granteePractitionerId);
      return scope.canRead && ((!!author && !!vs?.authors.has(author)) || (!!me && grantee === me));
    }
    if (e.action === "patient.diagnosis.update") {
      return scope.canRead && !!e.actorId && !!vs?.authorUserIds.has(e.actorId);
    }
    return true;
  });
}

// ══════════════════════════════════════════════════════════════════════
// Patient sharing — Sprint 16 → BC2 «Compartir mi HC con…» (grants AUTHOR)
// ══════════════════════════════════════════════════════════════════════

/** Topes del RPC (un `"use server"` recibe cualquier cosa): un consultorio no tiene 100 profesionales. */
const PatientSharesInput = z.object({
  patientId: z.string().min(1).max(64),
  practitionerIds: z.array(z.string().min(1).max(64)).max(100),
});

const SHARE_COPY = {
  invalid: "Datos inválidos.",
  notFound: "Paciente no encontrado.",
  notClinical: "Solo un profesional que atiende puede compartir su historia clínica.",
  generic: "No pudimos actualizar con quién compartís tu historia clínica. Probá de nuevo.",
} as const;

/**
 * «Compartir mi HC con…» (BC2, decisión 8, C-HCR5, PA-9). Recibe la lista COMPLETA de profesionales con los que quien
 * llama comparte SU historia clínica de este paciente (lo cargado y lo que venga): crea un grant AUTHOR vivo para cada
 * uno que no lo tenga y REVOCA (nunca borra) el de los que salieron de la lista. Idempotente.
 *
 * Antes (Sprint 16 → T3-Z M2) el profesional a cargo o un rol con `tenant.sensitive` escribía `PatientShare`, que abría
 * TODA la HC del paciente. Desde M32 `PatientShare` está congelada (el backfill la pasó a grants AUTHOR del a cargo) y
 * cada autor comparte LO SUYO:
 *  - el autor = el profesional de quien llama (nunca lo de otro autor, C-HCR5); un rol que no atiende (Administrador/a,
 *    Secretaria, Facturación, Titular sin agenda, soporte) no tiene HC propia y no comparte (C-HCR10);
 *  - quien llama necesita DATOS `full` del paciente (`clinicalWriteError`, como escribir HC propia): un grant vivo da
 *    `full` de datos al destinatario (C-HCR1), así que alguien sin acceso no puede abrirle la ficha a un colega;
 *  - destinatarios: profesionales clínicos ACTIVOS del consultorio (`activeCliniciansInTx`); el resto se descarta en
 *    silencio, como antes (un suspendido que estaba en la lista pierde el compartido al guardar). Uno mismo no cuenta.
 * Audit `hc.grant` / `hc.revoke` en la misma tx (solo ids, sin texto: lo escriben los internos de K-GRANT, el único
 * lugar que escribe `ClinicalAccessGrant`). Los compartidos POR REGISTRO («Compartida con…») no se tocan acá: se
 * revocan desde su registro o con «Revocar todo» (D-HCR-2).
 */
// BO3-F: el cuerpo va en `setPatientSharesImpl`; el wrapper convierte el ReadOnlyModeError (modo lectura / soporte)
// en `{ ok:false, error }` para que en prod Next no redacte el mensaje (lib/read-only-result.ts).
export async function setPatientShares(...args: Parameters<typeof setPatientSharesImpl>): Promise<ActionResult> {
  return withReadOnlyResult(() => setPatientSharesImpl(...args));
}

async function setPatientSharesImpl(input: {
  patientId: string;
  practitionerIds: string[];
}): Promise<ActionResult> {
  const actor = await getActor();
  const ro = writableError(actor);
  if (ro) return { ok: false, error: ro };
  const parsed = PatientSharesInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: SHARE_COPY.invalid };
  const { patientId } = parsed.data;
  // IAM-4a: el autor sale de una variable local, nunca `clave: actor.practitionerId` (null sería «sin autor»).
  const authorPid = actor.practitionerId;
  const memberCaps = await memberCapabilitiesForActor(actor);
  if (!authorPid || !memberCaps.has("clinical.read")) return { ok: false, error: SHARE_COPY.notClinical };
  const tenantId = actor.tenantId;

  type Out = { ok: true; added: string[] } | { ok: false; error: string };
  const run = () =>
    runWithRls(tenantId, async (tx): Promise<Out> => {
      const patient = await tx.patient.findFirst({ where: { id: patientId, tenantId }, select: { id: true } });
      if (!patient) return { ok: false, error: SHARE_COPY.notFound };
      const denied = await clinicalWriteError(actor, patientId, tx);
      if (denied) return { ok: false, error: denied };

      const requested = [...new Set(parsed.data.practitionerIds)].filter((id) => id !== authorPid);
      const valid = requested.length ? await activeCliniciansInTx(tx, tenantId, requested) : [];
      const wanted = new Set(valid.map((p) => p.practitionerId));
      const live = await tx.clinicalAccessGrant.findMany({
        where: { tenantId, patientId, scope: "AUTHOR", authorPractitionerId: authorPid, revokedAt: null },
        select: { id: true, granteePractitionerId: true },
      });
      const liveGrantees = new Set(live.map((g) => g.granteePractitionerId));
      const added = [...wanted].filter((id) => !liveGrantees.has(id));
      const toRevoke = live.filter((g) => !wanted.has(g.granteePractitionerId)).map((g) => g.id);
      for (const granteePractitionerId of added) {
        await createClinicalGrantInTx(tx, {
          tenantId,
          patientId,
          scope: "AUTHOR",
          authorPractitionerId: authorPid,
          granteePractitionerId,
          source: "MANUAL",
          actorUserId: actor.userId,
        });
      }
      await revokeClinicalGrantsInTx(tx, { tenantId, ids: toRevoke, actorUserId: actor.userId, reason: "MANUAL" });
      return { ok: true, added };
    });

  let out: Out;
  try {
    try {
      out = await run();
    } catch (e) {
      // Doble clic: el único parcial de vivos (23505) frena al segundo; repetido UNA vez ve al ganador y no duplica.
      if (!isLiveGrantCollision(e)) throw e;
      out = await run();
    }
  } catch (e) {
    const ro2 = readOnlyFailure(e);
    if (ro2) return ro2;
    const known = clinicalGrantFailure(e);
    if (known) return { ok: false, error: known };
    logger.error("patient.share.failed", { error: e instanceof Error ? e.name : "unknown" });
    return { ok: false, error: SHARE_COPY.generic };
  }
  if (!out.ok) return out;

  // Notify each NEWLY-added practitioner (not the ones already shared, and
  // never the actor doing the sharing) that a patient was shared with them.
  // Fire-and-forget — `notify` never throws and must not block the mutation.
  if (out.added.length > 0) {
    const [addedPractitioners, patientRow] = await Promise.all([
      runWithRls(tenantId, (tx) => tx.practitioner.findMany({
        where: { id: { in: out.added }, tenantId },
        select: { id: true, userId: true },
      })),
      runWithRls(tenantId, (tx) => tx.patient.findFirst({
        where: { id: patientId, tenantId },
        select: { firstName: true, lastName: true },
      })),
    ]);
    const patientName = patientRow
      ? `${patientRow.firstName} ${patientRow.lastName}`.trim()
      : undefined;
    for (const prac of addedPractitioners) {
      // Skip practitioners with no linked user account and never notify the
      // actor who performed the share.
      if (!prac.userId || prac.userId === actor.userId) continue;
      await notify({
        tenantId,
        userId: prac.userId,
        // String cast: the regenerated Prisma client isn't in place yet, so
        // NotificationKind.PATIENT_SHARED would be undefined at runtime.
        kind: "PATIENT_SHARED" as NotificationKind,
        title: "Te compartieron un paciente",
        body: patientName,
        link: `/pacientes/${patientId}`,
      });
    }
  }

  revalidatePath(`/pacientes/${patientId}`);
  revalidatePath(`/pacientes`);
  return { ok: true, data: undefined };
}

/**
 * Con quién comparte quien llama SU historia clínica de este paciente (grants AUTHOR vivos de su autoría, PA-9): lo
 * usa el popover «Compartir mi HC con…» para pre-marcar. Solo con DATOS `full` y un profesional propio; el resto, `[]`.
 * Los compartidos de OTROS autores no se listan acá (no son de quien mira: C-HCR5).
 */
export async function getPatientShareList(patientId: string): Promise<string[]> {
  if (typeof patientId !== "string" || !patientId || patientId.length > 64) return [];
  const actor = await getActor();
  // IAM-4a: variable local (nunca `clave: actor.practitionerId`).
  const pid = actor.practitionerId;
  if (!pid) return [];
  return runWithRls(actor.tenantId, async (tx) => {
    const access = await patientAccessFor(actor, patientId, tx);
    if (access !== "full") return [];
    return listPatientShares(patientId, actor.tenantId, tx, pid);
  });
}
