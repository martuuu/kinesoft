/**
 * [ARC-K1..10] · BC4 W1 (ARC-K) · lógica pura de «Archivados» (`lib/archive-logic.ts`, `lib/archive-types.ts`).
 * Diseño: `wip-20/bc-design-arc.md` C-ARC1 (helper, DTO, ref), C-ARC2 (matriz por rol), C-ARC3 (rótulos), C-ARC5 (copy de
 * los choques), C-ARC7 (payload del audit) y §G-3 (P2002 sin target bajo `kinesoft_app`).
 *
 * Anti-false-green: las capacidades salen de la matriz REAL (`capabilitiesForMember`, `SUPPORT_CAPS`) y los módulos de
 * `modulesFor`, no de sets armados a mano: si cambia un rol, la matriz de Archivados lo acompaña o este test lo dice.
 */
import { describe, it, expect, expectTypeOf } from "vitest";
import type { Role, SaasPlan, TenantVertical } from "@prisma/client";
import { SUPPORT_CAPS, capabilitiesForMember } from "@/lib/capabilities";
import type { MemberAccess } from "@/lib/saas-plans-types";
import {
  archiveAccessOf,
  archiveAuditAction,
  archiveCheckCopy,
  archivedByLine,
  archivePageOf,
  archivedPatientsVisible,
  archiveScopeFor,
  archiveVisibleKinds,
  canSeeArchives,
  decodeArchiveCursor,
  encodeArchiveCursor,
  ownExerciseBlockedReason,
  ownExerciseRestoreState,
  restoreConflictCopy,
} from "@/lib/archive-logic";
import { NO_VIEWER } from "@/lib/exercise-audience";
import {
  ARCHIVE_AUDIT,
  ARCHIVE_COPY,
  ARCHIVE_KINDS,
  ArchiveAuditPayload,
  ArchiveRef,
  ListArchivedInput,
  type ArchiveKind,
  type ArchivedRow,
} from "@/lib/archive-types";

// ─── fixtures ─────────────────────────────────────────────────────────────────────────────────────────────────────

const ent = (vertical: TenantVertical = "KINESIOLOGY", plan: SaasPlan = "CLINICA") => ({
  vertical,
  plan,
  publicBookingEnabled: false,
  moduleGrants: [],
  moduleRevokes: [],
});
const member = (role: Role, o: Partial<MemberAccess> = {}): MemberAccess => ({
  role,
  clinical: role === "OWNER" || role === "PRACTITIONER",
  grantSettings: false,
  grantBilling: false,
  grantCoOwner: false,
  ...o,
});
/** Actor «de verdad»: capacidades de la matriz real, profesional solo si el rol atiende (IAM-4a). */
function accessFor(m: MemberAccess | null, o: { practitionerId?: string | null; support?: boolean; vertical?: TenantVertical; plan?: SaasPlan } = {}) {
  const support = o.support ?? false;
  const caps = support ? SUPPORT_CAPS : capabilitiesForMember(m!);
  return archiveAccessOf(
    {
      practitionerId: o.practitionerId === undefined ? "pr-1" : o.practitionerId,
      support: support ? { sessionId: "s", superadminEmail: "x@y" } : null,
      entitlements: ent(o.vertical, o.plan),
      membership: m,
    },
    caps
  );
}
const scopes = (a: ReturnType<typeof accessFor>) =>
  Object.fromEntries(ARCHIVE_KINDS.map((k) => [k, archiveScopeFor(k, a)])) as Record<ArchiveKind, "all" | "own" | null>;

const ROLES = {
  titular: accessFor(member("OWNER")),
  titularSinAgenda: accessFor(member("OWNER", { clinical: false }), { practitionerId: null }),
  coTitular: accessFor(member("PRACTITIONER", { grantCoOwner: true })),
  profesional: accessFor(member("PRACTITIONER")),
  profesionalConConfig: accessFor(member("PRACTITIONER", { grantSettings: true })),
  secretaria: accessFor(member("ASSISTANT"), { practitionerId: null }),
  secretariaConConfig: accessFor(member("ASSISTANT", { grantSettings: true }), { practitionerId: null }),
  facturacion: accessFor(member("BILLING"), { practitionerId: null }),
  admin: accessFor(member("ADMIN", { clinical: false, grantSettings: true }), { practitionerId: null }),
  soporte: accessFor(null, { practitionerId: null, support: true }),
};

