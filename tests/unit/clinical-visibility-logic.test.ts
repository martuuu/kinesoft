/**
 * BC2 · HC por registro (M32, ADR-046) · K-SCOPE (W1). Unit de la regla del registro (C-HCR2) y los fragmentos Prisma de
 * `lib/clinical-visibility-logic.ts` (C-HCR3). Sin base: la paridad Prisma/SQL y la sentencia única van en
 * `tests/integration/hcr-scope.test.ts` ([HCR-P1], bulk).
 *
 * C-HCR2 (literal): «visible(R,V) ⇔ clinical.read(V) ∧ módulo ∧ V.practitionerId ≠ null ∧ (autor(R)=V ∨
 * CUSTODY(autor→V) ∨ AUTHOR(autor→V) ∨ grant del registro raíz → V ∨ (R es del plan ∧ V ∈ equipo)). Ni el rol ni
 * `sharedPatientView` suman nada. Enmiendas, revisiones y documentos heredan de la raíz.»
 */
import { describe, expect, it } from "vitest";
import {
  CLINICAL_RECORD_MODULE,
  bookingTextVisible,
  buildClinicalScope,
  caseVisibleWhere,
  clinicalVisible,
  documentVisibleWhere,
  emptyClinicalScope,
  exerciseShareVisibleWhere,
  fileVisibleWhere,
  hasLiveGrant,
  isCustodianOf,
  isPlanTeam,
  noteRevisionVisibleWhere,
  noteRootVisibleWhere,
  noteVisibleWhere,
  nullIfHidden,
  scopeSqlInputs,
  sessionClinicalVisible,
  sessionClinicalVisibleWhere,
  summaryVisibleWhere,
} from "@/lib/clinical-visibility-logic";
import type { ClinicalScope, ClinicalScopeRow } from "@/lib/clinical-visibility-types";
import { TENANT_MODULES, type TenantModule } from "@/lib/tenant-modules";

const ALL = new Set<TenantModule>(TENANT_MODULES);
const ME = "pr-me";
const base = (o: Partial<Parameters<typeof buildClinicalScope>[0]> = {}) => ({
  tenantId: "t1",
  viewerUserId: "u-me",
  viewerPractitionerId: ME,
  canRead: true,
  modules: ALL,
  ...o,
});
const row = (patientId: string, o: Partial<ClinicalScopeRow> = {}): ClinicalScopeRow => ({
  patientId,
  assignedPractitionerId: null,
  authorGrantors: [],
  custodyGrantors: [],
  authorUserIds: [],
  noteIds: [],
  fileIds: [],
  teamProgramIds: [],
  readProgramIds: [],
  liveGrantScopes: [],
  ...o,
});

/** p1: a cargo de A (otro); AUTHOR A→yo, CUSTODY D→yo, NOTE n-g, FILE f-g, PLAN prog-plan, equipo legacy, lee prog-auth. */
function richScope(o: Partial<Parameters<typeof buildClinicalScope>[0]> = {}): ClinicalScope {
  return buildClinicalScope(base(o), [
    row("p1", {
      assignedPractitionerId: "pr-A",
      authorGrantors: ["pr-A"],
      custodyGrantors: ["pr-D"],
      authorUserIds: ["u-A", "u-D"],
      noteIds: ["n-g"],
      fileIds: ["f-g"],
      teamProgramIds: ["prog-plan", "prog-mine"],
      readProgramIds: ["prog-auth"],
      liveGrantScopes: ["AUTHOR", "CUSTODY", "NOTE", "FILE", "PLAN", "BOGUS"],
    }),
    row("p2", { assignedPractitionerId: ME }),
  ]);
}

