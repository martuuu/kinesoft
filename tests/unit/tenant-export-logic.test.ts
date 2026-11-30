/**
 * [BO5-C] Lógica pura del export completo del consultorio (lib/tenant-export-logic.ts). Corre en TZ=UTC y TZ=AR
 * (`npm test` y `npm run test:tz-ar`): el nombre del archivo lleva la fecha AR aunque el host esté en UTC.
 */
import { tenantExportRequestEmail } from "@/lib/email/templates";
import { describe, it, expect } from "vitest";
import {
  EXPORT_ENTITIES,
  EXPORT_FIELDS,
  EXPORT_FORBIDDEN_FIELDS,
  TENANT_EXPORT_RATE_LIMIT,
  auditSince,
  chooseExportTenant,
  exportChunks,
  exportFilename,
  selectOf,
  serializeRow,
  type ExportMembership,
  type TenantExportManifest,
} from "@/lib/tenant-export-logic";
import type { Role } from "@prisma/client";
import { canExportTenantData, capabilitiesForMember } from "@/lib/capabilities";

const D = new Date("2026-01-01T00:00:00Z");
const m = (tenantId: string, role: ExportMembership["role"], extra: Partial<ExportMembership> = {}): ExportMembership => ({
  tenantId,
  role,
  acceptedAt: D,
  disabledAt: null,
  ...extra,
});

describe("[BO5-C] chooseExportTenant: solo el OWNER, también con el consultorio bloqueado", () => {
  it("OWNER del consultorio activo → ese", () => {
    expect(chooseExportTenant({ memberships: [m("A", "OWNER")], userDisabled: false, activeTenantId: "A", requestedTenantId: null })).toEqual({ ok: true, tenantId: "A" });
  });

  it("ADMIN (y cualquier otro rol) del consultorio activo → 403", () => {
    for (const role of ["ADMIN", "PRACTITIONER", "ASSISTANT", "BILLING"] as const) {
      expect(chooseExportTenant({ memberships: [m("A", role)], userDisabled: false, activeTenantId: "A", requestedTenantId: null })).toEqual({ ok: false, status: 403, reason: "not_owner" });
    }
  });

  it("sin Actor (consultorio suspendido/de baja) y OWNER de uno solo → ese (BO-D4)", () => {
    expect(chooseExportTenant({ memberships: [m("S", "OWNER"), m("X", "ADMIN")], userDisabled: false, activeTenantId: null, requestedTenantId: null })).toEqual({ ok: true, tenantId: "S" });
  });

  it("sin Actor y OWNER de varios → 400 (que elija con ?tenant=)", () => {
    expect(chooseExportTenant({ memberships: [m("S", "OWNER"), m("T", "OWNER")], userDisabled: false, activeTenantId: null, requestedTenantId: null })).toEqual({ ok: false, status: 400, reason: "choose_tenant" });
  });

  it("?tenant= de un consultorio donde NO es OWNER → 403 aunque sea OWNER del activo (no cae a otro)", () => {
    expect(chooseExportTenant({ memberships: [m("A", "OWNER"), m("B", "ADMIN")], userDisabled: false, activeTenantId: "A", requestedTenantId: "B" })).toEqual({ ok: false, status: 403, reason: "not_owner" });
    expect(chooseExportTenant({ memberships: [m("A", "OWNER")], userDisabled: false, activeTenantId: "A", requestedTenantId: "ajeno" })).toEqual({ ok: false, status: 403, reason: "not_owner" });
  });

  it("?tenant= de otro consultorio donde SÍ es OWNER → ese", () => {
    expect(chooseExportTenant({ memberships: [m("A", "ADMIN"), m("B", "OWNER")], userDisabled: false, activeTenantId: "A", requestedTenantId: "B" })).toEqual({ ok: true, tenantId: "B" });
  });

  it("membresía OWNER no aceptada o deshabilitada no cuenta; usuario deshabilitado → 403", () => {
    expect(chooseExportTenant({ memberships: [m("A", "OWNER", { acceptedAt: null })], userDisabled: false, activeTenantId: null, requestedTenantId: null }).ok).toBe(false);
    expect(chooseExportTenant({ memberships: [m("A", "OWNER", { disabledAt: D })], userDisabled: false, activeTenantId: null, requestedTenantId: "A" }).ok).toBe(false);
    expect(chooseExportTenant({ memberships: [m("A", "OWNER")], userDisabled: true, activeTenantId: "A", requestedTenantId: null })).toEqual({ ok: false, status: 403, reason: "user_disabled" });
  });
});