// ─── [ARC-K1] matriz de C-ARC2 por rol ─────────────────────────────────────────────────────────────────────────────

describe("[ARC-K1] matriz de C-ARC2 por rol (ver y restaurar = el gate de archivar)", () => {
  it("Titular que atiende: todo «all» salvo archivos (autor/custodio) y nada se le niega", () => {
    expect(scopes(ROLES.titular)).toEqual({
      booking: "all",
      patientFile: "own",
      service: "all",
      insurer: "all",
      condition: "all",
      tenantDiagnosis: "all",
      planTemplate: "all",
      ownExercise: "all",
      scheduleException: "all",
      timeBlock: "all",
      membership: "all",
    });
  });

  it("co-titular: como el Titular (parte de ALL + account.manage)", () => {
    expect(scopes(ROLES.coTitular)).toEqual(scopes(ROLES.titular));
  });

  it("Profesional: lo propio; nunca obras sociales, condiciones del consultorio ni equipo", () => {
    expect(scopes(ROLES.profesional)).toEqual({
      booking: "own",
      patientFile: "own",
      service: "own",
      insurer: null,
      condition: null,
      tenantDiagnosis: "own",
      planTemplate: "own",
      ownExercise: "own", // CF6a C-EJP9: solo los que creó (hasta CF6 era "all")
      scheduleException: "own",
      timeBlock: "own",
      membership: null,
    });
  });

  it("Profesional con «Configuración»: suma lo de Configuración y lo delicado", () => {
    const s = scopes(ROLES.profesionalConConfig);
    expect(s.insurer).toBe("all");
    expect(s.service).toBe("all");
    expect(s.condition).toBe("all");
    expect(s.membership).toBe("all");
    expect(s.patientFile).toBe("own");
  });

  it("Secretaria: todos los turnos y bloqueos; sin HC, sin catálogo, sin equipo", () => {
    expect(scopes(ROLES.secretaria)).toEqual({
      booking: "all",
      patientFile: null,
      service: null,
      insurer: null,
      condition: null,
      tenantDiagnosis: null,
      planTemplate: null,
      ownExercise: null,
      scheduleException: null,
      timeBlock: "all",
      membership: null,
    });
  });

  it("Secretaria con «Configuración»: servicios, OS, excepciones y plantillas; nunca lo delicado (corte de staff)", () => {
    const s = scopes(ROLES.secretariaConConfig);
    expect(s.service).toBe("all");
    expect(s.insurer).toBe("all");
    expect(s.scheduleException).toBe("all");
    expect(s.planTemplate).toBe("all");
    expect(s.condition).toBeNull();
    expect(s.membership).toBeNull();
    expect(s.tenantDiagnosis).toBeNull();
    expect(s.patientFile).toBeNull();
  });

  it("Facturación: no ve ningún tipo (y la pestaña no aparece)", () => {
    expect(archiveVisibleKinds(ROLES.facturacion)).toEqual([]);
    expect(canSeeArchives(ROLES.facturacion)).toBe(false);
  });

  it("soporte: solo lectura de lo administrativo; nunca archivos, diagnósticos propios ni ejercicios", () => {
    expect(scopes(ROLES.soporte)).toEqual({
      booking: "all",
      patientFile: null,
      service: "all",
      insurer: "all",
      condition: "all",
      tenantDiagnosis: null,
      planTemplate: "all",
      ownExercise: null,
      scheduleException: "all",
      timeBlock: "all",
      membership: "all",
    });
  });
});

// ─── [ARC-K2] bordes: sin agenda, Administrador/a, módulos ─────────────────────────────────────────────────────────