describe("[HCR-L1] buildClinicalScope / emptyClinicalScope", () => {
  it("un no lector (sin clinical.read, sin profesional) queda vacío aunque vengan filas", () => {
    for (const o of [{ canRead: false }, { viewerPractitionerId: null }, { viewerPractitionerId: "" }]) {
      const s = buildClinicalScope(base(o), [row("p1", { authorGrantors: ["pr-A"] })]);
      expect(s.canRead).toBe(false);
      expect(s.viewerPractitionerId).toBeNull();
      expect(s.patients.size).toBe(0);
    }
    expect(emptyClinicalScope(base({ viewerPractitionerId: null })).canRead).toBe(false);
  });

  it("authors = {yo} ∪ AUTHOR ∪ CUSTODY; readProgramIds ⊇ teamProgramIds; usuarios incluyen al actor; scopes desconocidos fuera", () => {
    const vs = richScope().patients.get("p1")!;
    expect([...vs.authors].sort()).toEqual(["pr-A", "pr-D", ME].sort());
    expect([...vs.custodyOf]).toEqual(["pr-D"]);
    expect([...vs.authorGrantsFrom]).toEqual(["pr-A"]);
    expect([...vs.authorUserIds].sort()).toEqual(["u-A", "u-D", "u-me"]);
    expect([...vs.readProgramIds].sort()).toEqual(["prog-auth", "prog-mine", "prog-plan"]);
    expect([...vs.liveGrantScopes].sort()).toEqual(["AUTHOR", "CUSTODY", "FILE", "NOTE", "PLAN"]);
    // Arrays NULL de la base (ARRAY() nunca da NULL, pero defensa) → conjuntos vacíos.
    const s = buildClinicalScope(base(), [{ ...row("p3"), noteIds: null, authorGrantors: null, liveGrantScopes: null }]);
    expect([...s.patients.get("p3")!.authors]).toEqual([ME]);
  });
});