describe("[CT-K1-7] chooseExportTenant: el co-titular exporta como el Titular", () => {
  const co = (tenantId: string, extra: Partial<ExportMembership> = {}) => m(tenantId, "PRACTITIONER", { grantCoOwner: true, ...extra });
  const pick = (memberships: ExportMembership[], activeTenantId: string | null, requestedTenantId: string | null = null) =>
    chooseExportTenant({ memberships, userDisabled: false, activeTenantId, requestedTenantId });

  it("[CT-K1-7] co-titular del consultorio activo → ese; profesional sin co-titularidad → 403", () => {
    expect(pick([co("A")], "A")).toEqual({ ok: true, tenantId: "A" });
    expect(pick([m("A", "PRACTITIONER")], "A")).toEqual({ ok: false, status: 403, reason: "not_owner" });
    expect(pick([m("A", "PRACTITIONER", { grantCoOwner: false })], "A")).toEqual({ ok: false, status: 403, reason: "not_owner" });
  });

  it("[CT-K1-7] sin Actor (consultorio bloqueado): el co-titular de uno solo → ese; titular de uno y co-titular de otro → 400", () => {
    expect(pick([co("S"), m("X", "ADMIN")], null)).toEqual({ ok: true, tenantId: "S" });
    expect(pick([co("S"), m("T", "OWNER")], null)).toEqual({ ok: false, status: 400, reason: "choose_tenant" });
    expect(pick([m("A", "OWNER"), co("B")], "A", "B")).toEqual({ ok: true, tenantId: "B" });
  });

  it("[CT-K1-7] grantCoOwner en otro rol (dato imposible por el CHECK de M23) no exporta; no aceptada o deshabilitada tampoco", () => {
    expect(pick([m("A", "ADMIN", { grantCoOwner: true })], "A")).toEqual({ ok: false, status: 403, reason: "not_owner" });
    expect(pick([m("A", "ASSISTANT", { grantCoOwner: true })], "A").ok).toBe(false);
    expect(pick([co("A", { acceptedAt: null })], null).ok).toBe(false);
    expect(pick([co("A", { disabledAt: D })], null, "A").ok).toBe(false);
  });

  it("[CT-K1-7] canExportTenantData ⇔ account.export de capabilitiesForMember (la ruta sin Actor y la UI con Actor no divergen)", () => {
    for (const role of ["OWNER", "ADMIN", "PRACTITIONER", "ASSISTANT", "BILLING"] as Role[]) {
      for (const grantCoOwner of [true, false]) {
        for (const clinical of [true, false]) {
          const mem = { role, clinical, grantSettings: true, grantBilling: true, grantCoOwner };
          expect(canExportTenantData(mem), JSON.stringify(mem)).toBe(capabilitiesForMember(mem).has("account.export"));
        }
      }
    }
  });
});

