/**
 * BC4 W1 · ARC-K (`wip-20/bc-design-arc.md` C-ARC1/2/3/5) · lógica PURA de «Archivados»: quién ve y restaura cada tipo
 * (la matriz de C-ARC2 sobre las capacidades ya resueltas), el cursor de la lista, el copy de los choques al restaurar y
 * el rótulo «Archivado el 10/11 por Ana». Sin Prisma runtime, sin `server-only`, sin `next/*`: la usan el núcleo
 * (`lib/archive-internal.ts`), las áreas de W2 y la UI de W3 (la pestaña se muestra con `canSeeArchives`, 0 sentencias).
 *
 * Por qué la matriz vive acá y no en cada área: C-ARC2 dice «ver y restaurar = el mismo gate que archivar» y esos gates
 * están desparramados (servicios por `assertSelfOrCapability`, diagnósticos por `gateFor`, ejercicios por
 * `canEditOwnExercises`, equipo por `requireTeamManager`…). El resumen tiene que decidir los 11 tipos en UNA sentencia,
 * sin abrir 11 gates; esta función los replica sobre las capacidades del actor (`actor.membership`, 0 queries) y cada área
 * re-chequea su gate real DENTRO de la tx al restaurar. Si un gate de un módulo cambia, cambia acá también: lo fija
 * `[ARC-K1]` (la matriz por rol) y ZA lo cruza.
 */
import type { Capability } from "@/lib/capabilities";
import { canEditOwnExercises } from "@/lib/exercises-types";
import { exerciseManageVerdict, type ExerciseAuthorState, type ExerciseViewer } from "@/lib/exercise-audience";
import { toARDateKey } from "@/lib/datetime-ar";
import { isCoOwner, isPrincipalOwner } from "@/lib/roles-core";
import type { MemberAccess } from "@/lib/saas-plans-types";
import { modulesFor, type TenantEntitlements, type TenantModule } from "@/lib/tenant-modules";
import {
  ARCHIVE_AUDIT,
  ARCHIVE_COPY,
  ARCHIVE_KINDS,
  type ArchiveCursor,
  type ArchiveKind,
  type ArchiveScope,
  type ArchivedPage,
  type ArchivedRow,
  type RestoreConflictKind,
} from "@/lib/archive-types";

// ─── Acceso (C-ARC2) ────────────────────────────────────────────────────────────────────────────────────────────────

/** Lo que decide la matriz: capacidades resueltas, profesional del actor, soporte, módulos y la fila del miembro. */
export type ArchiveAccess = {
  caps: ReadonlySet<Capability>;
  /** IAM-4a: null para Secretaria, Facturación, soporte y el Titular sin agenda. */
  practitionerId: string | null;
  support: boolean;
  modules: ReadonlySet<TenantModule>;
  member: Pick<MemberAccess, "role" | "grantCoOwner"> | null;
};

/** Arma el acceso desde un Actor (o algo con su forma) y SUS capacidades (`capabilitiesForActor`, sin query). */
export function archiveAccessOf(
  actor: {
    practitionerId: string | null;
    support: unknown;
    entitlements: TenantEntitlements;
    membership: Pick<MemberAccess, "role" | "grantCoOwner"> | null;
  },
  caps: ReadonlySet<Capability>
): ArchiveAccess {
  return {
    caps,
    practitionerId: actor.practitionerId || null,
    support: Boolean(actor.support),
    modules: modulesFor(actor.entitlements),
    member: actor.support ? null : actor.membership,
  };
}

/** «Propio» exige un profesional del actor (nunca `null`: sería «lo de nadie», IAM-4a). */
const hasOwnAgenda = (a: ArchiveAccess) => a.practitionerId !== null && a.practitionerId !== "";

/**
 * ¿Qué alcance tiene el actor sobre los archivados de `kind`? `null` = no ve el tipo (ni el chip ni la lista; restaurar
 * → «No tenés permiso»). Cada rama dice de qué gate vigente sale (verificado el 14-nov en el archivo):
 */