describe("[HCR-L2] clinicalVisible (C-HCR2)", () => {
  const s = richScope();

  it("nota: autor propio, AUTHOR, CUSTODY o grant NOTE sobre la RAÍZ; ajena sin nada → no", () => {
    expect(clinicalVisible(s, { kind: "note", patientId: "p1", rootId: "n1", rootAuthorPractitionerId: ME })).toBe(true);
    expect(clinicalVisible(s, { kind: "note", patientId: "p1", rootId: "n2", rootAuthorPractitionerId: "pr-A" })).toBe(true);
    expect(clinicalVisible(s, { kind: "note", patientId: "p1", rootId: "n3", rootAuthorPractitionerId: "pr-D" })).toBe(true);
    expect(clinicalVisible(s, { kind: "note", patientId: "p1", rootId: "n-g", rootAuthorPractitionerId: "pr-X" })).toBe(true);
    expect(clinicalVisible(s, { kind: "note", patientId: "p1", rootId: "n4", rootAuthorPractitionerId: "pr-X" })).toBe(false);
    // Los grants AUTHOR son POR PACIENTE: en p2 el autor A no se ve.
    expect(clinicalVisible(s, { kind: "note", patientId: "p2", rootId: "n5", rootAuthorPractitionerId: "pr-A" })).toBe(false);
    // Paciente fuera del scope: nada, ni lo propio.
    expect(clinicalVisible(s, { kind: "note", patientId: "p9", rootId: "n6", rootAuthorPractitionerId: ME })).toBe(false);
  });

  it("archivo: autor visible o grant FILE; autor NULL → nadie (PA-13)", () => {
    expect(clinicalVisible(s, { kind: "file", patientId: "p1", fileId: "f1", authorPractitionerId: "pr-A" })).toBe(true);
    expect(clinicalVisible(s, { kind: "file", patientId: "p1", fileId: "f-g", authorPractitionerId: "pr-X" })).toBe(true);
    expect(clinicalVisible(s, { kind: "file", patientId: "p1", fileId: "f2", authorPractitionerId: null })).toBe(false);
    expect(clinicalVisible(s, { kind: "file", patientId: "p1", fileId: "f3", authorPractitionerId: "pr-X" })).toBe(false);
  });

  it("resumen, caso y texto del turno: por autor (el turno = su profesional, C-HCR9)", () => {
    expect(clinicalVisible(s, { kind: "summary", patientId: "p1", authorPractitionerId: "pr-D" })).toBe(true);
    expect(clinicalVisible(s, { kind: "summary", patientId: "p1", authorPractitionerId: "pr-X" })).toBe(false);
    expect(clinicalVisible(s, { kind: "case", patientId: "p1", authorPractitionerId: "pr-A" })).toBe(true);
    expect(clinicalVisible(s, { kind: "case", patientId: null, authorPractitionerId: ME })).toBe(true);
    expect(clinicalVisible(s, { kind: "case", patientId: null, authorPractitionerId: "pr-A" })).toBe(false);
    expect(bookingTextVisible(s, { patientId: "p1", practitionerId: "pr-A" })).toBe(true);
    expect(bookingTextVisible(s, { patientId: "p2", practitionerId: "pr-A" })).toBe(false);
    expect(bookingTextVisible(s, { patientId: "p2", practitionerId: null })).toBe(false);
  });

  it("plan: equipo y lectores por AUTHOR del responsable; el suplente ve SOLO su sesión (C-HCR6)", () => {
    expect(sessionClinicalVisible(s, { patientId: "p1", programId: "prog-plan" })).toBe(true);
    expect(sessionClinicalVisible(s, { patientId: "p1", programId: "prog-auth" })).toBe(true);
    expect(sessionClinicalVisible(s, { patientId: "p1", programId: "prog-other" })).toBe(false);
    expect(sessionClinicalVisible(s, { patientId: "p1", programId: "prog-other", clinicalAuthorPractitionerId: ME })).toBe(true);
    expect(sessionClinicalVisible(s, { patientId: "p1", programId: "prog-other", clinicalAuthorPractitionerId: "pr-X" })).toBe(false);
    expect(isPlanTeam(s, "p1", "prog-plan")).toBe(true);
    expect(isPlanTeam(s, "p1", "prog-auth")).toBe(false); // «con el AUTHOR del responsable solo se lee»
    expect(isCustodianOf(s, "p1", "pr-D")).toBe(true);
    expect(isCustodianOf(s, "p1", "pr-A")).toBe(false);
    expect(isCustodianOf(s, "p2", "pr-D")).toBe(false);
  });

  it("ejercicio compartido: por el usuario que compartió (PA-3); EVA suelto: el a cargo", () => {
    expect(clinicalVisible(s, { kind: "exerciseShare", patientId: "p1", sharedByUserId: "u-A" })).toBe(true);
    expect(clinicalVisible(s, { kind: "exerciseShare", patientId: "p2", sharedByUserId: "u-me" })).toBe(true);
    expect(clinicalVisible(s, { kind: "exerciseShare", patientId: "p2", sharedByUserId: "u-A" })).toBe(false);
    expect(clinicalVisible(s, { kind: "looseEva", patientId: "p1" })).toBe(true); // a cargo A, AUTHOR A→yo
    expect(clinicalVisible(s, { kind: "looseEva", patientId: "p2" })).toBe(true); // a cargo = yo
    const sNoAssigned = buildClinicalScope(base(), [row("p3")]);
    expect(clinicalVisible(sNoAssigned, { kind: "looseEva", patientId: "p3" })).toBe(false);
  });

  it("módulo apagado (∧ módulo): sin `evoluciones` no hay notas; sin `ejercicios` no hay compartidos", () => {
    const noMods = richScope({ modules: new Set<TenantModule>(TENANT_MODULES.filter((m) => m !== "evoluciones" && m !== "ejercicios")) });
    expect(clinicalVisible(noMods, { kind: "note", patientId: "p1", rootId: "n1", rootAuthorPractitionerId: ME })).toBe(false);
    expect(clinicalVisible(noMods, { kind: "exerciseShare", patientId: "p1", sharedByUserId: "u-me" })).toBe(false);
    expect(clinicalVisible(noMods, { kind: "file", patientId: "p1", fileId: "f1", authorPractitionerId: ME })).toBe(true);
    expect(noteVisibleWhere(noMods)).toEqual({ id: { in: [] } });
    expect(CLINICAL_RECORD_MODULE.note).toBe("evoluciones");
  });

  it("no lector: nada de nada, ni lo propio (C-HCR10)", () => {
    const s0 = richScope({ canRead: false });
    expect(clinicalVisible(s0, { kind: "note", patientId: "p1", rootId: "n1", rootAuthorPractitionerId: ME })).toBe(false);
    expect(clinicalVisible(s0, { kind: "case", patientId: null, authorPractitionerId: ME })).toBe(false);
    expect(isPlanTeam(s0, "p1", "prog-plan")).toBe(false);
    for (const w of [noteVisibleWhere(s0), noteRootVisibleWhere(s0), fileVisibleWhere(s0), summaryVisibleWhere(s0), caseVisibleWhere(s0), exerciseShareVisibleWhere(s0), noteRevisionVisibleWhere(s0), documentVisibleWhere(s0), sessionClinicalVisibleWhere(s0)]) {
      expect(w).toEqual({ id: { in: [] } });
    }
  });

  it("hasLiveGrant y nullIfHidden", () => {
    expect(hasLiveGrant(s, "p1")).toBe(true);
    expect(hasLiveGrant(s, "p2")).toBe(false);
    expect(nullIfHidden(false, "HCR-SENTINEL-note-x")).toBeNull();
    expect(nullIfHidden(true, "x")).toBe("x");
  });
});

