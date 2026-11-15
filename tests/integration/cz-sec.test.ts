/**
 * CZ-SEC (cierre del Bloque C, §35.4 nota (b)) · seguridad: soporte en solo lectura, audit de descarga sin el nombre del
 * archivo y la Actividad sin las impresiones/descargas de la HC de otros.
 *
 *   [CZ-SEC1] Decisión 11 del 15-nov («soporte en solo lectura en todo»; W3-REV-7 / INT-W2-H2 de BC4): `archiveMember`
 *             salió de `SUPPORT_WRITABLE_ACTIONS`. Soporte que intenta archivar a alguien del equipo recibe el copy de
 *             solo lectura y NO escribe nada (la membresía queda igual, sin audit). Antes archivaba, y su [Deshacer]
 *             rebotaba porque `restoreArchived` no está abierto para soporte.
 *   [CZ-SEC2] HCR-R-FILE-H3 / ARC-FILE-H2: el audit `patientFile.download` (evento de seguridad, lo lee la Actividad en
 *             crudo) llevaba `name`, y el nombre de un estudio puede ser PHI («RMN rodilla - VIH+.pdf»). Queda
 *             `{ patientId }`: el archivo ya está en `entityId`.
 *   [CZ-SEC3] HCR-ZF1-H2 (residual de ZA-3): `clinicalRecord.print` / `clinicalRecord.download` (entity Patient,
 *             `{ count }` = cuántas fichas veía QUIEN imprimió) se muestran en la Actividad solo a quien lo hizo: a otro
 *             profesional le revelaba cuánta HC ajena hay.
 *
 * Símbolos REALES contra Postgres; corre en `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y
 * `:service`. Se mockea solo lo externo: la sesión (integration-setup), la red de Storage (storage-fake) y el step-up de
 * Plataforma para ABRIR la sesión de soporte (lo prueba `two-factor.test.ts`; acá se mide lo que pasa adentro).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";

vi.mock("@/lib/supabase/admin", async () => {
  const { storageFake: fake } = await import("@/tests/helpers/storage-fake");
  return { getSupabaseAdminClient: () => fake.client() };
});

vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

import { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";
import { SUPPORT_READ_ONLY_MESSAGE } from "@/lib/tenant-access";
import { archiveMember } from "@/lib/invitations";
import { getDownloadUrl } from "@/lib/files";
import { getPatientActivity } from "@/lib/patients";
import { shareAuthorClinicalRecord } from "@/lib/clinical-grants";
import { startSupport } from "@/lib/platform-support";
import { SUPPORT_COOKIE } from "@/lib/support-session-internal";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { storageFake } from "@/tests/helpers/storage-fake";
import { asUser } from "@/tests/helpers/actor";
import {
  ownerClient,
  createEphemeralTenant,
  addPractitioner,
  addPatient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("CZ-SEC · soporte, audit de descarga y Actividad", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db, { plan: "PRO" });
  }, 60_000);

  afterAll(async () => {
    await A?.cleanup();
    await db?.$disconnect();
  });

  beforeEach(() => {
    __rateLimitInternals.reset();
  });

  describe("[CZ-SEC1] soporte no archiva miembros (solo lectura en todo lo archivable)", () => {
    let H: EphemeralTenant;
    let S: string;

    beforeAll(async () => {
      H = await createEphemeralTenant(db);
      S = H.userId;
      await db.userProfile.update({ where: { id: S }, data: { isPlatformAdmin: true } });
    });
    afterAll(async () => {
      cookies().delete(SUPPORT_COOKIE);
      if (db) await db.supportSession.deleteMany({ where: { superadminId: S } });
      await H?.cleanup();
    });
    afterEach(() => {
      cookies().delete(SUPPORT_COOKIE);
    });

    it("[CZ-SEC1] archiveMember como soporte → copy de solo lectura, la membresía intacta y sin audit", async () => {
      // Un profesional sin turnos ni pacientes: el Titular SÍ podría archivarlo (las guardas S13g no lo frenan), así que
      // el rechazo es por soporte y no por una guarda de negocio.
      const kine = await addPractitioner(db, A);
      const mem = await db.membership.findFirstOrThrow({ where: { tenantId: A.tenantId, userId: kine.userId } });

      cookies().delete(SUPPORT_COOKIE);
      await db.supportSession.updateMany({ where: { superadminId: S, endedAt: null }, data: { endedAt: new Date(), endedReason: "test" } });
      asUser(S);
      const started = await startSupport(A.tenantId, "El OWNER pidió ayuda con el equipo");
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true });

      const before = await db.membership.findUniqueOrThrow({ where: { id: mem.id } });
      const auditsBefore = await db.auditEvent.count({ where: { tenantId: A.tenantId } });

      const r = await archiveMember(mem.id);
      expect(r).toEqual({ ok: false, error: SUPPORT_READ_ONLY_MESSAGE });
      expect(await db.membership.findUniqueOrThrow({ where: { id: mem.id } })).toEqual(before);
      expect(await db.auditEvent.count({ where: { tenantId: A.tenantId } })).toBe(auditsBefore);

      // Control: el Titular (sin soporte) sí lo archiva con la misma action.
      cookies().delete(SUPPORT_COOKIE);
      asUser(A.userId);
      expect(await archiveMember(mem.id)).toMatchObject({ ok: true, data: { kind: "membership", id: mem.id } });
      expect((await db.membership.findUniqueOrThrow({ where: { id: mem.id } })).archivedAt).not.toBeNull();
    });
  });

  describe("[CZ-SEC2] audit de descarga sin el nombre del archivo", () => {
    const BUCKET = "patient-files";
    const NAME = `CZ-SENTINEL-${uniqueSuffix()} RMN rodilla.pdf`;

    beforeAll(() => storageFake.installFetch());
    afterAll(() => {
      storageFake.uninstallFetch();
      storageFake.reset();
    });

    it("[CZ-SEC2] getDownloadUrl audita `patientFile.download` con `{ patientId }` y nada más", async () => {
      const patientId = await addPatient(db, A);
      const file = await db.patientFile.create({
        data: {
          tenantId: A.tenantId,
          patientId,
          uploaderId: A.userId,
          authorPractitionerId: A.practitionerId,
          name: NAME,
          mime: "application/pdf",
          sizeBytes: 4,
          storageKey: `${A.tenantId}/${patientId}/cz-sec2.pdf`,
        },
      });
      storageFake.reset();
      storageFake.put(BUCKET, file.storageKey, new Uint8Array([37, 80, 68, 70]), "application/pdf");

      asUser(A.userId);
      const r = await getDownloadUrl(file.id);
      expect(r.ok, JSON.stringify(r)).toBe(true);

      const ev = await db.auditEvent.findMany({ where: { tenantId: A.tenantId, action: "patientFile.download", entityId: file.id } });
      expect(ev).toHaveLength(1);
      expect(ev[0]).toMatchObject({ entity: "PatientFile", actorId: A.userId });
      expect(ev[0].payload).toEqual({ patientId });
      expect(JSON.stringify(ev[0].payload)).not.toContain("CZ-SENTINEL");
    });
  });

  describe("[CZ-SEC3] la Actividad muestra la impresión / descarga de la HC solo a quien la hizo", () => {
    it("[CZ-SEC3] clinicalRecord.print / download de otro profesional no aparecen; los míos sí", async () => {
      const patientId = await addPatient(db, A);
      const kine = await addPractitioner(db, A);
      // B ve los datos del paciente (`full`) por el atajo AUTHOR del Titular (camino real, no un insert): así la
      // Actividad le abre y lo único que se mide es el filtro de estos dos eventos.
      asUser(A.userId);
      expect(await shareAuthorClinicalRecord({ patientId, granteePractitionerIds: [kine.practitionerId] })).toMatchObject({ ok: true });

      // Los eventos como los escriben `clinical-notes-print-internal.ts` / `hc-export-internal.ts` (entity Patient,
      // conteo de lo que veía quien imprimió). Por la conexión owner: el canal de seguridad escribe fuera de la tx.
      const ev = (actorId: string, action: string, count: number) =>
        db.auditEvent.create({
          data: { tenantId: A.tenantId, actorId, action, entity: "Patient", entityId: patientId, payload: { count } },
          select: { id: true },
        });
      const ownPrint = await ev(A.userId, "clinicalRecord.print", 7);
      const ownDownload = await ev(A.userId, "clinicalRecord.download", 7);
      const kinePrint = await ev(kine.userId, "clinicalRecord.print", 2);
      const kineDownload = await ev(kine.userId, "clinicalRecord.download", 2);

      asUser(A.userId);
      const forOwner = new Set((await getPatientActivity(patientId)).map((e) => e.id));
      expect(forOwner.has(ownPrint.id)).toBe(true);
      expect(forOwner.has(ownDownload.id)).toBe(true);
      expect(forOwner.has(kinePrint.id)).toBe(false);
      expect(forOwner.has(kineDownload.id)).toBe(false);

      asUser(kine.userId);
      const forKine = new Set((await getPatientActivity(patientId)).map((e) => e.id));
      expect(forKine.has(kinePrint.id)).toBe(true);
      expect(forKine.has(kineDownload.id)).toBe(true);
      expect(forKine.has(ownPrint.id)).toBe(false);
      expect(forKine.has(ownDownload.id)).toBe(false);
      // Lo demás de la Actividad sigue: el `hc.grant` del atajo lo ve el destinatario (C-HCR2, `[HCR-R-PAT4]`).
      expect((await getPatientActivity(patientId)).some((e) => e.action === "hc.grant")).toBe(true);
    });
  });
});
