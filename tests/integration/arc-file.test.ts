/**
 * [ARC-FILE1..10] · BC4 «Archivados», archivos del paciente (C-ARC4 (c)(e), C-ARC6 (4), C-ARC7, C-ARC9; D-ARC-5/6, §A-6).
 * Suite escrita en W1 por ARC-T para que la implemente ARC-FILE en W2 (`lib/files.ts`, `lib/clinical-grants.ts`,
 * `lib/archived/patient-file.ts`, `lib/tenant-export-logic.ts`) sobre el núcleo de ARC-K (`lib/archive.ts`).
 *
 * NACEN `it.fails`: hoy `archivePatientFile` no existe (`deletePatientFile` borra el objeto del bucket y después la fila,
 * con el nombre del archivo en el audit; uno compartido no se puede quitar), `restoreArchived` tampoco y los lectores no
 * conocen `archivedAt`. El integrador de W2 los da vuelta; nunca se borran.
 *
 * Firmas que la suite fija (handoff «ARC-T (W1) → ARC-FILE / ARC-K»):
 *   - `archivePatientFile(id: string): Promise<ActionResult>` en `lib/files.ts` (mismo gate que el delete: autor o custodio
 *     vivo, `fileManageable`; `deletePatientFile` delega y queda `@deprecated` hasta ZF1);
 *   - `restoreArchived({ kind: "patientFile", id })` y `listArchived({ kind: "patientFile" })` en `lib/archive.ts`;
 *   - audit `patientFile.archive` / `patientFile.restore`, payload solo ids (nunca el nombre del archivo).
 *
 *   [ARC-FILE1]  archivar NO toca el bucket (0 llamadas `remove` al Storage falso; el objeto sigue) y estampa el rastro.
 *   [ARC-FILE2]  uno compartido (grant FILE) SE archiva (D-HCR-7 resuelto): el grant queda vivo y el destinatario deja de
 *                verlo en la lista; al restaurar lo vuelve a ver.
 *   [ARC-FILE3]  descargar un archivado → «Archivo no encontrado.», sin firmar URL ni auditar la descarga.
 *   [ARC-FILE4]  quién: el autor sí; su custodio sí (archivo del que se fue); el Titular no (C-HCR2), ni lo ve en Archivados.
 *   [ARC-FILE5]  el destinatario de un grant FILE no lo archiva (ver ≠ gestionar).
 *   [ARC-FILE6]  la lista del perfil (`listPatientFiles`) no trae archivados; Archivados sí (al autor).
 *   [ARC-FILE7]  restaurar: limpia los dos campos en el mismo update; quien no es autor ni custodio no restaura.
 *   [ARC-FILE8]  no se comparte un archivado (`clinical-grants`).
 *   [ARC-FILE9]  el export completo incluye `archivedAt` (y las columnas nuevas de M34) en la allowlist `EXPORT_FIELDS`.
 *   [ARC-FILE10] audit sin nombre del archivo; `deletePatientFile` (deprecado) archiva sin tocar Storage.
 *
 * Actions reales con la matriz de 15 actores de BC2 (`hcr-matrix-harness`) en los 3 roles. Se mockean la sesión, la red de
 * Storage (`tests/helpers/storage-fake.ts`) y nada más.
 */