export function archiveScopeFor(kind: ArchiveKind, a: ArchiveAccess): ArchiveScope | null {
  const c = a.caps;
  switch (kind) {
    // C-ARC2: `agenda.operateAll` todos; si no, los del profesional del actor (el `restore` re-chequea `hasFullAccess`
    // por fila, como `deleteBooking`). Facturación (sin operateAll ni agenda) no ve turnos archivados.
    case "booking":
      if (c.has("agenda.operateAll")) return "all";
      return hasOwnAgenda(a) && c.has("clinical.read") ? "own" : null;
    // `fileManageable` (lib/files.ts): autor o custodio vivo; nunca «todos», ni para el Titular (C-HCR2). Soporte nunca.
    case "patientFile":
      return !a.support && hasOwnAgenda(a) && c.has("clinical.read") ? "own" : null;
    // `serviceWriteScope` = `assertSelfOrCapability(actor, actor.practitionerId, "tenant.admin")`.
    case "service":
      if (c.has("tenant.admin")) return "all";
      return hasOwnAgenda(a) ? "own" : null;
    // `deleteInsurer`: `requireTenantAdmin`.
    case "insurer":
      return c.has("tenant.admin") ? "all" : null;
    // `requireConditionsWriter` (lib/conditions.ts): módulo `diagnostico` + `tenant.sensitive`.
    case "condition":
      return a.modules.has("diagnostico") && c.has("tenant.sensitive") ? "all" : null;
    // `gateFor` + `canManageRow` (lib/diagnoses.ts): soporte cerrado; `tenant.sensitive` todos; quien escribe HC
    // (`evoluciones` + `clinical.read` + profesional) los que creó él (`createdByUserId = userId`).
    case "tenantDiagnosis":
      if (a.support) return null;
      if (c.has("tenant.sensitive")) return "all";
      return a.modules.has("evoluciones") && c.has("clinical.read") && hasOwnAgenda(a) ? "own" : null;
    // `deletePlanTemplate`: módulo `plantillas` (`canBuildTemplates`); `tenant.admin` todas, si no las de su autoría
    // (`authorId = practitionerId`).
    case "planTemplate":
      if (!a.modules.has("plantillas")) return null;
      if (c.has("tenant.admin")) return "all";
      return hasOwnAgenda(a) ? "own" : null;
    // `ownExerciseGateError`: módulo `ejercicios` + `canEditOwnExercises(member)` (OWNER o PRACTITIONER). Soporte (sin
    // membresía) nunca. CF6a C-EJP9 (ADR-053, ejercicios por autor): Titular principal o Co-titular ven TODOS (`all`; el
    // área calcula `canRestore` por fila con `ownExerciseRestoreState`); un Profesional, solo los que creó (`own` =
    // `createdById = ctx.userId`, por usuario y no por profesional: no exige agenda). Hasta CF6 era `all` para los dos.
    case "ownExercise":
      if (!a.modules.has("ejercicios") || !a.member || !canEditOwnExercises(a.member)) return null;
      return isPrincipalOwner(a.member) || isCoOwner(a.member) ? "all" : "own";
    // `deleteException`: `schedule.configure` todas (C-ARC2 dice `tenant.admin`: vienen juntas en CONFIG_DELEGATED y
    // en SUPPORT_CAPS); si no, las propias (nunca la del consultorio, `practitionerId` NULL).
    case "scheduleException":
      if (c.has("schedule.configure")) return "all";
      return hasOwnAgenda(a) ? "own" : null;
    // `canManageBlocksFor`: `agenda.manageBlocks` todos (incluido el candado «todos»); `manageOwnBlocks` los propios.
    case "timeBlock":
      if (c.has("agenda.manageBlocks")) return "all";
      return c.has("agenda.manageOwnBlocks") && hasOwnAgenda(a) ? "own" : null;
    // `requireTeamManager` (lib/invitations.ts): soporte con los límites del ADMIN, o `tenant.sensitive`. «El OWNER solo
    // el principal» lo aplica el área con `ctx.principal` (como `removeMemberInTx`).
    case "membership":
      return a.support || c.has("tenant.sensitive") ? "all" : null;
  }
}

/** Los tipos que el actor ve, en el orden de `ARCHIVE_KINDS`. */
export function archiveVisibleKinds(a: ArchiveAccess): ArchiveKind[] {
  return ARCHIVE_KINDS.filter((k) => archiveScopeFor(k, a) !== null);
}

/**
 * C-ARC3: la pestaña se muestra si ve al menos uno de los 11 tipos. 0 sentencias. El link de pacientes solo NO la abre
 * (Facturación no ve ningún tipo: tiene su `/pacientes?filter=archived` de siempre, ARC-K-H4).
 */
export function canSeeArchives(a: ArchiveAccess): boolean {
  return archiveVisibleKinds(a).length > 0;
}

/** «Pacientes» de Archivados es un link (D-ARC-18) a la lista de siempre, que aplica su propio gate. */
export function archivedPatientsVisible(a: ArchiveAccess): boolean {
  return a.modules.has("pacientes");
}

// ─── Ejercicios propios con autor (CF6a C-EJP9) ─────────────────────────────────────────────────────────────────────