describe("[BO5-C] allowlist de columnas", () => {
  it("ninguna entidad exporta secretos ni ids de Auth (token, idempotencyKey, rawPayload, storageKey, userId, ip…)", () => {
    for (const e of EXPORT_ENTITIES) {
      for (const f of EXPORT_FORBIDDEN_FIELDS) {
        expect(EXPORT_FIELDS[e] as readonly string[], `${e}.${f}`).not.toContain(f);
      }
    }
  });

  it("[CF6D-PAT2] C-QF-NOTE6: `patients` suma la «Nota del consultorio» y su sello (las 3 columnas de M40), y ninguna otra entidad", () => {
    const NOTE_COLUMNS = ["officeNote", "officeNoteUpdatedAt", "officeNoteUpdatedByUserId"];
    expect(EXPORT_FIELDS.patients.slice(-3)).toEqual(NOTE_COLUMNS);
    for (const e of EXPORT_ENTITIES) {
      if (e === "patients") continue;
      for (const c of EXPORT_FIELDS[e] as readonly string[]) expect(c, `${e}.${c}`).not.toMatch(/^officeNote/);
    }
    // La nota de staging del import (`PatientImportRow.note`) no se exporta: los lotes no son una entidad del archivo.
    expect(EXPORT_ENTITIES as readonly string[]).not.toContain("patientImportRows");
  });

  it("[HF-PASS10] `patients` exporta el pasaporte (M42e) junto al DNI, y ninguna otra entidad lo trae", () => {
    const i = EXPORT_FIELDS.patients.indexOf("documentId");
    expect(EXPORT_FIELDS.patients[i + 1]).toBe("passport");
    expect(selectOf("patients")).toMatchObject({ documentId: true, passport: true });
    for (const e of EXPORT_ENTITIES) {
      if (e === "patients") continue;
      expect(EXPORT_FIELDS[e] as readonly string[], e).not.toContain("passport");
    }
  });

    it("`userId` (id de Auth) solo en el equipo (para atribuir el audit); nunca en pacientes ni profesionales", () => {
    for (const e of EXPORT_ENTITIES) {
      if (e !== "team") expect(EXPORT_FIELDS[e] as readonly string[], e).not.toContain("userId");
    }
    expect(EXPORT_FIELDS.team).toContain("userId");
  });

  it("todas llevan `id` (el cursor de la paginación) y `selectOf` arma el select de Prisma", () => {
    for (const e of EXPORT_ENTITIES) expect(EXPORT_FIELDS[e] as readonly string[], e).toContain("id");
    expect(selectOf("emergencyContacts")).toEqual({ id: true, patientId: true, name: true, relation: true, phone: true });
  });

  it("entidades del contrato presentes; Invitation/EmailLog/PatientTenantLink afuera", () => {
    for (const e of ["tenant", "locations", "rooms", "services", "insurers", "practitioners", "patients", "coverages", "emergencyContacts", "bookings", "payments", "treatmentPrograms", "sessions", "sessionExercises", "clinicalCases", "diagnoses", "evaScores", "patientFiles", "auditEvents"]) {
      expect(EXPORT_ENTITIES).toContain(e);
    }
    for (const e of ["invitations", "emailLogs", "patientTenantLinks", "notifications"]) expect(EXPORT_ENTITIES).not.toContain(e);
  });

  it("[EV2-1b] evoluciones (EV2-D22): clinicalNotes y clinicalNoteRevisions después de evaScores, allowlist literal de C-EV2-7 (+ columnas de C-FC7)", () => {
    const i = EXPORT_ENTITIES.indexOf("evaScores");
    expect(EXPORT_ENTITIES.slice(i + 1, i + 3)).toEqual(["clinicalNotes", "clinicalNoteRevisions"]);
    // C-EV2-7 + T4 C-FC7: `bodyDoc, diagnoses, authorLicense, importSource` en las fichas; `bodyDoc, diagnoses` en las
    // revisiones.
    expect(EXPORT_FIELDS.clinicalNotes).toEqual([
      "id", "patientId", "bookingId", "amendsNoteId", "kind", "title", "body", "bodyDoc", "diagnoses", "occurredAt",
      "authorUserId", "authorPractitionerId", "authorName", "authorLicense", "importSource", "revision", "voidedAt",
      "voidedByUserId", "voidReason", "createdAt", "updatedAt",
    ]);
    expect(EXPORT_FIELDS.clinicalNoteRevisions).toEqual([
      "id", "noteId", "revision", "kind", "title", "body", "bodyDoc", "diagnoses", "occurredAt", "savedAt", "createdAt",
    ]);
    // Anuladas y enmiendas salen (nada clínico se pierde): sus columnas están; la clave de reintento no.
    expect(EXPORT_FIELDS.clinicalNotes).not.toContain("idempotencyKey");
  });

  it("[FC-2i] export con las allow-lists literales (C-FC7): patientDocuments, tenantDiagnoses y honorific; claves de Storage prohibidas", () => {
    expect(EXPORT_FIELDS.patientDocuments).toEqual(["id","patientId","kind","noteId","noteRevision","title","occurredAt","snapshot","snapshotVersion","snapshotSha256","pdfSha256","pdfSizeBytes","sharedByUserId","sharedByPractitionerId","sharedAt","revokedAt","revokedByUserId","revokeReason","createdAt"]);
    // BC4 (M34, [ARC-FILE9]): suma quién archivó.
    expect(EXPORT_FIELDS.tenantDiagnoses).toEqual(["id","title","code","createdByUserId","archivedAt","createdAt","updatedAt","archivedByUserId"]);
    expect(EXPORT_FIELDS.practitioners).toContain("honorific");
    expect(EXPORT_FORBIDDEN_FIELDS).toEqual(expect.arrayContaining(["pdfStorageKey", "logoStorageKey", "signatureStorageKey"]));
    // Hallazgo 10: `diagnoses` (asistente de diagnóstico) sigue siendo otra entidad, con su allowlist de siempre.
    expect(EXPORT_FIELDS.diagnoses).toEqual(["id", "caseId", "conditionId", "matchScore", "confirmed", "rank"]);
    // Favoritos no se exportan.
    expect(EXPORT_ENTITIES as readonly string[]).not.toContain("diagnosisFavorites");
  });

  it("[CF2-PS3-11] reparto (M21): practitionerRevenueShares con todas sus columnas (menos tenantId), después de las especialidades", () => {
    expect(EXPORT_FIELDS.practitionerRevenueShares).toEqual([
      "id", "giverPractitionerId", "receiverPractitionerId", "shareBps", "appliesManual", "appliesOnline",
      "appliesInsurer", "effectiveFrom", "effectiveTo", "createdById", "closedById", "createdAt",
    ]);
    const i = EXPORT_ENTITIES.indexOf("practitionerSpecialties");
    expect(EXPORT_ENTITIES[i + 1]).toBe("practitionerRevenueShares");
  });

  it("rate limit: 3 por hora", () => {
    expect(TENANT_EXPORT_RATE_LIMIT).toEqual({ limit: 3, windowMs: 3_600_000 });
  });
});