import { vi, describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";

vi.mock("@/lib/supabase/admin", async () => {
  const { storageFake: fake } = await import("@/tests/helpers/storage-fake");
  return { getSupabaseAdminClient: () => fake.client() };
});

import type { PrismaClient } from "@prisma/client";
import { shareClinicalRecord } from "@/lib/clinical-grants";
import { deletePatientFile, getDownloadUrl, listPatientFiles } from "@/lib/files";
import { EXPORT_FIELDS } from "@/lib/tenant-export-logic";
import { __setHcrBookingDataAccessForTests } from "@/lib/visibility";
import { __rateLimitInternals } from "@/lib/rate-limit";
import type { ActionResult } from "@/lib/validation";
import { listArchived, restoreArchived } from "@/lib/archive";
import type { ArchiveDone } from "@/lib/archive-types";
import { storageFake } from "@/tests/helpers/storage-fake";
import { ownerClient, sweepOrphanTestTenants, uniqueSuffix } from "@/tests/helpers/tenant-factory";
import { createHcrMatrix, type HcrActor, type HcrMatrix } from "@/tests/integration/hcr-matrix-harness";

const RUN = process.env.INTEGRATION === "1";
const BUCKET = "patient-files";
const FILE_NOT_FOUND = "Archivo no encontrado.";

// ── símbolos de W2 (todavía no existen: la falla es «PENDIENTE», la razón correcta) ────────────────────────────────
type ArchivePatientFile = (id: string) => Promise<ActionResult<ArchiveDone>>;

async function load(spec: string): Promise<Record<string, unknown>> {
  try {
    return (await import(/* @vite-ignore */ spec)) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`PENDIENTE: el módulo ${spec} no existe todavía (${String((e as Error).message).slice(0, 80)})`);
  }
}
async function need<F>(spec: string, name: string): Promise<F> {
  const f = (await load(spec))[name];
  if (typeof f !== "function") throw new Error(`PENDIENTE: ${spec} todavía no exporta ${name}`);
  return f as F;
}
const archivePatientFile: ArchivePatientFile = async (id) => (await need<ArchivePatientFile>("@/lib/files", "archivePatientFile"))(id);
function idsOf(res: unknown): string[] {
  let x = res as { ok?: boolean; data?: unknown; rows?: unknown } | unknown[];
  if (!Array.isArray(x) && x && typeof x === "object" && "ok" in x) {
    if (!x.ok) throw new Error(`listArchived rechazó: ${JSON.stringify(x)}`);
    x = x.data as typeof x;
  }
  const rows = Array.isArray(x) ? x : ((x as { rows?: unknown[] })?.rows ?? []);
  return (rows as { id: string }[]).map((r) => r.id);
}