describe("[ARC-K2] bordes de la matriz", () => {
  it("Titular sin agenda: todos los turnos (operateAll) pero ningún archivo ni diagnóstico «propio»", () => {
    const s = scopes(ROLES.titularSinAgenda);
    expect(s.booking).toBe("all");
    expect(s.patientFile).toBeNull();
    expect(s.tenantDiagnosis).toBe("all"); // tenant.sensitive
    expect(s.ownExercise).toBe("all"); // canEditOwnExercises mira el rol
  });

  it("Administrador/a (no atiende, con «Configuración»): lo de Configuración, sin HC ni ejercicios propios", () => {
    const s = scopes(ROLES.admin);
    expect(s.insurer).toBe("all");
    expect(s.membership).toBe("all");
    expect(s.patientFile).toBeNull();
    expect(s.ownExercise).toBeNull();
  });

  it("«propio» nunca con practitionerId null o vacío (IAM-4a: sería «lo de nadie»)", () => {
    const sinAgenda = accessFor(member("PRACTITIONER"), { practitionerId: null });
    const vacio = accessFor(member("PRACTITIONER"), { practitionerId: "" });
    for (const a of [sinAgenda, vacio]) {
      for (const k of ["booking", "patientFile", "service", "tenantDiagnosis", "planTemplate", "scheduleException", "timeBlock"] as const) {
        expect(archiveScopeFor(k, a), k).toBeNull();
      }
    }
  });

  it("los módulos mandan: General sin diagnóstico/plantillas/ejercicios; Individual sin plantillas", () => {
    const general = scopes(accessFor(member("OWNER"), { vertical: "GENERAL" }));
    expect(general.condition).toBeNull();
    expect(general.planTemplate).toBeNull();
    expect(general.ownExercise).toBeNull();
    expect(general.booking).toBe("all");
    const individual = scopes(accessFor(member("OWNER"), { plan: "INDIVIDUAL" }));
    expect(individual.planTemplate).toBeNull();
    expect(individual.condition).toBe("all");
    expect(individual.ownExercise).toBe("all");
  });

  it("el link de pacientes sale con el módulo `pacientes` (núcleo: todos los consultorios)", () => {
    expect(archivedPatientsVisible(ROLES.facturacion)).toBe(true);
    expect(archivedPatientsVisible(accessFor(member("OWNER"), { vertical: "GENERAL", plan: "INDIVIDUAL" }))).toBe(true);
  });
});

// ─── [CF6-EJP-ARC-L] ejercicios propios con autor (CF6a C-EJP9, ADR-053) ─────────────────────────────────────────────

describe("[CF6-EJP-ARC-L] Archivados › ejercicios con autor: alcance y bloqueo por fila (C-EJP9)", () => {
  it("[CF6-EJP-ARC-L1] alcance: Titular y Co-titular `all`; Profesional `own` (con o sin agenda o «Configuración»); el resto null", () => {
    expect(archiveScopeFor("ownExercise", ROLES.titular)).toBe("all");
    expect(archiveScopeFor("ownExercise", ROLES.titularSinAgenda)).toBe("all");
    expect(archiveScopeFor("ownExercise", ROLES.coTitular)).toBe("all");
    expect(archiveScopeFor("ownExercise", ROLES.profesional)).toBe("own");
    expect(archiveScopeFor("ownExercise", ROLES.profesionalConConfig)).toBe("own");
    // `own` es por usuario (`createdById`), no por profesional: no exige agenda.
    expect(archiveScopeFor("ownExercise", accessFor(member("PRACTITIONER"), { practitionerId: null }))).toBe("own");
    for (const k of ["secretaria", "secretariaConConfig", "facturacion", "admin", "soporte"] as const) {
      expect(archiveScopeFor("ownExercise", ROLES[k]), k).toBeNull();
    }
    // `grantCoOwner` sobre un rol que no es PRACTITIONER no abre nada (isCoOwner falla cerrado; el rol no crea).
    expect(archiveScopeFor("ownExercise", accessFor(member("ASSISTANT", { grantCoOwner: true }), { practitionerId: null }))).toBeNull();
    // Sin el módulo, nadie.
    expect(archiveScopeFor("ownExercise", accessFor(member("PRACTITIONER", { grantCoOwner: true }), { vertical: "GENERAL" }))).toBeNull();
  });

  it("[CF6-EJP-ARC-L2] copy literal de C-EJP9", () => {
    expect(ownExerciseBlockedReason("Ana Pérez")).toBe("Lo restaura quien lo creó (Ana Pérez).");
  });

  it("[CF6-EJP-ARC-L3] canRestore/blockedReason = exerciseManageVerdict (autor; Titular solo si el autor no administra)", () => {
    const titular = { userId: "u-tit", seesAll: true } as const;
    const ana = { name: "Ana", manages: true };
    // El autor siempre.
    expect(ownExerciseRestoreState(titular, "u-tit", null)).toEqual({ canRestore: true, blockedReason: null });
    expect(ownExerciseRestoreState({ userId: "u-ana", seesAll: false }, "u-ana", ana)).toEqual({ canRestore: true, blockedReason: null });
    // Autor vigente: bloqueado con su nombre.
    expect(ownExerciseRestoreState(titular, "u-ana", ana)).toEqual({ canRestore: false, blockedReason: "Lo restaura quien lo creó (Ana)." });
    // Autor que se fue, sin membresía o sin autor: «del consultorio», lo restaura el Titular.
    expect(ownExerciseRestoreState(titular, "u-ana", { name: "Ana", manages: false })).toEqual({ canRestore: true, blockedReason: null });
    expect(ownExerciseRestoreState(titular, "u-x", undefined)).toEqual({ canRestore: true, blockedReason: null });
    expect(ownExerciseRestoreState(titular, null, null)).toEqual({ canRestore: true, blockedReason: null });
    // Un Profesional nunca administra lo ajeno, aunque el autor se haya ido; sin nombre no se inventa uno.
    expect(ownExerciseRestoreState({ userId: "u-b", seesAll: false }, "u-ana", { name: "Ana", manages: false })).toEqual({
      canRestore: false,
      blockedReason: ARCHIVE_COPY.forbidden,
    });
    // Sin viewer (default cerrado): `null === null` no es «es mío».
    expect(ownExerciseRestoreState(NO_VIEWER, null, null).canRestore).toBe(false);
  });
});