describe("[HCR-L3] fragmentos Prisma: forma (la paridad con el SQL va en [HCR-P1])", () => {
  const s = richScope();

  it("noteRootVisibleWhere: pacientes del scope ∧ (yo ∨ pares extra por paciente ∨ grants NOTE)", () => {
    expect(noteRootVisibleWhere(s)).toEqual({
      AND: [
        { patientId: { in: ["p1", "p2"] } },
        {
          OR: [
            { authorPractitionerId: ME },
            { patientId: "p1", authorPractitionerId: { in: ["pr-A", "pr-D"] } },
            { id: { in: ["n-g"] } },
          ],
        },
      ],
    });
  });

  it("noteVisibleWhere: la enmienda se evalúa por su RAÍZ (`amends`)", () => {
    const root = noteRootVisibleWhere(s);
    expect(noteVisibleWhere(s)).toEqual({
      OR: [
        { AND: [{ amendsNoteId: null }, root] },
        { AND: [{ amendsNoteId: { not: null } }, { amends: { is: root } }] },
      ],
    });
    expect(documentVisibleWhere(s)).toEqual({ note: { is: root } });
    expect(noteRevisionVisibleWhere(s)).toEqual({ note: { is: noteVisibleWhere(s) } });
  });

  it("archivos, resúmenes, casos, ejercicios y sesiones", () => {
    expect(fileVisibleWhere(s)).toEqual({
      AND: [
        { patientId: { in: ["p1", "p2"] } },
        { OR: [{ authorPractitionerId: ME }, { patientId: "p1", authorPractitionerId: { in: ["pr-A", "pr-D"] } }, { id: { in: ["f-g"] } }] },
      ],
    });
    expect(summaryVisibleWhere(s)).toEqual({
      AND: [{ patientId: { in: ["p1", "p2"] } }, { OR: [{ authorPractitionerId: ME }, { patientId: "p1", authorPractitionerId: { in: ["pr-A", "pr-D"] } }] }],
    });
    expect(caseVisibleWhere(s)).toEqual({
      AND: [{ patientId: { in: ["p1", "p2"] } }, { OR: [{ authorId: ME }, { patientId: "p1", authorId: { in: ["pr-A", "pr-D"] } }] }],
    });
    expect(exerciseShareVisibleWhere(s)).toEqual({
      AND: [{ patientId: { in: ["p1", "p2"] } }, { OR: [{ sharedByUserId: "u-me" }, { patientId: "p1", sharedByUserId: { in: ["u-A", "u-D"] } }] }],
    });
    expect(sessionClinicalVisibleWhere(s)).toEqual({
      AND: [
        { program: { is: { patientId: { in: ["p1", "p2"] } } } },
        {
          OR: [
            { clinicalAuthorPractitionerId: ME },
            { programId: { in: ["prog-auth", "prog-mine", "prog-plan"] } },
            { program: { is: { patientId: "p1" } }, clinicalAuthorPractitionerId: { in: ["pr-A", "pr-D"] } },
          ],
        },
      ],
    });
  });

  it("scope sin pacientes → nada; scopeSqlInputs = mismos ids que los Prisma", () => {
    const e = emptyClinicalScope(base());
    expect(noteVisibleWhere(e)).toEqual({ id: { in: [] } });
    expect(fileVisibleWhere(e)).toEqual({ id: { in: [] } });
    expect(scopeSqlInputs(s)).toEqual({
      patientIds: ["p1", "p2"],
      noteIds: ["n-g"],
      fileIds: ["f-g"],
      readProgramIds: ["prog-auth", "prog-mine", "prog-plan"],
      pairs: { patientIds: ["p1", "p1"], authorIds: ["pr-A", "pr-D"] },
    });
  });
});