describe.skipIf(!RUN)("[ARC-FILE] archivar y restaurar archivos del paciente (C-ARC9)", () => {
  let db: PrismaClient;
  let m: HcrMatrix;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    m = await createHcrMatrix(db);
    storageFake.installFetch();
  });

  afterAll(async () => {
    __setHcrBookingDataAccessForTests(null);
    storageFake.uninstallFetch();
    storageFake.reset();
    await m?.cleanup();
    await db?.$disconnect();
  });

  afterEach(() => __rateLimitInternals.reset());

  // ── fixtures (owner) ────────────────────────────────────────────────────────────────────────────────────────────

  /** Archivo del `who` con su objeto en el Storage falso (nombre centinela: no puede aparecer en audit ni logs). */
  async function file(who: "author" | "departed", o: { shareWith?: HcrActor; archived?: boolean } = {}) {
    const person = who === "departed" ? m.departed : { userId: m.actors.author.userId, practitionerId: m.pid("author") };
    const name = `ARCFILE-SENTINEL-${uniqueSuffix()}.pdf`;
    const f = await db.patientFile.create({
      data: {
        tenantId: m.tenantId,
        patientId: m.patientId,
        uploaderId: person.userId,
        name,
        mime: "application/pdf",
        sizeBytes: 1000,
        storageKey: "pending",
        authorPractitionerId: person.practitionerId,
        ...(o.archived ? { archivedAt: new Date(), archivedByUserId: person.userId } : {}),
      },
      select: { id: true },
    });
    const key = `${m.tenantId}/${m.patientId}/${f.id}.pdf`;
    await db.patientFile.update({ where: { id: f.id }, data: { storageKey: key } });
    storageFake.put(BUCKET, key, new TextEncoder().encode("%PDF-1.7\n"), "application/pdf");
    if (o.shareWith) {
      await db.clinicalAccessGrant.create({
        data: {
          tenantId: m.tenantId,
          patientId: m.patientId,
          scope: "FILE",
          authorPractitionerId: person.practitionerId,
          granteePractitionerId: m.pid(o.shareWith),
          fileId: f.id,
          source: "MANUAL",
          createdByUserId: person.userId,
        },
      });
    }
    return { id: f.id, key, name };
  }
  const row = (id: string) => db.patientFile.findUniqueOrThrow({ where: { id } });
  const removes = () => storageFake.calls.filter((c) => c.op === "remove");
  const audits = (entityId: string, action?: string) =>
    db.auditEvent.findMany({ where: { tenantId: m.tenantId, entityId, ...(action ? { action } : {}) } });
  const listedIds = async () => (await listPatientFiles(m.patientId)).map((f) => f.id);

  // ── [ARC-FILE1] sin Storage ─────────────────────────────────────────────────────────────────────────────────────

  it.fails("[ARC-FILE1] archivar no toca el bucket: 0 `remove`, el objeto sigue y la fila queda con el rastro", async () => {
    const f = await file("author");
    storageFake.calls = [];
    await m.asActor("author");
    const r = await archivePatientFile(f.id);
    expect(r).toMatchObject({ ok: true, data: { kind: "patientFile", id: f.id } });
    expect(removes()).toEqual([]);
    expect(storageFake.get(BUCKET, f.key)).toBeDefined();
    const after = await row(f.id);
    expect(after.archivedAt).toBeInstanceOf(Date);
    expect(after.archivedByUserId).toBe(m.actors.author.userId);
    expect(after.storageKey).toBe(f.key);
    expect(await audits(f.id, "patientFile.archive")).toHaveLength(1);
  });

  // ── [ARC-FILE2] compartido ──────────────────────────────────────────────────────────────────────────────────────

  it.fails("[ARC-FILE2] uno compartido se archiva: el grant queda vivo, el destinatario deja de verlo y lo vuelve a ver al restaurar", async () => {
    const f = await file("author", { shareWith: "recordGrantee" });
    await m.asActor("recordGrantee");
    expect(await listedIds()).toContain(f.id);

    await m.asActor("author");
    const r = await archivePatientFile(f.id);
    expect(r.ok).toBe(true);
    expect(await db.clinicalAccessGrant.count({ where: { fileId: f.id, revokedAt: null } })).toBe(1);

    await m.asActor("recordGrantee");
    expect(await listedIds()).not.toContain(f.id);
    expect(await getDownloadUrl(f.id)).toEqual({ ok: false, error: FILE_NOT_FOUND });

    await m.asActor("author");
    expect((await restoreArchived({ kind: "patientFile", id: f.id })).ok).toBe(true);
    await m.asActor("recordGrantee");
    expect(await listedIds()).toContain(f.id);
  });

  // ── [ARC-FILE3] descarga ────────────────────────────────────────────────────────────────────────────────────────

  it.fails("[ARC-FILE3] descargar un archivado → «Archivo no encontrado.», sin firmar ni auditar la descarga", async () => {
    const f = await file("author", { archived: true });
    await m.asActor("author");
    storageFake.calls = [];
    const secBefore = await db.userSecurityEvent.count({ where: { userId: m.actors.author.userId } });
    expect(await getDownloadUrl(f.id)).toEqual({ ok: false, error: FILE_NOT_FOUND });
    expect(storageFake.calls.filter((c) => c.op === "createSignedUrl")).toEqual([]);
    expect(await db.userSecurityEvent.count({ where: { userId: m.actors.author.userId } })).toBe(secBefore);
    // Y el objeto sigue en el bucket (C-ARC9): restaurar lo vuelve descargable.
    expect(storageFake.get(BUCKET, f.key)).toBeDefined();
    expect((await restoreArchived({ kind: "patientFile", id: f.id })).ok).toBe(true);
    expect((await getDownloadUrl(f.id)).ok).toBe(true);
  });

  // ── [ARC-FILE4] [ARC-FILE5] permisos ────────────────────────────────────────────────────────────────────────────

  it.fails("[ARC-FILE4] archiva el autor o el custodio del que se fue; el Titular no (ni lo ve en Archivados)", async () => {
    const own = await file("author");
    const departed = await file("departed");

    await m.asActor("owner");
    expect((await archivePatientFile(own.id)).ok).toBe(false);
    expect((await row(own.id)).archivedAt).toBeNull();

    await m.asActor("custodian");
    expect(await archivePatientFile(departed.id)).toMatchObject({ ok: true, data: { kind: "patientFile", id: departed.id } });
    expect(idsOf(await listArchived({ kind: "patientFile" }))).toContain(departed.id);

    await m.asActor("owner");
    expect(idsOf(await listArchived({ kind: "patientFile" }))).not.toContain(departed.id);
    expect((await restoreArchived({ kind: "patientFile", id: departed.id })).ok).toBe(false);
    expect((await row(departed.id)).archivedAt).toBeInstanceOf(Date);
  });

  it.fails("[ARC-FILE5] el destinatario de un grant FILE lo ve pero no lo archiva", async () => {
    const f = await file("author", { shareWith: "recordGrantee" });
    await m.asActor("recordGrantee");
    const r = await archivePatientFile(f.id);
    expect(r.ok).toBe(false);
    expect((await row(f.id)).archivedAt).toBeNull();
    // Y la versión vieja sigue sin borrarlo (el gate es el mismo).
    expect(await db.patientFile.count({ where: { id: f.id } })).toBe(1);
  });

  // ── [ARC-FILE6] [ARC-FILE7] lectores y restaurar ────────────────────────────────────────────────────────────────

  it.fails("[ARC-FILE6] la lista del perfil no trae archivados; Archivados sí (al autor)", async () => {
    const live = await file("author");
    const arch = await file("author", { archived: true });
    await m.asActor("author");
    const ids = await listedIds();
    expect(ids).toContain(live.id);
    expect(ids).not.toContain(arch.id);
    const archived = idsOf(await listArchived({ kind: "patientFile" }));
    expect(archived).toContain(arch.id);
    expect(archived).not.toContain(live.id);
  });

  it.fails("[ARC-FILE7] restaurar limpia archivedAt y archivedByUserId; quien no es autor ni custodio no restaura", async () => {
    const f = await file("author", { archived: true });
    for (const who of ["owner", "secretary", "recordGrantee", "coOwner"] as const) {
      await m.asActor(who);
      expect((await restoreArchived({ kind: "patientFile", id: f.id })).ok, who).toBe(false);
    }
    expect((await row(f.id)).archivedAt).toBeInstanceOf(Date);
    await m.asActor("author");
    expect((await restoreArchived({ kind: "patientFile", id: f.id })).ok).toBe(true);
    expect(await row(f.id)).toMatchObject({ archivedAt: null, archivedByUserId: null });
    expect(await audits(f.id, "patientFile.restore")).toHaveLength(1);
  });

  // ── [ARC-FILE8] compartir un archivado ──────────────────────────────────────────────────────────────────────────

  it.fails("[ARC-FILE8] no se comparte un archivado (grant FILE nuevo → rechazo, sin fila)", async () => {
    const f = await file("author", { archived: true });
    await m.asActor("author");
    const r = await shareClinicalRecord({ kind: "FILE", recordId: f.id, granteePractitionerIds: [m.pid("recordGrantee")] });
    expect(r.ok).toBe(false);
    expect(await db.clinicalAccessGrant.count({ where: { fileId: f.id } })).toBe(0);
  });

  // ── [ARC-FILE9] export ──────────────────────────────────────────────────────────────────────────────────────────

  it.fails("[ARC-FILE9] el export completo incluye archivedAt (y las columnas nuevas de M34) en la allowlist", () => {
    const F = EXPORT_FIELDS as unknown as Record<string, readonly string[]>;
    const want: Record<string, string[]> = {
      patientFiles: ["archivedAt", "archivedByUserId"],
      bookings: ["archivedAt", "archivedByUserId"],
      services: ["archivedAt", "archivedByUserId"],
      insurers: ["archivedAt", "archivedByUserId"],
      customConditions: ["archivedAt", "archivedByUserId"],
      scheduleExceptions: ["archivedAt", "archivedByUserId"],
      team: ["archivedAt", "archivedByUserId"],
      patients: ["archivedAt", "archivedByUserId", "portalUnlinkedUserId", "portalUnlinkedAt"],
      planTemplates: ["archivedAt", "archivedByUserId"],
      tenantDiagnoses: ["archivedAt", "archivedByUserId"],
      customExercises: ["archivedAt", "archivedByUserId"],
      timeBlocks: ["deletedAt", "deletedByUserId"],
    };
    const missing = Object.entries(want).flatMap(([t, cols]) => cols.filter((c) => !(F[t] ?? []).includes(c)).map((c) => `${t}.${c}`));
    expect(missing).toEqual([]);
  });

  // ── [ARC-FILE10] audit y el delete viejo ────────────────────────────────────────────────────────────────────────

  it.fails("[ARC-FILE10] audit sin el nombre del archivo; `deletePatientFile` (deprecado) archiva sin tocar Storage", async () => {
    const f = await file("author");
    await m.asActor("author");
    expect((await archivePatientFile(f.id)).ok).toBe(true);
    for (const a of await audits(f.id)) expect(JSON.stringify(a.payload ?? {})).not.toContain(f.name);

    const old = await file("author");
    storageFake.calls = [];
    expect((await deletePatientFile(old.id)).ok).toBe(true);
    expect(removes()).toEqual([]);
    expect(storageFake.get(BUCKET, old.key)).toBeDefined();
    expect((await row(old.id)).archivedAt).toBeInstanceOf(Date);
    expect(await audits(old.id, "patientFile.delete")).toHaveLength(0);
  });
});