// ─── [ARC-K3] mapRestoreConflict por nombre de índice ──────────────────────────────────────────────────────────────

describe("[ARC-K3] choque al restaurar por NOMBRE de índice (23505 crudo / target del owner)", () => {
  const raw = (idx: string) => ({ code: "23505", message: `duplicate key value violates unique constraint "${idx}"` });
  it.each([
    ["Patient_tenantId_documentId_live_key", ARCHIVE_COPY.conflictPatientDni],
    ["Patient_tenantId_documentIdNorm_key", ARCHIVE_COPY.conflictPatientDni],
    ["Insurer_tenantId_name_live_key", ARCHIVE_COPY.conflictInsurerName],
    ["TenantDiagnosis_tenantId_title_active_key", ARCHIVE_COPY.conflictTenantDiagnosis],
    ["ScheduleException_practitionerId_date_live_key", ARCHIVE_COPY.conflictScheduleException],
    ["ScheduleException_tenantId_date_tenantwide_live_key", ARCHIVE_COPY.conflictScheduleException],
  ])("%s → copy de C-ARC5 (sin importar el tipo que se restaura)", (idx, copy) => {
    expect(restoreConflictCopy(raw(idx), "booking")).toBe(copy);
    expect(restoreConflictCopy({ code: "P2002", message: "Unique constraint failed", target: idx }, "service")).toBe(copy);
  });

  it("el normalizado de M30 (el que casi siempre salta, ARC-MIG-H3) da el mismo copy que el crudo", () => {
    expect(restoreConflictCopy(raw("Patient_tenantId_documentIdNorm_key"), "patient")).toBe(
      restoreConflictCopy(raw("Patient_tenantId_documentId_live_key"), "patient")
    );
  });

  it("un único ajeno a C-ARC5 NO se disfraza de choque (el caller re-tira)", () => {
    expect(restoreConflictCopy(raw("Booking_tenantId_idempotencyKey_key"), "booking")).toBeNull();
    expect(restoreConflictCopy({ code: "P2002", target: ["tenantId", "idempotencyKey"] }, "booking")).toBeNull();
  });

  it("otro SQLSTATE → null", () => {
    expect(restoreConflictCopy({ code: "23503", message: "fk" }, "insurer")).toBeNull();
    expect(restoreConflictCopy({ code: "P2025" }, "insurer")).toBeNull();
  });
});

// ─── [ARC-K4] por meta.target (campos) y sin target (kinesoft_app) ─────────────────────────────────────────────────