describe("[BO5-C] archivo", () => {
  it("nombre con la fecha AR (23:30 AR del 13 = 02:30 UTC del 14 → 13)", () => {
    expect(exportFilename("mi-consultorio", new Date("2026-10-14T02:30:00Z"))).toBe("consultorio-online-mi-consultorio-2026-10-13.json");
    expect(exportFilename("mi-consultorio", new Date("2026-10-14T03:00:00Z"))).toBe("consultorio-online-mi-consultorio-2026-10-14.json");
  });

  it("el slug se limpia (va a un header Content-Disposition)", () => {
    expect(exportFilename('a"b\r\nc/../d', new Date("2026-10-14T15:00:00Z"))).toBe("consultorio-online-abcd-2026-10-14.json");
    expect(exportFilename("", new Date("2026-10-14T15:00:00Z"))).toBe("consultorio-online-consultorio-2026-10-14.json");
  });

  it("los pedazos arman un JSON válido con manifest al final; las fechas salen ISO UTC", () => {
    const manifest = { version: 1, counts: { tenant: 1, locations: 0 } } as unknown as TenantExportManifest;
    const json =
      exportChunks.open() +
      exportChunks.entityOpen("tenant", true) +
      exportChunks.row({ id: "t1", name: '=HYPERLINK("x")', at: new Date("2026-10-14T03:00:00Z") }, true) +
      exportChunks.entityClose() +
      exportChunks.entityOpen("locations", false) +
      exportChunks.entityClose() +
      exportChunks.close(manifest);
    const parsed = JSON.parse(json);
    expect(parsed.data.tenant).toEqual([{ id: "t1", name: '=HYPERLINK("x")', at: "2026-10-14T03:00:00.000Z" }]);
    expect(parsed.data.locations).toEqual([]);
    expect(parsed.manifest.counts.tenant).toBe(1);
    // Un archivo cortado antes del manifest no parsea (no puede pasar por completo).
    expect(() => JSON.parse(json.slice(0, json.indexOf(',"manifest"')))).toThrow();
  });

  it("serializeRow: Json anidado tal cual, bigint como string", () => {
    expect(serializeRow({ a: { b: [1, "x"] }, n: BigInt(5) })).toBe('{"a":{"b":[1,"x"]},"n":"5"}');
  });

  it("auditSince: 12 meses atrás", () => {
    expect(auditSince(new Date("2026-10-14T12:00:00Z")).toISOString()).toBe("2025-10-14T12:00:00.000Z");
  });
});

describe("[BO5-C] mail «descargá tu export»", () => {
  it("escapa el nombre del consultorio, link http(s) y nada de PHI", () => {
    const mail = tenantExportRequestEmail({ tenantName: 'Kine <a href="x">Hacé clic</a>\nBcc: x', url: "https://app.kinesoft.ar/configuracion?tab=exportar" });
    expect(mail.subject).not.toMatch(/[<>\n]/);
    expect(mail.html).not.toContain('<a href="x">');
    expect(mail.html).toContain("https://app.kinesoft.ar/configuracion?tab=exportar");
    // CF5-X; GA C7 SET-1 (Anexo C): la pestaña «Exportar datos» se llama «Respaldo y exportación».
    expect(mail.text).toContain("también lo encontrás en Respaldo y exportación, en Configuración");
    const bad = tenantExportRequestEmail({ tenantName: "K", url: "javascript:alert(1)" });
    expect(bad.html).not.toContain("javascript:");
  });
});
