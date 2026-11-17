/**
 * BC2 · HC por registro (M32, ADR-046) · R-FILE (W2). Archivos del paciente por registro: lecturas R17-R20 e I9 de
 * bc-design-hcr §0.1, con la matriz de 15 actores (`tests/integration/hcr-matrix-harness.ts`). Corre en `test:integration`
 * (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y `:service`.
 *
 * Se llaman las actions REALES de `lib/files.ts`; solo se mockean la sesión/cookie (harness), la red de Storage
 * (`tests/helpers/storage-fake.ts`, C14) y el contador de sentencias (que no reemplaza nada, solo escucha).
 *
 *   [HCR-R-FILE1]  R17 listPatientFiles: cada actor ve exactamente los archivos que la matriz dice (⛔ = el centinela no está
 *                  en `JSON.stringify` de la respuesta; ✅ = sí está). `canDelete` = autor o custodio, nunca por un grant.
 *   [HCR-R-FILE1b] Con la ampliación por turno APAGADA (como hoy en prod hasta el cierre de W2) tampoco hay fugas.
 *   [HCR-R-FILE2]  R18 getDownloadUrl: link + audit de descarga solo para lo visible; lo demás = «no encontrado», sin
 *                  firmar ni auditar, sin centinela.
 *   [HCR-R-FILE3]  R20 uploadPatientFile: sube quien escribe HC PROPIA (C-HCR1) y el autor es SU profesional; Secretaria,
 *                  Facturación, Titular sin agenda, soporte y quien no tiene datos `full` no suben (C-HCR10). Lo que sube
 *                  el Titular no lo ve el autor y viceversa (decisión 7, estricto).
 *   [HCR-R-FILE4]  R20 subida firmada (request + confirm): autor = profesional de quien confirma; la Secretaria no firma.
 *   [HCR-R-FILE5]  R19 deletePatientFile: archiva (BC4) el autor o su custodio; compartido también (D-ARC-5); nunca toca
 *                  Storage; un grant solo deja leer.
 *   [HCR-R-FILE6]  C-HCR3: la lista suma UNA sentencia por request (el scope), no una por archivo; un no lector, 0.
 */