describe("[ARC-K4] choque por `meta.target` y sin target (§G-3)", () => {
  it("campos del target (P2002 del ORM bajo el owner)", () => {
    expect(restoreConflictCopy({ code: "P2002", target: ["tenantId", "documentId"] }, "patient")).toBe(ARCHIVE_COPY.conflictPatientDni);
    // El normalizado de M30 (índice de expresión) bajo el owner: target medido el 14-nov.
    expect(restoreConflictCopy({ code: "P2002", target: ["tenantId", "patient_dni_norm(documentId)"] }, "patient")).toBe(
      ARCHIVE_COPY.conflictPatientDni
    );
    expect(restoreConflictCopy({ code: "P2002", target: ["tenantId", "name"] }, "insurer")).toBe(ARCHIVE_COPY.conflictInsurerName);
    expect(restoreConflictCopy({ code: "P2002", target: ["tenantId", "title"] }, "tenantDiagnosis")).toBe(ARCHIVE_COPY.conflictTenantDiagnosis);
    // ARC-CAT-H1 / W2-REV-5: con el owner (prod) el parcial de vivos de TenantDiagnosis llega como expresión (medido 14-nov).
    expect(
      restoreConflictCopy({ code: "P2002", target: ["tenantId", "lower(btrim(title))"] }, "tenantDiagnosis"),
    ).toBe(ARCHIVE_COPY.conflictTenantDiagnosis);
    expect(restoreConflictCopy({ code: "P2002", target: ["practitionerId", "date"] }, "scheduleException")).toBe(
      ARCHIVE_COPY.conflictScheduleException
    );
    // `name` en otro tipo no es la OS.
    expect(restoreConflictCopy({ code: "P2002", target: ["tenantId", "name"] }, "service")).toBeNull();
  });

  it("target null (P2002 bajo kinesoft_app) o 23505 con `Message: N/A`: decide el tipo que se restaura", () => {
    for (const e of [{ code: "P2002", target: null }, { code: "23505", message: "Message: `N/A`" }]) {
      expect(restoreConflictCopy(e, "patient")).toBe(ARCHIVE_COPY.conflictPatientDni);
      expect(restoreConflictCopy(e, "insurer")).toBe(ARCHIVE_COPY.conflictInsurerName);
      expect(restoreConflictCopy(e, "tenantDiagnosis")).toBe(ARCHIVE_COPY.conflictTenantDiagnosis);
      expect(restoreConflictCopy(e, "scheduleException")).toBe(ARCHIVE_COPY.conflictScheduleException);
      expect(restoreConflictCopy(e, "service")).toBe(ARCHIVE_COPY.conflictGeneric);
    }
  });
});

// ─── [ARC-K5] 23514 de las CHECK de M34 ───────────────────────────────────────────────────────────────────────────

describe("[ARC-K5] 23514 de las CHECK de M34 → copy", () => {
  const chk = (name: string) => ({ code: "23514", message: `new row for relation "X" violates check constraint "${name}"` });
  it.each([
    ["Booking_archived_check", ARCHIVE_COPY.bookingRestoreFirst],
    ["Insurer_archived_check", ARCHIVE_COPY.insurerRestoreFirst],
    ["Membership_archived_check", ARCHIVE_COPY.membershipRestoreFirst],
    ["UserProfile_archived_check", ARCHIVE_COPY.accountRestoreFirst],
    ["Condition_archived_check", ARCHIVE_COPY.generic],
    ["PatientUserAddress_archivedReason_check", ARCHIVE_COPY.generic],
    ["Patient_portal_unlinked_check", ARCHIVE_COPY.generic],
  ])("%s", (name, copy) => {
    expect(archiveCheckCopy(chk(name))).toBe(copy);
  });
  it("otra CHECK u otro código → null", () => {
    expect(archiveCheckCopy(chk("Booking_close_trail_check"))).toBeNull();
    expect(archiveCheckCopy({ code: "23505", message: "dup" })).toBeNull();
  });
  it("el booking literal de C-ARC4 (d)", () => {
    expect(ARCHIVE_COPY.bookingRestoreFirst).toBe("Restaurá el turno desde Archivados antes de reactivarlo.");
  });
});

// ─── [ARC-K6] cursor y página ─────────────────────────────────────────────────────────────────────────────────────