/** C-EJP9, literal: por qué el Titular o el Co-titular no restaura un ejercicio cuyo autor sigue administrándolo. */
export function ownExerciseBlockedReason(authorName: string): string {
  return `Lo restaura quien lo creó (${authorName}).`;
}

/**
 * C-EJP9: `canRestore` / `blockedReason` de una fila de «Ejercicios y maniobras» en Archivados, con la MISMA regla que
 * edita y archiva (`exerciseManageVerdict`, C-EJP3): el autor siempre; Titular o Co-titular solo si el autor ya no lo
 * administra (sin autor, sin membresía, quitado del equipo o con un rol que no crea). `author` = el estado de
 * `createdById` en el mapa de `exerciseAuthorStatesInTx` (`undefined` si no está). El restore lo re-chequea en su tx.
 */
export function ownExerciseRestoreState(
  viewer: ExerciseViewer,
  createdById: string | null,
  author: ExerciseAuthorState | null | undefined
): { canRestore: boolean; blockedReason: string | null } {
  if (exerciseManageVerdict(viewer, { createdById }, author).ok) return { canRestore: true, blockedReason: null };
  // Para Titular/Co-titular, bloqueado ⇒ el autor administra (está en el mapa con nombre). Si no administra (solo un
  // viewer sin `seesAll` llega acá así), «Lo restaura quien lo creó» sería falso: el copy genérico.
  return {
    canRestore: false,
    blockedReason: author?.manages && author.name ? ownExerciseBlockedReason(author.name) : ARCHIVE_COPY.forbidden,
  };
}

// ─── Cursor (keyset `archivedAt DESC, id DESC`) ─────────────────────────────────────────────────────────────────────

const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function b64urlEncode(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(s: string): string | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** Opaco para la red: base64url de `<ISO>|<id>`. */
export function encodeArchiveCursor(c: ArchiveCursor): string {
  return b64urlEncode(`${c.at}|${c.id}`);
}

/**
 * `null` si no es un cursor nuestro (manipulado o viejo): la action responde «Datos inválidos», nunca arma un keyset con
 * basura. El ISO tiene que ser el de `toISOString()` (ms y Z): es lo que la base guarda (TIMESTAMP(3)) y lo que mandó.
 */
export function decodeArchiveCursor(s: string): ArchiveCursor | null {
  const raw = b64urlDecode(s);
  if (!raw) return null;
  const sep = raw.indexOf("|");
  if (sep < 0) return null;
  const at = raw.slice(0, sep);
  const id = raw.slice(sep + 1);
  if (!ISO_MS.test(at) || Number.isNaN(Date.parse(at)) || !ID_RE.test(id)) return null;
  return { at, id };
}

/**
 * Recorta la página: el área devuelve hasta `limit + 1` filas (`archivePageSql`); si vino la de más, hay otra página y el
 * cursor es la ÚLTIMA fila mostrada. Un área que devuelva solo `limit` nunca ofrece «Cargar más» (lo fija `[ARC-K6]`).
 */
export function archivePageOf(rows: readonly ArchivedRow[], limit: number): ArchivedPage {
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    rows: page,
    nextCursor: rows.length > limit && last ? encodeArchiveCursor({ at: last.archivedAt, id: last.id }) : null,
  };
}

// ─── Choques al restaurar (C-ARC5) y CHECK de M34 (23514) ───────────────────────────────────────────────────────────

/** Error de la base reducido a lo que importa: SQLSTATE o código de Prisma, mensaje y `meta.target` (campos o índice). */
export type ArchiveDbError = {
  code?: string | null;
  message?: string | null;
  target?: string | readonly string[] | null;
};

const CONFLICT_BY_KIND: Partial<Record<RestoreConflictKind, string>> = {
  patient: ARCHIVE_COPY.conflictPatientDni,
  insurer: ARCHIVE_COPY.conflictInsurerName,
  tenantDiagnosis: ARCHIVE_COPY.conflictTenantDiagnosis,
  scheduleException: ARCHIVE_COPY.conflictScheduleException,
};

/**
 * 23505 / P2002 al restaurar → copy de C-ARC5; `null` = no es un choque de único (el caller re-tira).
 * Orden: el NOMBRE del índice (en el mensaje del 23505 crudo o en `meta.target` del P2002 del owner, que en los parciales
 * trae el nombre), después los CAMPOS de `meta.target`, y si no llega nada (P2002 bajo `kinesoft_app`, §G-3) decide el
 * tipo que se restaura. En Patient casi siempre salta el NORMALIZADO de M30 (ARC-MIG-H3): los dos dan el mismo copy.
 * Un único con target que no es de C-ARC5 (p. ej. una clave de idempotencia) → `null`: no se disfraza de choque.
 */