import { vi, describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

vi.mock("@/lib/supabase/admin", async () => {
  const { storageFake: fake } = await import("@/tests/helpers/storage-fake");
  return { getSupabaseAdminClient: () => fake.client() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { displayMemberName } from "@/lib/display-name";
import { archivePatientFile, getDownloadUrl, listPatientFiles, uploadPatientFile } from "@/lib/files";
import { getActor } from "@/lib/session";
import { runWithRls } from "@/lib/rls";
import { patientAccessFor, __setHcrBookingDataAccessForTests } from "@/lib/visibility";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { measure } from "@/tests/helpers/query-counter";
import { storageFake } from "@/tests/helpers/storage-fake";
import { ownerClient, sweepOrphanTestTenants, uniqueSuffix } from "@/tests/helpers/tenant-factory";
import {
  HCR_ACTORS,
  createHcrMatrix,
  hcrExpectVisible,
  hcrLeaked,
  hcrMissing,
  hcrSentinel,
  hcrSentinelsIn,
  type HcrActor,
  type HcrMatrix,
  type HcrRecord,
} from "@/tests/integration/hcr-matrix-harness";

const RUN = process.env.INTEGRATION === "1";
const BUCKET = "patient-files";
const FILE_RECORDS = ["file-author", "fileb-author", "file-departed"] as const satisfies readonly HcrRecord[];

const NO_ACCESS = "No tenés acceso completo a este paciente.";
const FILE_NOT_FOUND = "Archivo no encontrado.";
const NOT_FILE_AUTHOR = "Solo puede archivar este archivo el profesional que lo cargó.";

/**
 * Quién escribe HC PROPIA sobre el paciente de la matriz con la ampliación por turno prendida (C-HCR1: datos `full` +
 * profesional): Titular y co-titular que atienden, «todo el consultorio», el a cargo, los que tienen un turno (autor,
 * bookingOnly) y los que tienen un grant vivo (recordGrantee, shortcut, custodian, planTeam). El suplente no tiene turno
 * ni grant (las sesiones no son turnos) → básico.
 */
const UPLOADERS: readonly HcrActor[] = [
  "author",
  "recordGrantee",
  "shortcut",
  "bookingOnly",
  "assigned",
  "owner",
  "coOwner",
  "sharedView",
  "custodian",
  "planTeam",
];

const enc = (s: string) => new TextEncoder().encode(s);
const pdfBytes = (n = 2048) => {
  const b = new Uint8Array(n).fill(0x20);
  b.set(enc("%PDF-1.7\n"));
  return b;
};
function pdfForm(name: string) {
  const fd = new FormData();
  fd.set("file", new File([pdfBytes(64)], name, { type: "application/pdf" }));
  fd.set("category", "REPORT");
  return fd;
}

describe.skipIf(!RUN)("BC2 R-FILE · archivos por registro (R17-R20, I9) con la matriz de 15 actores", () => {
  let db: PrismaClient;
  let m: HcrMatrix;
  /** Clave real de Storage de cada archivo de la matriz (los del harness nacen `stub:`). */
  const keyOf = new Map<string, string>();

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    m = await createHcrMatrix(db);
    storageFake.installFetch();
    // Los archivos del harness nacen `stub:` (sin link). Se les da una clave real y su objeto en el Storage falso para
    // que `getDownloadUrl` llegue a firmar: así el ⛔ prueba el resolver y no «Storage no configurado».
    for (const r of FILE_RECORDS) {
      const id = m.records[r].id;
      const key = `${m.tenantId}/${m.patientId}/${id}.pdf`;
      await db.patientFile.update({ where: { id }, data: { storageKey: key } });
      keyOf.set(id, key);
    }
  });

  afterAll(async () => {
    __setHcrBookingDataAccessForTests(null);
    storageFake.uninstallFetch();
    storageFake.reset();
    await m?.cleanup();
    await db?.$disconnect();
  });

  afterEach(() => {
    __rateLimitInternals.reset();
  });

  /** Objetos del Storage falso de los archivos de la matriz (se rehacen antes de cada caso que firma o borra). */
  function seedStorage() {
    storageFake.reset();
    for (const key of keyOf.values()) storageFake.put(BUCKET, key, pdfBytes(), "application/pdf");
  }

  // ── [HCR-R-FILE1] R17 listPatientFiles ─────────────────────────────────────────────────────────────────────────────
  describe("[HCR-R-FILE1] R17 listPatientFiles = la matriz (ampliación por turno prendida, como al cerrar W2)", () => {
    beforeAll(() => __setHcrBookingDataAccessForTests(true));
    afterAll(() => __setHcrBookingDataAccessForTests(null));

    it.each(HCR_ACTORS)("[HCR-R-FILE1] %s: sin fugas y sin faltantes", async (a) => {
      await m.asActor(a);
      const res = await listPatientFiles(m.patientId);
      expect(hcrLeaked(a, res)).toEqual([]);
      expect(hcrMissing(a, res, FILE_RECORDS)).toEqual([]);
      // Solo vuelven archivos de la matriz que el actor ve (nada de otro paciente ni de otro autor).
      const seen = new Set(res.map((f) => f.id));
      for (const r of FILE_RECORDS) expect(seen.has(m.records[r].id), `${a} / ${r}`).toBe(hcrExpectVisible(a, r));
    });

    it("[HCR-R-FILE1] canDelete: el autor sobre lo suyo y el custodio sobre lo del que se fue; con un grant solo se lee", async () => {
      const canDelete = async (a: HcrActor) => {
        await m.asActor(a);
        return Object.fromEntries((await listPatientFiles(m.patientId)).map((f) => [f.id, f.canDelete]));
      };
      const F1 = m.records["file-author"].id;
      const F2 = m.records["fileb-author"].id;
      const FD = m.records["file-departed"].id;
      expect(await canDelete("author")).toEqual({ [F1]: true, [F2]: true });
      expect(await canDelete("shortcut")).toEqual({ [F1]: false, [F2]: false });
      expect(await canDelete("recordGrantee")).toEqual({ [F1]: false });
      expect(await canDelete("custodian")).toEqual({ [FD]: true });
    });

    it("[HCR-R-FILE1c] INT-W3 (handoff U-FILE 1): autor, «Cargado por…», `mine` y `shared` (vivo o revocado) en la misma sentencia", async () => {
      const F1 = m.records["file-author"].id; // compartido (FILE vivo) con recordGrantee
      const F2 = m.records["fileb-author"].id; // sin grant
      const authorUser = await db.userProfile.findUniqueOrThrow({ where: { id: m.actors.author.userId }, select: { fullName: true } });
      const pick = (rows: Awaited<ReturnType<typeof listPatientFiles>>) =>
        Object.fromEntries(rows.map((f) => [f.id, { a: f.authorPractitionerId, n: f.authorName, mine: f.mine, shared: f.shared }]));
      await m.asActor("author");
      const mineRows = await listPatientFiles(m.patientId);
      expect(pick(mineRows)).toEqual({
        [F1]: { a: m.pid("author"), n: displayMemberName(authorUser.fullName), mine: true, shared: true },
        [F2]: { a: m.pid("author"), n: displayMemberName(authorUser.fullName), mine: true, shared: false },
      });
      // Quien lo ve por un grant: el nombre del autor (profesional, no PHI), `mine` false; nada de otros archivos.
      await m.asActor("recordGrantee");
      const shared = await listPatientFiles(m.patientId);
      expect(pick(shared)).toEqual({ [F1]: { a: m.pid("author"), n: displayMemberName(authorUser.fullName), mine: false, shared: true } });
      expect(hcrLeaked("recordGrantee", shared)).toEqual([]);
      // Un grant solo REVOCADO cuenta igual (la FK RESTRICT frena el borrado: D-HCR-7).
      const id = randomUUID();
      await db.patientFile.create({
        data: {
          id,
          tenantId: m.tenantId,
          patientId: m.patientId,
          uploaderId: m.actors.author.userId,
          authorPractitionerId: m.pid("author"),
          name: "hcr-revoked-only.pdf",
          mime: "application/pdf",
          sizeBytes: 10,
          storageKey: `stub:${uniqueSuffix()}`,
        },
      });
      const g = await db.clinicalAccessGrant.create({
        data: {
          tenantId: m.tenantId,
          patientId: m.patientId,
          scope: "FILE",
          authorPractitionerId: m.pid("author"),
          granteePractitionerId: m.pid("recordGrantee"),
          fileId: id,
          source: "MANUAL",
          createdByUserId: m.actors.author.userId,
        },
        select: { id: true },
      });
      await db.$executeRaw`UPDATE "ClinicalAccessGrant"
        SET "revokedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt"), "revokedByUserId" = ${m.actors.author.userId}, "revokeReason" = 'MANUAL'
        WHERE id = ${g.id}`;
      await m.asActor("author");
      const after = (await listPatientFiles(m.patientId)).find((f) => f.id === id);
      expect(after).toMatchObject({ mine: true, shared: true, canDelete: true });
      // El que lo tenía revocado ya no lo ve.
      await m.asActor("recordGrantee");
      expect((await listPatientFiles(m.patientId)).some((f) => f.id === id)).toBe(false);
    });
  });

  describe("[HCR-R-FILE1b] R17 con la ampliación por turno APAGADA (estado de prod hasta el cierre de W2)", () => {
    beforeAll(() => __setHcrBookingDataAccessForTests(false));
    afterAll(() => __setHcrBookingDataAccessForTests(null));

    it.each(HCR_ACTORS)("[HCR-R-FILE1b] %s: ninguna fuga", async (a) => {
      await m.asActor(a);
      const res = await listPatientFiles(m.patientId);
      expect(hcrLeaked(a, res)).toEqual([]);
    });
  });

  // ── [HCR-R-FILE2] R18 getDownloadUrl ───────────────────────────────────────────────────────────────────────────────
  describe("[HCR-R-FILE2] R18 getDownloadUrl", () => {
    beforeAll(() => __setHcrBookingDataAccessForTests(true));
    afterAll(() => __setHcrBookingDataAccessForTests(null));

    it.each(HCR_ACTORS)("[HCR-R-FILE2] %s: link y audit solo para lo visible", async (a) => {
      for (const r of FILE_RECORDS) {
        seedStorage();
        const id = m.records[r].id;
        const auditsBefore = await db.auditEvent.count({ where: { action: "patientFile.download", entityId: id } });
        await m.asActor(a);
        const res = await getDownloadUrl(id);
        const audits = (await db.auditEvent.count({ where: { action: "patientFile.download", entityId: id } })) - auditsBefore;
        // La respuesta nunca lleva el nombre ni la descripción (centinelas), se vea o no.
        expect(hcrSentinelsIn(res), `${a} / ${r}`).toEqual([]);
        if (hcrExpectVisible(a, r)) {
          expect(res, `${a} / ${r}`).toEqual({ ok: true, data: { url: expect.stringContaining(encodeURIComponent(keyOf.get(id)!)) } });
          expect(audits, `${a} / ${r}`).toBe(1);
        } else {
          expect(res.ok, `${a} / ${r}`).toBe(false);
          // Sin datos `full` = el mensaje de siempre; con datos pero sin el registro = «no encontrado» (no confirma que existe).
          if (!res.ok) expect([FILE_NOT_FOUND, NO_ACCESS], `${a} / ${r}`).toContain(res.error);
          expect(storageFake.calls.filter((c) => c.op === "sign"), `${a} / ${r}`).toEqual([]);
          expect(audits, `${a} / ${r}`).toBe(0);
        }
      }
    });

    it("[HCR-R-FILE2] el Titular que atiende y el a cargo (datos `full`) reciben «no encontrado» por un archivo ajeno", async () => {
      for (const a of ["owner", "assigned", "coOwner", "sharedView"] as const) {
        await m.asActor(a);
        expect(await getDownloadUrl(m.records["fileb-author"].id), a).toEqual({ ok: false, error: FILE_NOT_FOUND });
      }
    });
  });

  // ── [HCR-R-FILE3] R20 uploadPatientFile ────────────────────────────────────────────────────────────────────────────
  describe("[HCR-R-FILE3] R20 uploadPatientFile: autor = el profesional que sube", () => {
    beforeAll(() => __setHcrBookingDataAccessForTests(true));
    afterAll(() => __setHcrBookingDataAccessForTests(null));
    const tag = uniqueSuffix();
    const nameOf = (a: HcrActor) => `hcr-up-${tag}-${a}.pdf`;

    it.each(HCR_ACTORS)("[HCR-R-FILE3] %s", async (a) => {
      storageFake.reset();
      await m.asActor(a);
      const res = await uploadPatientFile(m.patientId, pdfForm(nameOf(a)));
      const row = await db.patientFile.findFirst({
        where: { tenantId: m.tenantId, patientId: m.patientId, name: nameOf(a) },
        select: { authorPractitionerId: true, uploaderId: true },
      });
      if (UPLOADERS.includes(a)) {
        expect(res, a).toMatchObject({ ok: true });
        expect(row, a).toEqual({ authorPractitionerId: m.pid(a), uploaderId: m.actors[a].userId });
      } else {
        expect(res.ok, a).toBe(false);
        expect(row, a).toBeNull();
        expect(storageFake.calls, a).toEqual([]);
      }
      if (a === "secretary" || a === "billing" || a === "ownerNoAgenda" || a === "substitute") {
        expect(res, a).toEqual({ ok: false, error: NO_ACCESS });
      }
    });

    it("[HCR-R-FILE3] estricto: el autor no ve lo que subió el Titular y el Titular no ve lo del autor", async () => {
      await m.asActor("author");
      const mine = (await listPatientFiles(m.patientId)).map((f) => f.name);
      expect(mine).toContain(nameOf("author"));
      expect(mine).not.toContain(nameOf("owner"));
      await m.asActor("owner");
      const owners = (await listPatientFiles(m.patientId)).map((f) => f.name);
      expect(owners).toContain(nameOf("owner"));
      expect(owners).not.toContain(nameOf("author"));
      expect(hcrSentinelsIn(owners)).toEqual([]);
      // El atajo (AUTHOR autor→shortcut) cubre también lo que el autor sube DESPUÉS (decisión 8: «lo cargado y lo que venga»).
      await m.asActor("shortcut");
      expect((await listPatientFiles(m.patientId)).map((f) => f.name)).toContain(nameOf("author"));
    });
  });

  // ── [HCR-R-FILE4] R20 subida firmada ───────────────────────────────────────────────────────────────────────────────
  describe("[HCR-R-FILE4] R20 subida firmada (request + confirm)", () => {
    beforeAll(() => __setHcrBookingDataAccessForTests(true));
    afterAll(() => __setHcrBookingDataAccessForTests(null));

    it("[HCR-R-FILE4] el autor confirma → la fila nace con SU profesional como autor", async () => {
      storageFake.reset();
      const { requestPatientFileUpload, confirmPatientFileUpload } = await import("@/lib/files");
      await m.asActor("assigned");
      const t = await requestPatientFileUpload({ patientId: m.patientId, fileName: "rm-firmada.pdf", mime: "application/pdf", sizeBytes: 4096, category: "REPORT" });
      if (!t.ok || t.data.mode !== "signed") throw new Error(`ticket inesperado: ${JSON.stringify(t)}`);
      storageFake.clientPut(t.data.uploadUrl, pdfBytes(4096), "application/pdf");
      await m.asActor("assigned");
      const r = await confirmPatientFileUpload({ confirmToken: t.data.confirmToken });
      expect(r).toMatchObject({ ok: true, data: { replayed: false } });
      const id = (r as { data: { id: string } }).data.id;
      const row = await db.patientFile.findUniqueOrThrow({ where: { id }, select: { authorPractitionerId: true, uploaderId: true } });
      expect(row).toEqual({ authorPractitionerId: m.pid("assigned"), uploaderId: m.actors.assigned.userId });
      // El a cargo lo ve (es suyo); el autor de la matriz no (estricto).
      expect((await listPatientFiles(m.patientId)).map((f) => f.id)).toContain(id);
      await m.asActor("author");
      expect((await listPatientFiles(m.patientId)).map((f) => f.id)).not.toContain(id);
    });

    it("[HCR-R-FILE4] Secretaria, Facturación y Titular sin agenda no firman ni tocan Storage", async () => {
      const { requestPatientFileUpload } = await import("@/lib/files");
      for (const a of ["secretary", "billing", "ownerNoAgenda"] as const) {
        storageFake.reset();
        await m.asActor(a);
        const t = await requestPatientFileUpload({ patientId: m.patientId, fileName: "colado.pdf", mime: "application/pdf", sizeBytes: 4096 });
        expect(t, a).toEqual({ ok: false, error: NO_ACCESS });
        expect(storageFake.calls, a).toEqual([]);
      }
    });
  });

  // ── [HCR-R-FILE5] R19 deletePatientFile ────────────────────────────────────────────────────────────────────────────
  describe("[HCR-R-FILE5] R19 deletePatientFile: autor o custodio; compartido → D-HCR-7", () => {
    beforeAll(() => __setHcrBookingDataAccessForTests(true));
    afterAll(() => __setHcrBookingDataAccessForTests(null));

    /** Archivo propio del caso (no se consumen los de la matriz), con su objeto en el Storage falso. */
    async function ownFile(author: { userId: string; practitionerId: string }, label: string) {
      const id = `hcrdel${uniqueSuffix().replace(/[^a-z0-9]/gi, "")}`;
      const key = `${m.tenantId}/${m.patientId}/${id}.pdf`;
      const sentinel = `HCR-SENTINEL-filedel-${label}`;
      await db.patientFile.create({
        data: {
          id,
          tenantId: m.tenantId,
          patientId: m.patientId,
          uploaderId: author.userId,
          authorPractitionerId: author.practitionerId,
          name: `${sentinel}.pdf`,
          description: sentinel,
          mime: "application/pdf",
          sizeBytes: 2048,
          storageKey: key,
          category: "REPORT",
        },
      });
      storageFake.put(BUCKET, key, pdfBytes(), "application/pdf");
      return { id, key, sentinel };
    }
    async function fileGrant(fileId: string, revoke: boolean) {
      const g = await db.clinicalAccessGrant.create({
        data: {
          tenantId: m.tenantId,
          patientId: m.patientId,
          scope: "FILE",
          authorPractitionerId: m.pid("author"),
          granteePractitionerId: m.pid("recordGrantee"),
          fileId,
          source: "MANUAL",
          createdByUserId: m.actors.author.userId,
        },
        select: { id: true },
      });
      if (revoke) {
        await db.$executeRaw`UPDATE "ClinicalAccessGrant"
          SET "revokedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt"), "revokedByUserId" = ${m.actors.author.userId}, "revokeReason" = 'MANUAL'
          WHERE id = ${g.id}`;
      }
    }
    const rowCount = (id: string) => db.patientFile.count({ where: { id } });
    // BC4 (C-ARC6): «borrar» archiva; la fila queda y lo que se mira es si sigue VIVA.
    const liveCount = (id: string) => db.patientFile.count({ where: { id, archivedAt: null } });
    const archivedAt = async (id: string) => (await db.patientFile.findUniqueOrThrow({ where: { id } })).archivedAt;
    const removes = () => storageFake.calls.filter((c) => c.op === "remove");

    it("[HCR-R-FILE5] nadie más que el autor archiva su archivo; un grant solo deja leer; la respuesta no lleva el nombre", async () => {
      storageFake.reset();
      const own = await ownFile(m.actors.author as { userId: string; practitionerId: string }, "author");
      for (const a of HCR_ACTORS.filter((x) => x !== "author")) {
        await m.asActor(a);
        const res = await archivePatientFile(own.id);
        expect(res.ok, a).toBe(false);
        expect(JSON.stringify(res), a).not.toContain(own.sentinel);
        if (a === "shortcut") expect(res, a).toEqual({ ok: false, error: NOT_FILE_AUTHOR }); // lo ve por el atajo, no lo borra
        if (a === "owner" || a === "assigned" || a === "custodian" || a === "recordGrantee") {
          expect(res, a).toEqual({ ok: false, error: FILE_NOT_FOUND }); // datos `full`, pero el archivo no es suyo ni compartido
        }
        expect(await liveCount(own.id), a).toBe(1);
        expect(removes(), a).toEqual([]);
      }
      // ✅ El autor lo archiva (BC4): la fila queda con archivedAt, Storage intacto, audit patientFile.archive en la tx.
      await m.asActor("author");
      expect(await archivePatientFile(own.id)).toMatchObject({ ok: true });
      expect(await rowCount(own.id)).toBe(1);
      expect(await archivedAt(own.id)).toBeInstanceOf(Date);
      expect(removes()).toEqual([]);
      expect(storageFake.get(BUCKET, own.key)).toBeDefined();
      expect(await db.auditEvent.count({ where: { action: "patientFile.delete", entityId: own.id } })).toBe(0);
      expect(await db.auditEvent.count({ where: { action: "patientFile.archive", entityId: own.id } })).toBe(1);
    });

    it("[HCR-R-FILE5] D-ARC-5: compartido (grant vivo o revocado) SE archiva sin tocar Storage; el destinatario no", async () => {
      storageFake.reset();
      const live = await ownFile(m.actors.author as { userId: string; practitionerId: string }, "shared");
      const revoked = await ownFile(m.actors.author as { userId: string; practitionerId: string }, "revoked");
      await fileGrant(live.id, false);
      await fileGrant(revoked.id, true);
      // El destinatario lo ve por el grant, pero no lo borra.
      await m.asActor("recordGrantee");
      expect(await archivePatientFile(live.id)).toEqual({ ok: false, error: NOT_FILE_AUTHOR });
      // El grant revocado ya no lo deja ver.
      expect(await archivePatientFile(revoked.id)).toEqual({ ok: false, error: FILE_NOT_FOUND });
      await m.asActor("author");
      for (const f of [live, revoked]) {
        expect(await archivePatientFile(f.id), f.sentinel).toMatchObject({ ok: true });
        expect(await rowCount(f.id), f.sentinel).toBe(1);
        expect(await archivedAt(f.id), f.sentinel).toBeInstanceOf(Date);
        expect(storageFake.get(BUCKET, f.key), f.sentinel).toBeDefined();
      }
      expect(removes()).toEqual([]);
      expect(await db.auditEvent.count({ where: { action: "patientFile.delete", entityId: { in: [live.id, revoked.id] } } })).toBe(0);
      expect(await db.auditEvent.count({ where: { action: "patientFile.archive", entityId: { in: [live.id, revoked.id] } } })).toBe(2);
    });

    it("[HCR-R-FILE5] el custodio archiva lo del profesional que se fue; el autor, el Titular y el a cargo no lo ven", async () => {
      storageFake.reset();
      const dep = await ownFile(m.departed, "departed");
      for (const a of ["author", "owner", "assigned", "coOwner", "shortcut"] as const) {
        await m.asActor(a);
        expect(await archivePatientFile(dep.id), a).toEqual({ ok: false, error: FILE_NOT_FOUND });
      }
      expect(removes()).toEqual([]);
      await m.asActor("custodian");
      expect(await archivePatientFile(dep.id)).toMatchObject({ ok: true });
      expect(await rowCount(dep.id)).toBe(1);
      expect(await archivedAt(dep.id)).toBeInstanceOf(Date);
      expect(removes()).toEqual([]);
    });
  });

  // ── [HCR-R-FILE6] C-HCR3: presupuesto de sentencias ───────────────────────────────────────────────────────────────
  describe("[HCR-R-FILE6] C-HCR3: ≤ 1 sentencia extra por request en la lista", () => {
    beforeAll(() => __setHcrBookingDataAccessForTests(true));
    afterAll(() => __setHcrBookingDataAccessForTests(null));

    /** Lo que la lista hacía antes de BC2: actor + gate de datos + 1 findMany. */
    async function baseline() {
      const actor = await getActor();
      await runWithRls(actor.tenantId, async (tx) => {
        await patientAccessFor(actor, m.patientId, tx);
        await tx.patientFile.findMany({ where: { patientId: m.patientId, tenantId: actor.tenantId } });
      });
    }

    it("[HCR-R-FILE6] el autor: lista = antes + 1 (el scope), constante en la cantidad de archivos", async () => {
      await m.asActor("author");
      await listPatientFiles(m.patientId); // calienta lo que se cachee por proceso
      await baseline();
      const before = (await measure(baseline)).m;
      const list = (await measure(() => listPatientFiles(m.patientId))).m;
      expect(list.statements - before.statements).toBe(1);
      // Con más archivos visibles, mismas sentencias (nada por fila).
      const extra = await Promise.all(
        [1, 2, 3].map((i) =>
          db.patientFile.create({
            data: {
              tenantId: m.tenantId,
              patientId: m.patientId,
              uploaderId: m.actors.author.userId,
              authorPractitionerId: m.pid("author"),
              name: `hcr-budget-${i}.pdf`,
              mime: "application/pdf",
              sizeBytes: 10,
              storageKey: `stub:${uniqueSuffix()}`,
            },
            select: { id: true },
          })
        )
      );
      const more = (await measure(() => listPatientFiles(m.patientId))).m;
      expect(more.statements).toBe(list.statements);
      // C-GD5 (CF6a M36): PatientFile ya no se borra en duro ("PatientFile_no_hard_delete", P0001 también al owner). Los 3
      // extra se ARCHIVAN (salen de la lista igual que antes; la limpieza del tenant los lleva con la cascada de Patient). No
      // se deshabilita el trigger ni se usa el modo réplica: lo que se prueba acá es el presupuesto de la lista.
      await db.patientFile.updateMany({
        where: { id: { in: extra.map((e) => e.id) }, tenantId: m.tenantId },
        data: { archivedAt: new Date(), archivedByUserId: m.actors.author.userId },
      });
    });

    it("[HCR-R-FILE6] la Secretaria (no lee HC): ni scope ni archivos (lista vacía por el gate de datos)", async () => {
      await m.asActor("secretary");
      const gateOnly = async () => {
        const actor = await getActor();
        await runWithRls(actor.tenantId, (tx) => patientAccessFor(actor, m.patientId, tx));
      };
      await gateOnly();
      const gate = (await measure(gateOnly)).m;
      const list = (await measure(() => listPatientFiles(m.patientId))).m;
      expect(await listPatientFiles(m.patientId)).toEqual([]);
      expect(list.statements).toBe(gate.statements); // nunca el scope ni el findMany
    });
  });

  it("[HCR-R-FILE] los centinelas de los archivos de la matriz son únicos y están en nombre y descripción", async () => {
    for (const r of FILE_RECORDS) {
      const row = await db.patientFile.findUniqueOrThrow({ where: { id: m.records[r].id }, select: { name: true, description: true } });
      expect(row.name).toContain(hcrSentinel(r));
      expect(row.description).toBe(hcrSentinel(r));
    }
  });
});