describe("[ARC-K6] cursor keyset y recorte de página", () => {
  const row = (i: number, at = new Date(Date.UTC(2026, 10, 14, 12, 0, 0) - i * 1000)): ArchivedRow => ({
    kind: "booking",
    id: `b-${String(i).padStart(3, "0")}`,
    title: "t",
    subtitle: null,
    archivedAt: at.toISOString(),
    archivedByName: null,
    canRestore: true,
    blockedReason: null,
  });

  it("ida y vuelta exacta; opaco (no deja ver el id a simple vista)", () => {
    const c = { at: "2026-11-14T12:00:00.123Z", id: "clx123abc" };
    const s = encodeArchiveCursor(c);
    expect(s).not.toContain("clx123abc");
    expect(s).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeArchiveCursor(s)).toEqual(c);
  });

  it("manipulado o ajeno → null (la action responde «Datos inválidos»)", () => {
    expect(decodeArchiveCursor("no es base64!")).toBeNull();
    expect(decodeArchiveCursor(Buffer.from("2026-11-14|x").toString("base64url"))).toBeNull();
    expect(decodeArchiveCursor(Buffer.from("2026-11-14T12:00:00.000Z|a b").toString("base64url"))).toBeNull();
    expect(decodeArchiveCursor(Buffer.from("2026-11-14T12:00:00.000Z|x' OR 1=1").toString("base64url"))).toBeNull();
    expect(decodeArchiveCursor("")).toBeNull();
  });

  it("51 filas → 50 + cursor de la ÚLTIMA mostrada; 50 o menos → sin «Cargar más»", () => {
    const rows = Array.from({ length: 51 }, (_, i) => row(i));
    const p = archivePageOf(rows, 50);
    expect(p.rows).toHaveLength(50);
    expect(decodeArchiveCursor(p.nextCursor!)).toEqual({ at: rows[49].archivedAt, id: rows[49].id });
    expect(archivePageOf(rows.slice(0, 50), 50).nextCursor).toBeNull();
    expect(archivePageOf([], 50)).toEqual({ rows: [], nextCursor: null });
  });

  it("ListArchivedInput: kind del enum, cursor opcional; nada más", () => {
    expect(ListArchivedInput.safeParse({ kind: "booking" }).success).toBe(true);
    expect(ListArchivedInput.safeParse({ kind: "booking", cursor: null }).success).toBe(true);
    expect(ListArchivedInput.safeParse({ kind: "patient" }).success).toBe(false);
    expect(ListArchivedInput.safeParse({ kind: "booking", tenantId: "t" }).success).toBe(false);
  });
});

// ─── [ARC-K7] ArchiveRef ──────────────────────────────────────────────────────────────────────────────────────────

describe("[ARC-K7] ArchiveRef (C-ARC1 literal)", () => {
  it("kind + id + expectedArchivedAt ISO opcional; estricto", () => {
    expect(ArchiveRef.safeParse({ kind: "insurer", id: "clx1" }).success).toBe(true);
    expect(ArchiveRef.safeParse({ kind: "insurer", id: "clx1", expectedArchivedAt: "2026-11-14T12:00:00.123Z" }).success).toBe(true);
    expect(ArchiveRef.safeParse({ kind: "insurer", id: "clx1", expectedArchivedAt: "ayer" }).success).toBe(false);
    expect(ArchiveRef.safeParse({ kind: "insurer", id: "" }).success).toBe(false);
    expect(ArchiveRef.safeParse({ kind: "insurer", id: "a b" }).success).toBe(false);
    expect(ArchiveRef.safeParse({ kind: "patient", id: "clx1" }).success).toBe(false);
    expect(ArchiveRef.safeParse({ kind: "insurer", id: "clx1", tenantId: "otro" }).success).toBe(false);
  });

  it("ARCHIVE_KINDS es el literal de C-ARC1 (orden incluido)", () => {
    expect(ARCHIVE_KINDS).toEqual([
      "booking", "patientFile", "service", "insurer", "condition", "tenantDiagnosis", "planTemplate", "ownExercise",
      "scheduleException", "timeBlock", "membership",
    ]);
  });
});

// ─── [ARC-K8] copy de C-ARC5 literal, voseo y sin separadores ────────────────────────────────────────────────────