export function restoreConflictCopy(e: ArchiveDbError, kind: RestoreConflictKind): string | null {
  const code = e.code ?? "";
  if (code !== "23505" && code !== "P2002") return null;
  const msg = e.message ?? "";
  const target = Array.isArray(e.target) ? e.target.join(",") : ((e.target as string | null | undefined) ?? "");
  const named = `${msg} ${target}`;
  if (/Patient_tenantId_documentId(Norm)?(_live)?_key/.test(named)) return ARCHIVE_COPY.conflictPatientDni;
  if (/Insurer_tenantId_name(_live)?_key/.test(named)) return ARCHIVE_COPY.conflictInsurerName;
  if (/TenantDiagnosis_tenantId_title_active_key/.test(named)) return ARCHIVE_COPY.conflictTenantDiagnosis;
  if (/ScheduleException_(practitionerId_date|tenantId_date_tenantwide)(_live)?_key/.test(named)) {
    return ARCHIVE_COPY.conflictScheduleException;
  }
  if (target) {
    const fields = target.split(",").map((f) => f.trim());
    // El normalizado de M30 es un índice de EXPRESIÓN: el owner lo informa como `["tenantId",
    // "patient_dni_norm(documentId)"]` (medido el 14-nov), no como `documentId` (molde `patientUniqueError`).
    if (fields.some((f) => f.includes("documentId"))) return ARCHIVE_COPY.conflictPatientDni;
    if (kind === "insurer" && fields.includes("name")) return ARCHIVE_COPY.conflictInsurerName;
    // ARC-CAT-H1: el parcial de vivos de M35 es de EXPRESIÓN; con el owner llega `["tenantId","lower(btrim(title))"]`.
    if (kind === "tenantDiagnosis" && fields.some((f) => f === "title" || f.includes("btrim(title)"))) {
      return ARCHIVE_COPY.conflictTenantDiagnosis;
    }
    if (kind === "scheduleException" && fields.includes("date")) return ARCHIVE_COPY.conflictScheduleException;
    return null;
  }
  // Un 23505 crudo siempre nombra su índice; si nombra uno ajeno a C-ARC5, no es un choque de restaurar.
  if (/"[A-Za-z]+_[A-Za-z_]+_key"/.test(msg)) return null;
  return CONFLICT_BY_KIND[kind] ?? ARCHIVE_COPY.conflictGeneric;
}

/**
 * 23514 de las CHECK de M34 → copy (brief: «los 23514 de las CHECK nuevas se mapean a copy»). `null` = otra CHECK. Las
 * CHECK sí llegan con su nombre en el mensaje en los tres roles (`[ARC-MIG*]`).
 */
export function archiveCheckCopy(e: ArchiveDbError): string | null {
  const code = e.code ?? "";
  const msg = e.message ?? "";
  if (code !== "23514" && !/violates check constraint/i.test(msg)) return null;
  if (/Booking_archived_check/.test(msg)) return ARCHIVE_COPY.bookingRestoreFirst;
  if (/Insurer_archived_check/.test(msg)) return ARCHIVE_COPY.insurerRestoreFirst;
  if (/Membership_archived_check/.test(msg)) return ARCHIVE_COPY.membershipRestoreFirst;
  if (/UserProfile_archived_check/.test(msg)) return ARCHIVE_COPY.accountRestoreFirst;
  if (/Condition_archived_check|PatientUserAddress_archivedReason_check|Patient_portal_unlinked_check/.test(msg)) {
    return ARCHIVE_COPY.generic;
  }
  return null;
}

// ─── Rótulos ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `booking.archive`, `exercise.restore`… (C-ARC7). */
export function archiveAuditAction(kind: ArchiveKind, action: "archive" | "restore"): string {
  return `${ARCHIVE_AUDIT[kind].prefix}.${action}`;
}

/**
 * «Archivado el 10/11 por Ana» (C-ARC3). Día en hora argentina (`toARDateKey`); el año solo si no es el de `now`. Sin
 * nombre (usuario borrado de Auth, archivado por el sistema) → «Archivado el 10/11».
 */
export function archivedByLine(archivedAtIso: string, byName: string | null, now: Date = new Date()): string {
  const key = toARDateKey(archivedAtIso);
  const [y, m, d] = key.split("-");
  const sameYear = y === toARDateKey(now).slice(0, 4);
  const date = sameYear ? `${d}/${m}` : `${d}/${m}/${y}`;
  const name = byName?.trim();
  return name ? `Archivado el ${date} por ${name}` : `Archivado el ${date}`;
}