describe("[ARC-K8] copy (C-ARC5 literal; sin «→»; sin PHI)", () => {
  it("los literales de C-ARC5", () => {
    expect(ARCHIVE_COPY.conflictPatientDni).toBe("Hay otro paciente activo con ese DNI. Unificalos o cambiá el DNI antes de restaurar.");
    expect(ARCHIVE_COPY.conflictInsurerName).toBe("Ya hay una obra social activa con ese nombre. Renombrá una de las dos antes de restaurar.");
    expect(ARCHIVE_COPY.conflictTenantDiagnosis).toBe("Ya hay un diagnóstico propio activo con ese nombre.");
    expect(ARCHIVE_COPY.conflictScheduleException).toBe("Ya hay otra excepción ese día: editala.");
    expect(ARCHIVE_COPY.expired).toBe("Ya pasó: no hace falta restaurarlo.");
    expect(ARCHIVE_COPY.insurerExistsArchived).toBe("Ya existe en Archivados: restaurala");
  });

  it("ningún copy usa «→»/«›» (ratchet cf5-path-separators en 0) ni interpola datos", () => {
    for (const [k, v] of Object.entries(ARCHIVE_COPY)) {
      expect(v, k).not.toMatch(/[→›]/);
      expect(v, k).not.toMatch(/\$\{|%s|\{\w+\}/);
    }
  });

  it("el confirm de archivar dice adónde va y que se restaura", () => {
    expect(ARCHIVE_COPY.confirmArchive).toBe("Se mueve a Archivados, en Configuración. Lo podés restaurar.");
  });
});

// ─── [ARC-K9] PHI: payload del audit y DTO ────────────────────────────────────────────────────────────────────────

describe("[ARC-K9] sin PHI: payload del audit estricto y DTO cerrado", () => {
  it("acepta solo ids, enums, booleanos y conteos", () => {
    expect(
      ArchiveAuditPayload.parse({ via: "config", cancelled: true, futureBookings: 3, count: 2, patientId: "clx1", userId: "test-user-1" })
    ).toEqual({ via: "config", cancelled: true, futureBookings: 3, count: 2, patientId: "clx1", userId: "test-user-1" });
  });

  it.each([
    [{ name: "Ana Pérez" }],
    [{ fileName: "rx-rodilla.pdf" }],
    [{ documentId: "30111222" }],
    [{ serviceName: "Kinesio" }],
    [{ via: "Ana" }],
    [{ reason: "le dolía la rodilla" }],
    [{ patientId: "Ana Pérez" }],
    [{ futureBookings: -1 }],
    [{ cancelled: "sí" }],
  ])("rechaza %j", (p) => {
    expect(ArchiveAuditPayload.safeParse(p).success).toBe(false);
  });

  it("ArchivedRow tiene exactamente las 8 claves de C-ARC1 (nada de paciente, DNI ni diagnóstico)", () => {
    expectTypeOf<keyof ArchivedRow>().toEqualTypeOf<
      "kind" | "id" | "title" | "subtitle" | "archivedAt" | "archivedByName" | "canRestore" | "blockedReason"
    >();
  });
});

// ─── [ARC-K10] rótulos ───────────────────────────────────────────────────────────────────────────────────────────

describe("[ARC-K10] rótulos: acción del audit y «Archivado el … por …»", () => {
  it("acciones de C-ARC7 (ownExercise audita como exercise)", () => {
    expect(archiveAuditAction("booking", "archive")).toBe("booking.archive");
    expect(archiveAuditAction("ownExercise", "restore")).toBe("exercise.restore");
    expect(archiveAuditAction("scheduleException", "archive")).toBe("scheduleException.archive");
    expect(Object.keys(ARCHIVE_AUDIT).sort()).toEqual([...ARCHIVE_KINDS].sort());
  });

  it("día en hora argentina (TZ del host irrelevante), año solo si no es el actual", () => {
    const now = new Date("2026-11-14T15:00:00.000Z");
    // 11/11 02:00 UTC = 10/11 23:00 en AR.
    expect(archivedByLine("2026-11-11T02:00:00.000Z", "Ana", now)).toBe("Archivado el 10/11 por Ana");
    expect(archivedByLine("2025-12-31T12:00:00.000Z", "Ana", now)).toBe("Archivado el 31/12/2025 por Ana");
    expect(archivedByLine("2026-11-11T12:00:00.000Z", null, now)).toBe("Archivado el 11/11");
    expect(archivedByLine("2026-11-11T12:00:00.000Z", "  ", now)).toBe("Archivado el 11/11");
  });
});
