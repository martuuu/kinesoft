/**
 * [CF6-ERASE1..15] · CF6c W2a (SUP-ERASE): la EJECUCIÓN de la supresión a pedido (ADR-054; C-SUP4, C-SUP5 + P0C-10,
 * C-SUP6, C-SUP7 y C-SUP12 de `wip-20/cf6-design-sup-leg.md`). Símbolos reales: `executePatientErasure` y
 * `finalizePatientErasure` de `lib/patient-erasure-internal.ts` (canal service), con la vista previa de SUP-SCOPE
 * (`readErasureScope`) para el `expectedScopeHash`. Se mockean solo la red: Auth (GotrueFake), el transporte de mail, Storage
 * (storage-fake) y el publish de realtime (global del setup).
 *
 * Como `TENANT_RECORD_ERASURE_ENABLED` sale en `false` (C-SUP12), la rama de fichas borradas se prueba pasando
 * `eraseRecords: true` explícito al núcleo (lo pone quien llama: SUP-PLAT pasa el flag). `[CF6-ERASE10]` prueba el `false`.
 *
 *   [CF6-ERASE1]  centinelas: cuenta SIN archivar (S3: la ejecución la archiva) con fichas en A (borrable), B (HC) y C (plata):
 *                 barrido por information_schema de TODAS las tablas → 0 centinelas de la cuenta y de A salvo la lista
 *                 exacta de C-SUP5 + P0C-10 (acá: el UserSecurityEvent sembrado con IP), 0 en PlatformAuditEvent, y los de
 *                 B y C idénticos (tabla, columna, cantidad) a antes.
 *   [CF6-ERASE2]  B y C con los tres campos de vínculo en NULL y su HC, turnos, cobertura y cobros iguales fila a fila.
 *   [CF6-ERASE3]  idempotencia: ejecutar y finalizar otra vez no cambia nada ni manda nada.
 *   [CF6-ERASE4]  carrera: una ficha clínica abierta en A hace esperar; al commitear, A se conserva y el hash no coincide (0 cambios).
 *   [CF6-ERASE5]  la ficha clínica que llega DESPUÉS de la supresión falla por FK.
 *   [CF6-ERASE6]  una fila RESTRICT inyectada (una tabla con FK a Patient que la lista cerrada no conoce) revierte TODO (busy).
 *   [CF6-ERASE7]  la cuenta deja de estar archivada antes de la tx → rechazo (C-SUP4 paso 4), 0 cambios.
 *   [CF6-ERASE8]  el ban de Auth falla → 0 cambios (C-SUP6, antes de la tx).
 *   [CF6-ERASE9]  `deleteUser` falla → `authDeletedAt` NULL; el reintento lo sella sin reenviar el mail.
 *   [CF6-ERASE10] `result` y payloads de Plataforma pasan el zod estricto / solo ids, enums y conteos; con `eraseRecords: false`
 *                 nada de las fichas se borra (TERMS_PENDING) y la cuenta sí.
 *   [CF6-ERASE11] hilos LEAD limpiados (el del pedido y otro por `leadEmail` con otra mayúscula); un hilo TENANT no se toca.
 *   [CF6-ERASE12] campanas: A sin nombre ni link; B y C con link. Mail de resultado y constancia. W1-REV-6 (mismo consultorio).
 *   [CF6-ERASE13] los turnos de A se fueron: el hook de la agenda los publicó (sin aviso al paciente) y no ocupan el horario.
 *   [CF6-ERASE14] deshacer un import que incluía la ficha borrada no falla.
 *   [CF6-ERASE15] los dos roles de base: la supresión va por el canal service; con `kinesoft_app` el pedido no se ve (RLS).
 *
 * Corre en los 3 roles (`test:integration`, `:owner`, `:service`). Los fixtures van con el owner, con los guards vivos.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", async () => {
  const { storageFake } = await import("@/tests/helpers/storage-fake");
  return { getSupabaseAdminClient: () => storageFake.client() };
});

import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { ERASURE_EXECUTE_COPY, executePatientErasure, finalizePatientErasure } from "@/lib/patient-erasure-internal";
import { emailToHash } from "@/lib/email/log";
import { readErasureScope } from "@/lib/patient-erasure-scope-internal";
import { parseErasureResult } from "@/lib/patient-erasure-logic";
import {
  ERASURE_COPY,
  ERASURE_FINAL_THREAD_MESSAGE,
  ERASURE_SENTINEL_LEAD_EMAIL,
  ERASURE_SENTINEL_LEAD_NAME,
  ERASURE_SENTINEL_MESSAGE,
  ERASURE_SENTINEL_NOTE,
  ERASURE_THREAD_SUBJECT,
  erasureResultSchema,
} from "@/lib/patient-erasure-types";
import { tags } from "@/lib/cache-tags";
import { runWithRls } from "@/lib/rls";
import { UNDO_TX_OPTIONS, undoPatientImportChunkInTx } from "@/lib/patient-import-undo-internal";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { __setAuthAdminForTests } from "@/lib/identity/auth-admin";
import { GotrueFake } from "@/tests/helpers/gotrue-fake";
import { storageFake } from "@/tests/helpers/storage-fake";
import { realtimeFake, revalidateTagSpy } from "@/tests/helpers/integration-setup";
import {
  addLinkedPatient,
  addPortalAccount,
  cleanupErasureFixture,
  createErasureFixture,
  seedErasureEvidence,
  evidenceCtx,
  type ErasureFixture,
} from "@/tests/helpers/erasure-fixture";
import { createEphemeralTenant, ownerClient, sweepOrphanTestTenants, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const T_OUT = 180_000;
const INBOX = "plataforma-cf6erase@test.local";

/** Registro a mano (no `vi.fn`: vitest 2.1.9 rompe con un fn que tira a través de un mock). */
const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

type Hit = { t: string; c: string; s: string; n: number };

describe.skipIf(!RUN)("CF6c SUP-ERASE · ejecución de la supresión", () => {
  let db: PrismaClient;
  let gotrue: GotrueFake;
  let superId: string;
  const superRef = () => ({ userId: superId, email: null, homeTenantId: null });
  const fixtures: ErasureFixture[] = [];
  const extraUsers: string[] = [];
  const extraThreads: string[] = [];
  const extraTenants: EphemeralTenant[] = [];
  const requestIds: string[] = [];
  const prevInbox = process.env.PLATFORM_INBOX_EMAIL;

  /** Fixture lista para ejecutar: pedido CONFIRMED, usuario en Auth y SIN los dos artefactos que no son del titular. */
  async function fixture(o: { archived?: boolean } = {}): Promise<ErasureFixture> {
    const fx = await createErasureFixture(db, { archived: o.archived ?? false, request: "CONFIRMED" });
    fixtures.push(fx);
    requestIds.push(fx.requestId!);
    seedAuth(fx.userId, fx.email);
    // Artefactos de la fixture, NO datos del titular (hallazgo SUP-ERASE-H5): el nombre del archivo del lote de import y el
    // nombre de un ejercicio del consultorio llevan el centinela de A. Son del CONSULTORIO (C-SUP4 no los toca, con razón):
    // se neutralizan para que el barrido de [CF6-ERASE1] tenga EXACTAMENTE las excepciones de C-SUP5 + P0C-10.
    await db.$executeRaw`UPDATE "PatientImportBatch" SET "fileName" = 'pacientes.csv' WHERE "tenantId" = ${fx.A.t.tenantId}`;
    await db.$executeRaw`UPDATE "Exercise" SET name = 'Puente' WHERE "tenantId" = ${fx.A.t.tenantId} AND name ILIKE ${"%" + fx.sentinels.A + "%"}`;
    return fx;
  }

  function seedAuth(id: string, email: string) {
    const now = new Date().toISOString();
    gotrue.users.set(id, {
      id,
      email,
      emailConfirmedAt: now,
      lastSignInAt: now,
      createdAt: now,
      bannedUntil: null,
      password: null,
      fullName: null,
    });
  }

  async function scopeHash(userId: string, eraseRecords = true): Promise<string> {
    return (await readErasureScope(userId, { eraseRecords })).scopeHash;
  }

  async function execute(fx: ErasureFixture, o: { eraseRecords?: boolean; hash?: string } = {}) {
    const eraseRecords = o.eraseRecords ?? true;
    return executePatientErasure({
      requestId: fx.requestId!,
      expectedScopeHash: o.hash ?? (await scopeHash(fx.userId, eraseRecords)),
      eraseRecords,
      actor: superRef(),
    });
  }

  /** Foto de lo que la ejecución toca, para afirmar «0 cambios». */
  async function snapshot(fx: ErasureFixture) {
    return {
      request: await db.patientErasureRequest.findUnique({
        where: { id: fx.requestId! },
        select: { status: true, result: true, executedAt: true },
      }),
      profile: await db.userProfile.findUnique({ where: { id: fx.userId }, select: { id: true, archivedAt: true } }),
      patients: await db.patient.findMany({
        where: { id: { in: [fx.A.patientId, fx.B.patientId, fx.C.patientId] } },
        select: { id: true, userId: true, portalUnlinkedUserId: true },
        orderBy: { id: "asc" },
      }),
      bookingsA: await db.booking.count({ where: { patientId: fx.A.patientId } }),
      auditA: await db.auditEvent.findMany({ where: { id: { in: fx.A.auditEventIds } }, select: { payload: true, ip: true }, orderBy: { id: "asc" } }),
      bells: await db.notification.count({ where: { id: { in: [fx.A.notificationId, fx.account.notificationId] } } }),
      mails: await db.emailLog.count({ where: { id: { in: [...fx.A.emailLogIds, fx.account.emailLogId] } } }),
      thread: await db.supportThread.findUnique({ where: { id: fx.threadId }, select: { subject: true, status: true, leadName: true } }),
      erasePlatform: await db.platformAuditEvent.count({ where: { action: { startsWith: "platform.privacy." }, targetUserId: fx.userId } }),
      erasedAudits: await db.platformAuditEvent.count({ where: { action: "platform.privacy.record_erased", entityId: fx.A.patientId } }),
    };
  }

  /**
   * Barrido de TODA la base (`information_schema`): por tabla y columna de texto, JSON o arreglo, cuántas filas contienen
   * cada centinela (sin distinguir mayúsculas).
   */
  async function sweep(sentinels: readonly string[]): Promise<Hit[]> {
    const cols = await db.$queryRaw<{ t: string; c: string }[]>`
      SELECT c.table_name AS t, c.column_name AS c
        FROM information_schema.columns c
        JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name
       WHERE c.table_schema = 'public' AND x.table_type = 'BASE TABLE' AND c.table_name <> '_prisma_migrations'
         AND (c.data_type IN ('text', 'character varying', 'character', 'json', 'jsonb')
              OR (c.data_type = 'ARRAY' AND c.udt_name IN ('_text', '_varchar')))
       ORDER BY 1, 2`;
    const byTable = new Map<string, string[]>();
    for (const r of cols) byTable.set(r.t, [...(byTable.get(r.t) ?? []), r.c]);
    const hits: Hit[] = [];
    for (const [t, cs] of byTable) {
      const values = cs.map((c) => `('${c}', x."${c}"::text)`).join(", ");
      const rows = await db.$queryRawUnsafe<{ c: string; s: string; n: bigint }[]>(
        `SELECT v.c, s.s, count(*) AS n
           FROM "${t}" x
           CROSS JOIN LATERAL (VALUES ${values}) v(c, val)
           JOIN unnest($1::text[]) s(s) ON v.val ILIKE '%' || s.s || '%'
          GROUP BY 1, 2`,
        [...sentinels]
      );
      for (const r of rows) hits.push({ t, c: r.c, s: r.s, n: Number(r.n) });
    }
    return hits.sort((a, b) => `${a.t}.${a.c}.${a.s}`.localeCompare(`${b.t}.${b.c}.${b.s}`));
  }

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db).catch(() => 0);
    superId = `cf6erase-admin-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: superId, email: `${superId}@test.local`, fullName: "Soporte", isPlatformAdmin: true } });
    process.env.PLATFORM_INBOX_EMAIL = INBOX;
  });

  afterAll(async () => {
    if (prevInbox === undefined) delete process.env.PLATFORM_INBOX_EMAIL;
    else process.env.PLATFORM_INBOX_EMAIL = prevInbox;
    if (!db) return;
    const users = [...fixtures.map((f) => f.userId), ...extraUsers];
    // Registros solo inserción (PlatformAuditEvent y UserSecurityEvent): la limpieza de TEST los saltea en réplica.
    await db.$transaction([
      db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
      db.$executeRaw`DELETE FROM "PlatformAuditEvent" WHERE "targetUserId" = ANY(${users}::text[]) OR "actorId" = ${superId}`,
    ]);
    await db.emailLog.deleteMany({ where: { tenantId: null, entityId: { in: requestIds } } });
    await cleanupErasureFixture(db, {
      userIds: [...users, superId],
      threadIds: [...fixtures.map((f) => f.threadId), ...extraThreads],
      tenants: [...fixtures.flatMap((f) => f.tenants), ...extraTenants],
    });
    await db.$disconnect();
  }, T_OUT);

  beforeEach(() => {
    gotrue = new GotrueFake();
    __setAuthAdminForTests(gotrue);
    mail.sent.length = 0;
    __setEmailTransportForTests(mail.transport);
    storageFake.reset();
    realtimeFake.reset();
    revalidateTagSpy.mockClear();
  });

  afterEach(() => {
    __setAuthAdminForTests(null);
    __setEmailTransportForTests(null);
  });

  // ── [CF6-ERASE1] [CF6-ERASE2] ──────────────────────────────────────────────────────────────────────────────────────

  let fx1: ErasureFixture;
  let fx1Result: Awaited<ReturnType<typeof execute>>;

  // CF6d QF-SUP (C-QF-IMP6 / C-QF-NOTE7): la fixture suma el centinela de A en `Patient.officeNote` (se va con la ficha) y
  // en `PatientImportRow.note` (la supresión la pone en NULL), y el de B en su `officeNote` (se conserva con la ficha).
  it(
    "[CF6-ERASE1] centinelas: 0 de la cuenta y de A en toda la base salvo C-SUP5 + P0C-10; 0 en PlatformAuditEvent; B y C intactos",
    async () => {
      fx1 = await fixture();
      const S = fx1.sentinels;
      // C-SUP5: el registro de seguridad queda con IP y navegador (append-only). Se siembra para probar que es la ÚNICA
      // excepción de la cuenta (la fixture no crea UserSecurityEvent).
      await db.userSecurityEvent.create({
        data: { userId: fx1.userId, kind: "portal.otp.verified", ip: `10.${S.account}`, userAgent: `Navegador ${S.account}` },
      });
      // C-SUP6.4: la foto de la cuenta (si había) se borra de Storage.
      const photoKey = `users/${fx1.userId}/foto-${S.account}.webp`;
      await db.userProfile.update({ where: { id: fx1.userId }, data: { photoStorageKey: photoKey, photoUpdatedAt: new Date() } });
      storageFake.put("practice-assets", photoKey, new Uint8Array([1, 2, 3]), "image/webp");

      const before = await sweep([S.account, S.A, S.B, S.C]);
      expect(before.some((h) => h.s === S.A), "la fixture siembra A").toBe(true);
      const beforeBC = before.filter((h) => h.s === S.B || h.s === S.C);

      fx1Result = await execute(fx1);
      expect(fx1Result).toMatchObject({ ok: true, data: { already: false, authDeleted: true, noticeSent: true } });

      const after = await sweep([S.account, S.A, S.B, S.C]);
      // Cuenta y A: SOLO la excepción de C-SUP5 (UserSecurityEvent con IP y navegador). P0C-10 (a)/(b) quedan en B (IP del
      // AuditEvent con actor = la cuenta) y en el `toHash` de los mails de B (un hash, no el centinela).
      expect(after.filter((h) => h.s === S.account || h.s === S.A)).toEqual([
        { t: "UserSecurityEvent", c: "ip", s: S.account, n: 1 },
        { t: "UserSecurityEvent", c: "userAgent", s: S.account, n: 1 },
      ]);
      // B y C: exactamente lo mismo que antes (tabla, columna y cantidad).
      expect(after.filter((h) => h.s === S.B || h.s === S.C)).toEqual(beforeBC);
      expect(beforeBC.some((h) => h.t === "AuditEvent" && h.c === "ip" && h.s === S.B), "P0C-10 (a): la IP queda en B").toBe(true);

      // P0C-10 (c): 0 centinelas en PlatformAuditEvent y ningún registro de Plataforma con el paciente como actor.
      expect(after.filter((h) => h.t === "PlatformAuditEvent")).toEqual([]);
      expect(await db.platformAuditEvent.count({ where: { actorId: fx1.userId } })).toBe(0);
      // La cuenta ya no existe, ni lo que colgaba de ella; A tampoco.
      expect(await db.userProfile.count({ where: { id: fx1.userId } })).toBe(0);
      expect(await db.patientUserProfile.count({ where: { userId: fx1.userId } })).toBe(0);
      expect(await db.patientUserAddress.count({ where: { userId: fx1.userId } })).toBe(0);
      expect(await db.patient.count({ where: { id: fx1.A.patientId } })).toBe(0);
      expect(await db.booking.count({ where: { id: { in: fx1.A.bookingIds } } })).toBe(0);
      expect(await db.payment.count({ where: { id: fx1.A.paymentId } })).toBe(0);
      expect(await db.whatsAppMessage.count({ where: { id: fx1.A.whatsAppMessageId } })).toBe(0);
      expect(await db.whatsAppInbound.count({ where: { id: fx1.A.whatsAppInboundId } })).toBe(0);
      // El audit del consultorio A QUEDA (S11), sin payload y sin la IP del paciente; la del equipo queda.
      const audits = await db.auditEvent.findMany({ where: { id: { in: fx1.A.auditEventIds } }, orderBy: { id: "asc" } });
      expect(audits).toHaveLength(2);
      for (const a of audits) expect(a.payload).toBeNull();
      const own = audits.find((a) => a.actorId === fx1.userId)!;
      expect(own).toMatchObject({ ip: null, userAgent: null });
      expect(audits.find((a) => a.actorId !== fx1.userId)).toMatchObject({ ip: "192.0.2.10", userAgent: "Navegador del equipo" });
      // La fila del import queda (el reporte del consultorio), vacía.
      expect(await db.patientImportRow.findUnique({ where: { id: fx1.A.importRowId } })).toMatchObject({
        source: null,
        data: null,
        externalId: null,
        note: null,
      });
      // C-QF-NOTE7: la nota del consultorio de B (que se conserva) queda tal cual.
      expect(beforeBC.some((h) => h.t === "Patient" && h.c === "officeNote" && h.s === S.B), "la fixture siembra la nota de B").toBe(true);
      expect(before.some((h) => h.t === "PatientImportRow" && h.c === "note" && h.s === S.A), "la fixture siembra la nota de la fila").toBe(true);
      // C-SUP6: Auth borrado y sellado, la foto fuera de Storage, el pedido EXECUTED con los dos sellos.
      expect(gotrue.users.has(fx1.userId)).toBe(false);
      expect(storageFake.get("practice-assets", photoKey)).toBeUndefined();
      const req = await db.patientErasureRequest.findUniqueOrThrow({ where: { id: fx1.requestId! } });
      expect(req).toMatchObject({ status: "EXECUTED", executedByUserId: superId });
      expect(req.authDeletedAt).toBeInstanceOf(Date);
      expect(req.noticeSentAt).toBeInstanceOf(Date);
      // S3: la cuenta se archivó antes (Plataforma, en silencio: sin el mail «Dimos de baja…»).
      expect(await db.platformAuditEvent.count({ where: { action: "platform.user.portal_archive", targetUserId: fx1.userId } })).toBe(1);
      expect(mail.sent.filter((m) => m.kind === "portal_account_archived")).toEqual([]);
      // C-SUP6.3: los registros de los mails del pedido (confirmación y resultado) no quedan.
      expect(await db.emailLog.count({ where: { entityId: fx1.requestId!, kind: { in: ["privacy_erasure_confirm", "privacy_erasure_done"] } } })).toBe(0);
    },
    T_OUT
  );

  it("[CF6-ERASE2] B y C: los tres campos de vínculo en NULL y su HC, turnos, cobertura y cobros iguales fila a fila", async () => {
    expect(fx1Result.ok).toBe(true);
    for (const p of [fx1.B.patientId, fx1.C.patientId]) {
      const row = await db.patient.findUniqueOrThrow({ where: { id: p } });
      expect(row).toMatchObject({ userId: null, portalUnlinkedUserId: null, portalUnlinkedAt: null, archivedAt: null });
    }
    // Comparación fila a fila contra lo que sembró la fixture (columnas que no dependen del reloj).
    const note = await db.clinicalNote.findUniqueOrThrow({ where: { id: fx1.B.noteId } });
    expect(note.body).toBe(`Evolución ${fx1.sentinels.B}`);
    expect(note.patientId).toBe(fx1.B.patientId);
    const bB = await db.booking.findUniqueOrThrow({ where: { id: fx1.B.bookingId } });
    expect(bB).toMatchObject({ status: "COMPLETED", patientId: fx1.B.patientId, notes: `Nota del turno ${fx1.sentinels.B}` });
    const bC = await db.booking.findUniqueOrThrow({ where: { id: fx1.C.bookingId } });
    expect(bC).toMatchObject({ paymentStatus: "PAID", copagoCents: 5000, copagoPaymentMethod: "CASH", patientId: fx1.C.patientId });
    expect(await db.coverage.findMany({ where: { patientId: fx1.B.patientId }, select: { insurer: true, memberId: true } })).toEqual([
      { insurer: `OS ${fx1.sentinels.B}`, memberId: `Socio ${fx1.sentinels.B}` },
    ]);
    const b = await db.patient.findUniqueOrThrow({ where: { id: fx1.B.patientId } });
    expect(b).toMatchObject({ notes: `Notas ${fx1.sentinels.B}`, documentId: `DNI-${fx1.sentinels.B}`, email: `${fx1.sentinels.B}@test.local` });
    // P0C-10 (a)/(b): en los que conservan quedan el AuditEvent con actor = la cuenta (con IP) y el EmailLog con el hash.
    expect(await db.auditEvent.findUniqueOrThrow({ where: { id: fx1.B.auditEventId } })).toMatchObject({
      actorId: fx1.userId,
      ip: `10.${fx1.sentinels.B}`,
      payload: { phone: `11-${fx1.sentinels.B}` },
    });
    expect(await db.emailLog.count({ where: { id: fx1.B.emailLogId } })).toBe(1);
  });

  // ── [CF6-ERASE3] ───────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-ERASE3] idempotencia: ejecutar y finalizar de nuevo devuelve lo mismo y no cambia ni manda nada", async () => {
    expect(fx1Result.ok).toBe(true);
    const before = await snapshot(fx1);
    const again = await execute(fx1, { hash: "0".repeat(64) });
    expect(again).toEqual({
      ok: true,
      data: {
        requestId: fx1.requestId,
        result: fx1Result.ok ? fx1Result.data.result : null,
        already: true,
        authDeleted: true,
        noticeSent: true,
        constancySent: true,
      },
    });
    expect(await finalizePatientErasure(fx1.requestId!)).toEqual({ ok: true, data: { authDeleted: true, noticeSent: true, constancySent: true } });
    expect(await snapshot(fx1)).toEqual(before);
    expect(mail.sent).toEqual([]);
    expect(gotrue.calls).toEqual([]);
    expect(await db.platformAuditEvent.count({ where: { action: "platform.privacy.erase", entityId: fx1.requestId! } })).toBe(1);
  });

  // ── [CF6-ERASE4] [CF6-ERASE5] ──────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6-ERASE4] carrera: una ficha clínica abierta en A hace esperar; al commitear, A se conserva y el alcance cambió (0 cambios)",
    async () => {
      const fx = await fixture({ archived: true });
      const hash = await scopeHash(fx.userId);
      const before = await snapshot(fx);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let inserted!: () => void;
      const ready = new Promise<void>((r) => (inserted = r));
      const holder = db.$transaction(
        async (tx) => {
          await tx.clinicalNote.create({
            data: {
              tenantId: fx.A.t.tenantId,
              patientId: fx.A.patientId,
              body: "Control",
              occurredAt: new Date(),
              authorUserId: fx.A.t.userId,
              authorPractitionerId: fx.A.t.practitionerId,
              authorName: "Kine Titular",
              idempotencyKey: `sup-${randomUUID()}`,
            },
          });
          inserted();
          await gate;
        },
        { timeout: 30_000, maxWait: 5_000 }
      );
      await ready;
      const t0 = Date.now();
      const run = execute(fx, { hash });
      await new Promise((r) => setTimeout(r, 1_500));
      release();
      await holder;
      const r = await run;
      expect(Date.now() - t0).toBeGreaterThanOrEqual(1_400);
      expect(r).toEqual({ ok: false, code: "scope_changed", error: ERASURE_COPY.scopeChanged });
      const after = await snapshot(fx);
      expect(after).toEqual(before);
      // Ahora la vista previa conserva A por la ficha clínica.
      const now = await readErasureScope(fx.userId, { eraseRecords: true });
      expect(now.records.find((x) => x.patientId === fx.A.patientId)).toMatchObject({ verdict: "RETAIN", reasons: ["CLINICAL_NOTE"] });
    },
    T_OUT
  );

  it("[CF6-ERASE5] la ficha clínica que llega después de la supresión falla por FK", async () => {
    expect(fx1Result.ok).toBe(true);
    await expect(
      db.clinicalNote.create({
        data: {
          tenantId: fx1.A.t.tenantId,
          patientId: fx1.A.patientId,
          body: "Tarde",
          occurredAt: new Date(),
          authorUserId: fx1.A.t.userId,
          authorPractitionerId: fx1.A.t.practitionerId,
          authorName: "Kine Titular",
          idempotencyKey: `sup-${randomUUID()}`,
        },
      })
    ).rejects.toMatchObject({ code: "P2003" });
  });

  // ── [CF6-ERASE6] ───────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6-ERASE6] una fila RESTRICT que la lista cerrada no conoce revierte TODO con el copy de «busy»",
    async () => {
      const fx = await fixture({ archived: true });
      const table = `zz_cf6_erase6_${uniqueSuffix().toLowerCase().replace(/[^a-z0-9_]/g, "")}`;
      await db.$executeRawUnsafe(`CREATE TABLE "${table}" (pid text NOT NULL REFERENCES "Patient"(id) ON DELETE RESTRICT)`);
      try {
        await db.$executeRawUnsafe(`GRANT SELECT ON "${table}" TO PUBLIC`);
        await db.$executeRawUnsafe(`INSERT INTO "${table}" (pid) VALUES ($1)`, fx.A.patientId);
        const before = await snapshot(fx);
        const r = await execute(fx);
        expect(r).toEqual({ ok: false, code: "busy", error: ERASURE_COPY.busy });
        expect(await snapshot(fx)).toEqual(before);
        expect(await db.userProfile.count({ where: { id: fx.userId } })).toBe(1);
        expect(gotrue.calls.filter((c) => c.method === "deleteUser")).toEqual([]);
        expect(mail.sent).toEqual([]);
      } finally {
        await db.$executeRawUnsafe(`DROP TABLE IF EXISTS "${table}"`);
      }
    },
    T_OUT
  );

  // ── [CF6-ERASE7] [CF6-ERASE8] ──────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6-ERASE7] si la cuenta deja de estar archivada antes de la tx, se rechaza sin borrar nada (C-SUP4 paso 4)",
    async () => {
      const fx = await fixture({ archived: false });
      const hash = await scopeHash(fx.userId);
      // ZA-5: la 1.ª llamada a Auth es el ban del archivado de S3 y la 2.ª el ban de C-SUP6 (después del re-chequeo del
      // pedido): ahí alguien la restaura (carrera con «Restaurar cuenta»).
      const orig = gotrue.updateUserById.bind(gotrue);
      let n = 0;
      gotrue.updateUserById = async (id, p) => {
        const out = await orig(id, p);
        n += 1;
        if (n === 2) {
          await db.userProfile.update({
            where: { id: fx.userId },
            data: { archivedAt: null, archivedReason: null, disabledAt: null, disabledReason: null },
          });
        }
        return out;
      };
      const r = await execute(fx, { hash });
      expect(n).toBe(2);
      expect(r).toMatchObject({ ok: false, code: "not_archived" });
      expect(await db.patient.count({ where: { id: fx.A.patientId } })).toBe(1);
      expect(await db.booking.count({ where: { patientId: fx.A.patientId } })).toBe(3);
      expect(await db.userProfile.count({ where: { id: fx.userId } })).toBe(1);
      expect((await db.patientErasureRequest.findUniqueOrThrow({ where: { id: fx.requestId! } })).status).toBe("CONFIRMED");
      expect(await db.platformAuditEvent.count({ where: { action: { startsWith: "platform.privacy." }, targetUserId: fx.userId } })).toBe(0);
    },
    T_OUT
  );

  it(
    "[CF6-ERASE8] el ban de Auth falla → no se borra nada; sin archivar, queda solo el archivado de S3 (ZA-5, W1-REV-9)",
    async () => {
      // Cuenta ya archivada: el ban de C-SUP6 es la única llamada a Auth → 0 cambios.
      const fx = await fixture({ archived: true });
      const before = await snapshot(fx);
      gotrue.failNext("error", "updateUserById");
      const r = await execute(fx);
      expect(r).toMatchObject({ ok: false, code: "ban_failed" });
      expect(await snapshot(fx)).toEqual(before);
      expect(await db.platformAuditEvent.count({ where: { targetUserId: fx.userId, action: { not: { startsWith: "platform.legal." } } } })).toBe(0);

      // ZA-5: sin archivar, S3 archiva (y banea, tolerante) ANTES del ban de C-SUP6; si ese ban falla, no se borra nada y la
      // cuenta queda archivada por Plataforma (restaurable), como cualquier corte posterior a S3 (W1-REV-9).
      const fx2 = await fixture({ archived: false });
      const orig = gotrue.updateUserById.bind(gotrue);
      let n = 0;
      gotrue.updateUserById = async (id, p) => {
        n += 1;
        if (n === 2) gotrue.failNext("error", "updateUserById");
        return orig(id, p);
      };
      const r2 = await execute(fx2);
      expect(r2).toMatchObject({ ok: false, code: "ban_failed" });
      expect(n).toBe(2);
      expect(await db.userProfile.findUniqueOrThrow({ where: { id: fx2.userId }, select: { archivedReason: true } })).toEqual({ archivedReason: "platform" });
      expect(await db.patient.count({ where: { id: fx2.A.patientId } })).toBe(1);
      expect((await db.patientErasureRequest.findUniqueOrThrow({ where: { id: fx2.requestId! } })).status).toBe("CONFIRMED");
      expect(await db.platformAuditEvent.count({ where: { action: { startsWith: "platform.privacy." }, targetUserId: fx2.userId } })).toBe(0);
    },
    T_OUT
  );

  // ── [CF6-ERASE9] ───────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6-ERASE9] `deleteUser` falla → `authDeletedAt` NULL; «Reintentar limpieza» lo sella sin reenviar el mail",
    async () => {
      const fx = await fixture({ archived: true });
      gotrue.failNext("error", "deleteUser");
      const r = await execute(fx);
      expect(r).toMatchObject({ ok: true, data: { authDeleted: false, noticeSent: true } });
      let req = await db.patientErasureRequest.findUniqueOrThrow({ where: { id: fx.requestId! } });
      expect(req.authDeletedAt).toBeNull();
      expect(req.noticeSentAt).toBeInstanceOf(Date);
      expect(gotrue.users.has(fx.userId)).toBe(true);
      const mailsAfterRun = mail.sent.length;
      expect(mail.sent.filter((m) => m.kind === "privacy_erasure_done")).toHaveLength(1);

      const retry = await finalizePatientErasure(fx.requestId!);
      expect(retry).toEqual({ ok: true, data: { authDeleted: true, noticeSent: true, constancySent: true } });
      req = await db.patientErasureRequest.findUniqueOrThrow({ where: { id: fx.requestId! } });
      expect(req.authDeletedAt).toBeInstanceOf(Date);
      expect(gotrue.users.has(fx.userId)).toBe(false);
      expect(mail.sent).toHaveLength(mailsAfterRun);
      // Un pedido que no existe o no está ejecutado no se finaliza.
      expect(await finalizePatientErasure("no-existe")).toMatchObject({ ok: false, code: "not_found" });
    },
    T_OUT
  );

  // ── [CF6-ERASE10] ──────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-ERASE10] el `result` y los payloads de Plataforma pasan el zod estricto: solo ids, enums y conteos", async () => {
    expect(fx1Result.ok).toBe(true);
    const req = await db.patientErasureRequest.findUniqueOrThrow({ where: { id: fx1.requestId! } });
    const result = erasureResultSchema.parse(req.result);
    expect(parseErasureResult(result)).toEqual(result);
    expect(() => parseErasureResult({ ...result, nombre: "Ana" })).toThrow();
    const byTenant = (a: { tenantId: string }, b: { tenantId: string }) => (a.tenantId < b.tenantId ? -1 : a.tenantId > b.tenantId ? 1 : 0);
    expect([...result.records].sort(byTenant)).toEqual(
      [
        { tenantId: fx1.A.t.tenantId, outcome: "ERASED", reasons: [], bookings: 3, futureBookings: 1 },
        { tenantId: fx1.B.t.tenantId, outcome: "RETAINED", reasons: ["CLINICAL_NOTE", "LEGACY_TEXT", "ATTENDED"], bookings: 1, futureBookings: 0 },
        { tenantId: fx1.C.t.tenantId, outcome: "RETAINED", reasons: ["BOOKING_PAID"], bookings: 1, futureBookings: 1 },
      ].sort(byTenant)
    );
    // La cuenta: 1 domicilio, 0 dispositivos (el archivado de S3 los borró: allowlist C-ARC6), 0 pedidos de vínculo (el de A
    // se fue con la ficha). Lo limpiado: 2 audits de A, campanas (la de A + la propia), mails (2 de A + 1 global), 1 fila.
    expect(result.account).toEqual({ addresses: 1, devices: 0, linkRequests: 0 });
    expect(result.scrubbed).toMatchObject({ notifications: 2, emailLogs: 3, importRows: 1, threads: 1 });
    expect(result.scrubbed.auditEvents).toBeGreaterThanOrEqual(2);

    const S = fx1.sentinels;
    const plat = await db.platformAuditEvent.findMany({
      where: { OR: [{ entityId: fx1.requestId! }, { entityId: { in: [fx1.A.patientId, fx1.B.patientId, fx1.C.patientId] } }], action: { startsWith: "platform.privacy." } },
      orderBy: { createdAt: "asc" },
    });
    expect(plat.map((p) => p.action).sort()).toEqual([
      "platform.privacy.erase",
      "platform.privacy.record_erased",
      "platform.privacy.record_retained",
      "platform.privacy.record_retained",
    ]);
    for (const p of plat) {
      expect(p.actorId).toBe(superId);
      const json = JSON.stringify(p).toLowerCase();
      for (const s of [S.account, S.A, S.B, S.C]) expect(json).not.toContain(s);
      expect(json).not.toContain(fx1.email.toLowerCase());
      const { platform: _p, ...payload } = p.payload as Record<string, unknown>;
      const keys = Object.keys(payload).sort();
      if (p.action === "platform.privacy.record_erased") expect(keys).toEqual(["bookings", "futureBookings", "requestId"]);
      if (p.action === "platform.privacy.record_retained") expect(keys).toEqual(["reasons", "requestId"]);
      if (p.action === "platform.privacy.erase") expect(keys).toEqual(["eraseRecords", "erased", "requestId", "retained"]);
    }
    const ev = await db.userSecurityEvent.findMany({ where: { userId: fx1.userId, kind: "privacy.erasure.executed" } });
    expect(ev.map((e) => e.payload)).toEqual([{ requestId: fx1.requestId }]);
  });

  it(
    "[CF6-ERASE10] con `eraseRecords: false` (C-SUP12) ninguna ficha se borra (TERMS_PENDING) y la cuenta sí",
    async () => {
      const fx = await fixture({ archived: true });
      const r = await execute(fx, { eraseRecords: false });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.result.records.find((x) => x.tenantId === fx.A.t.tenantId)).toMatchObject({
        outcome: "RETAINED",
        reasons: ["TERMS_PENDING"],
      });
      expect(await db.patient.findUniqueOrThrow({ where: { id: fx.A.patientId } })).toMatchObject({ userId: null, portalUnlinkedUserId: null });
      expect(await db.booking.count({ where: { patientId: fx.A.patientId } })).toBe(3);
      expect(await db.userProfile.count({ where: { id: fx.userId } })).toBe(0);
      const done = mail.sent.find((m) => m.kind === "privacy_erasure_done")!;
      // CF6d ZB-2 (enmienda de C-SUP12, §37.2): el consultorio no puede borrar; el mail ya no le dice «pedíselo a él».
      expect(done.text).toContain("se conserva hasta que habilitemos el borrado y le avisamos a tu consultorio.");
      expect(done.text).not.toContain("pedíselo a él");
      expect(done.text).not.toMatch(/Borramos tu ficha/);
      // La campana de A (TERMS_PENDING) no dice que tiene historia clínica.
      const bellA = await db.notification.findFirstOrThrow({ where: { tenantId: fx.A.t.tenantId, userId: fx.A.t.userId, kind: "SYSTEM" } });
      expect(bellA.title).toBe("Un paciente pidió la supresión de sus datos");
      expect(bellA.body).not.toContain("tiene historia clínica o cobros");
      // [CF6-SUP-ZF1-6] ZB-2: con el flag apagado el consultorio no puede borrar (solo archivar, ADR-050): la campana no le
      // pide «respondele» sin decirle qué.
      expect(bellA.body).toBe(
        "Ejerció su derecho de supresión (Ley 25.326). Su ficha no tiene historia clínica ni cobros, pero el borrado todavía no está habilitado: se conserva y ya no está vinculada al portal. Si te pide que la borres, por ahora solo podés archivarla."
      );
      expect(bellA.link).toBe(`/pacientes/${fx.A.patientId}`);
    },
    T_OUT
  );

  // ── [CF6-ERASE11] ──────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6-ERASE11] hilos LEAD de la cuenta limpiados y cerrados con el mensaje final; un hilo TENANT no se toca",
    async () => {
      const fx = await fixture({ archived: true });
      const S = fx.sentinels;
      // INT-W2 (guard `email-match`, IAM-0a): un email con `_` (comodín de ILIKE) no puede arrastrar el hilo LEAD de OTRA
      // persona cuyo email difiere justo en esa posición. Con `{ equals, mode: "insensitive" }` pelado, `u_<s>` matcheaba
      // `ux<s>` y la supresión le ponía el centinela y le cerraba el ticket a un tercero.
      const wildEmail = `u_${S.account}@test.local`;
      await db.userProfile.update({ where: { id: fx.userId }, data: { email: wildEmail } });
      const bystander = await db.supportThread.create({
        data: { kind: "LEAD", source: "LANDING", subject: "Consulta de otra persona", leadName: "Otra persona", leadEmail: `ux${S.account}@test.local` },
        select: { id: true },
      });
      extraThreads.push(bystander.id);
      const other = await db.supportThread.create({
        data: { kind: "LEAD", source: "LANDING", subject: `Consulta ${S.account}`, leadName: `Ana ${S.account}`, leadEmail: wildEmail.toUpperCase() },
        select: { id: true },
      });
      extraThreads.push(other.id);
      await db.supportMessage.create({ data: { threadId: other.id, authorKind: "LEAD", body: `Hola, soy ${S.account}` } });
      const tenantThread = await db.supportThread.create({
        data: { kind: "TENANT", tenantId: fx.A.t.tenantId, subject: "Consulta del consultorio", createdById: fx.A.t.userId },
        select: { id: true },
      });
      const r = await execute(fx);
      expect(r.ok).toBe(true);

      for (const id of [fx.threadId, other.id]) {
        const t = await db.supportThread.findUniqueOrThrow({ where: { id } });
        expect(t).toMatchObject({
          leadName: ERASURE_SENTINEL_LEAD_NAME,
          leadEmail: ERASURE_SENTINEL_LEAD_EMAIL,
          leadPhone: null,
          leadClinicName: null,
          subject: ERASURE_THREAD_SUBJECT,
          status: "CLOSED",
        });
        expect(t.closedAt).toBeInstanceOf(Date);
      }
      const msgs = await db.supportMessage.findMany({ where: { threadId: fx.threadId }, orderBy: { createdAt: "asc" } });
      expect(msgs.map((m) => m.body)).toEqual([ERASURE_SENTINEL_MESSAGE, ERASURE_SENTINEL_MESSAGE, ERASURE_FINAL_THREAD_MESSAGE]);
      expect(msgs.at(-1)).toMatchObject({ authorKind: "PLATFORM", authorUserId: superId });
      expect((await db.supportMessage.findMany({ where: { threadId: other.id } })).map((m) => m.body)).toEqual([ERASURE_SENTINEL_MESSAGE]);
      expect((await db.supportTicketNote.findMany({ where: { threadId: fx.threadId } })).map((n) => n.body)).toEqual([ERASURE_SENTINEL_NOTE]);
      expect(await db.supportThread.findUniqueOrThrow({ where: { id: tenantThread.id } })).toMatchObject({
        subject: "Consulta del consultorio",
        status: "OPEN",
      });
      expect(await db.supportThread.findUniqueOrThrow({ where: { id: bystander.id } })).toMatchObject({
        leadName: "Otra persona",
        leadEmail: `ux${S.account}@test.local`,
        subject: "Consulta de otra persona",
        status: "OPEN",
        closedAt: null,
      });
      if (r.ok) expect(r.data.result.scrubbed.threads).toBe(2);
    },
    T_OUT
  );

  // ── [CF6-ERASE12] ──────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-ERASE12] campanas al Titular (A sin nombre ni link; B y C con link), mail de resultado y constancia", async () => {
    expect(fx1Result.ok).toBe(true);
    const S = fx1.sentinels;
    const bellA = await db.notification.findMany({ where: { tenantId: fx1.A.t.tenantId, kind: "SYSTEM", userId: fx1.A.t.userId } });
    expect(bellA).toHaveLength(1);
    expect(bellA[0]).toMatchObject({
      title: "Se suprimió la ficha de un paciente a su pedido",
      body: "Ejerció su derecho de supresión (Ley 25.326). No tenía historia clínica ni cobros. Se liberó 1 turno.",
      link: null,
    });
    for (const [t, pid] of [
      [fx1.B.t, fx1.B.patientId],
      [fx1.C.t, fx1.C.patientId],
    ] as const) {
      const bells = await db.notification.findMany({ where: { tenantId: t.tenantId, kind: "SYSTEM", userId: t.userId } });
      expect(bells).toHaveLength(1);
      expect(bells[0]).toMatchObject({
        title: "Un paciente pidió la supresión de sus datos",
        body: "Su ficha se conserva porque tiene historia clínica o cobros (Ley 26.529). Ya no está vinculada al portal.",
        link: `/pacientes/${pid}`,
      });
    }
    // Sin PHI en ninguna campana nueva.
    const all = await db.notification.findMany({ where: { tenantId: { in: fx1.tenants.map((t) => t.tenantId) }, kind: "SYSTEM" } });
    for (const b of all) for (const s of [S.account, S.A, S.B, S.C]) expect(JSON.stringify(b).toLowerCase()).not.toContain(s);
  });

  it(
    "[CF6-ERASE12] mail de resultado a la dirección capturada, constancia a Plataforma y W1-REV-6 (mismo consultorio)",
    async () => {
      // Cuenta con DOS fichas en el mismo consultorio: la vinculada (borrable) y un rastro con HC (conservada), más otra
      // borrable en un segundo consultorio.
      const acc = await addPortalAccount(db, { archived: true });
      extraUsers.push(acc.userId);
      seedAuth(acc.userId, acc.email);
      const T = await createEphemeralTenant(db);
      const T2 = await createEphemeralTenant(db);
      extraTenants.push(T, T2);
      await db.tenant.update({ where: { id: T.tenantId }, data: { name: "Consultorio Mismo" } });
      await db.tenant.update({ where: { id: T2.tenantId }, data: { name: "Consultorio Otro" } });
      await addLinkedPatient(db, T, { userId: acc.userId, sentinel: acc.sentinel, link: "UNLINKED" });
      const kept = await db.patient.create({
        data: { tenantId: T.tenantId, firstName: "Rastro", lastName: "Viejo", portalUnlinkedUserId: acc.userId, portalUnlinkedAt: new Date() },
        select: { id: true },
      });
      await seedErasureEvidence(db, evidenceCtx(T), kept.id, "CLINICAL_NOTE");
      await addLinkedPatient(db, T2, { userId: acc.userId, sentinel: acc.sentinel, link: "UNLINKED" });
      const thread = await db.supportThread.create({
        data: { kind: "LEAD", source: "PRIVACY", subject: "Privacidad", leadName: "Titular", leadEmail: acc.email },
        select: { id: true },
      });
      extraThreads.push(thread.id);
      const req = await db.patientErasureRequest.create({
        data: { threadId: thread.id, userId: acc.userId, status: "CONFIRMED", identityVia: "PORTAL_SESSION", confirmedAt: new Date() },
        select: { id: true },
      });
      requestIds.push(req.id);

      const hash = await scopeHash(acc.userId);
      const r = await executePatientErasure({ requestId: req.id, expectedScopeHash: hash, eraseRecords: true, actor: superRef() });
      expect(r.ok).toBe(true);

      const done = mail.sent.filter((m) => m.kind === "privacy_erasure_done");
      expect(done).toHaveLength(1);
      expect(done[0]).toMatchObject({ to: acc.email, tenantId: null, entityId: req.id });
      // W1-REV-6: «Consultorio Mismo» va solo entre los que conservan; el conteo de borrados es el otro consultorio.
      expect(done[0]!.text).toContain("Borramos tu ficha en 1 consultorio");
      expect(done[0]!.text).toContain("Consultorio Mismo");
      expect(done[0]!.text).not.toContain("Consultorio Otro");
      expect(done[0]!.text).not.toContain(acc.sentinel);
      // C-SUP6.6: la constancia con ids y fecha a PLATFORM_INBOX_EMAIL.
      const platform = mail.sent.filter((m) => m.kind === "privacy_erasure_platform");
      expect(platform).toHaveLength(1);
      expect(platform[0]!.to).toBe(INBOX);
      expect(platform[0]!.text).toContain(req.id);
      expect(platform[0]!.text).toContain(acc.userId);
      expect(platform[0]!.text).not.toContain(acc.email);
      // C-SUP6.3: no queda el registro del mail de resultado (lleva el hash del email).
      expect(await db.emailLog.count({ where: { entityId: req.id, kind: "privacy_erasure_done" } })).toBe(0);
      expect(await db.emailLog.count({ where: { entityId: req.id, kind: "privacy_erasure_platform" } })).toBe(1);
    },
    T_OUT
  );

  // ── [CF6-ERASE13] ──────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6-ERASE13] los turnos de A se fueron: la agenda se entera (sin aviso al paciente) y el horario queda libre",
    async () => {
      const fx = await fixture({ archived: true });
      const future = await db.booking.findUniqueOrThrow({ where: { id: fx.A.futureBookingIds[0]! } });
      const r = await execute(fx);
      expect(r.ok).toBe(true);
      expect(await db.booking.count({ where: { id: { in: fx.A.bookingIds } } })).toBe(0);
      expect(
        await db.booking.count({
          where: { tenantId: fx.A.t.tenantId, practitionerId: future.practitionerId, scheduledFor: future.scheduledFor, status: { in: ["PENDING", "CONFIRMED"] } },
        })
      ).toBe(0);
      const call = realtimeFake.calls.find((c) => c.tenantId === fx.A.t.tenantId && c.refs);
      expect(call?.refs?.map((x) => x.bookingId).sort()).toEqual([...fx.A.bookingIds].sort());
      for (const ref of call!.refs!) expect(ref.patientNotifiable).toBe(false);
      expect(revalidateTagSpy).toHaveBeenCalledWith(tags.bookingDays(fx.A.t.tenantId));
      // Ningún aviso de «turno cancelado» a la casilla suprimida.
      expect(mail.sent.filter((m) => m.to === fx.email && m.kind !== "privacy_erasure_done")).toEqual([]);
    },
    T_OUT
  );

  // ── [CF6-ERASE14] ──────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-ERASE14] deshacer un import que incluía la ficha borrada no falla", async () => {
    expect(fx1Result.ok).toBe(true);
    const tenantId = fx1.A.t.tenantId;
    const batch = await db.patientImportRow.findUniqueOrThrow({ where: { id: fx1.A.importRowId }, select: { batchId: true } });
    let out: Awaited<ReturnType<typeof undoPatientImportChunkInTx>> | null = null;
    for (let i = 0; i < 5; i++) {
      out = await runWithRls(
        tenantId,
        (tx) => undoPatientImportChunkInTx(tx, { tenantId, batchId: batch.batchId, actorId: fx1.A.t.userId, now: new Date() }),
        UNDO_TX_OPTIONS
      );
      if (out.kind !== "chunk") break;
    }
    expect(out?.kind).toBe("done");
    expect(await db.patientImportBatch.findUniqueOrThrow({ where: { id: batch.batchId }, select: { status: true } })).toEqual({ status: "UNDONE" });
  });

  // ── [CF6-ERASE15] ──────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-ERASE15] los dos roles de base: la supresión va por el canal service; con `kinesoft_app` el pedido no se ve", async () => {
    expect(fx1Result.ok).toBe(true);
    const [svc] = await prismaService.$queryRaw<{ u: string; bypass: boolean }[]>`
      SELECT current_user AS u, (r.rolsuper OR r.rolbypassrls) AS bypass FROM pg_roles r WHERE r.rolname = current_user`;
    expect(svc!.u === "kinesoft_service" || svc!.bypass).toBe(true);
    expect(await prismaService.patientErasureRequest.count({ where: { id: fx1.requestId! } })).toBe(1);
    const app = new PrismaClient();
    try {
      const [me] = await app.$queryRaw<{ u: string; bypass: boolean }[]>`
        SELECT current_user AS u, (r.rolsuper OR r.rolbypassrls) AS bypass FROM pg_roles r WHERE r.rolname = current_user`;
      // SERVICE_ONLY (M39): con el rol de la app (RLS sin policies) el pedido no existe; con el owner (prod hoy) sí.
      const seen = await app.patientErasureRequest.count({ where: { id: fx1.requestId! } });
      expect(seen).toBe(me!.bypass ? 1 : 0);
    } finally {
      await app.$disconnect();
    }
  });

  // ── CF6c ZF1 (cierre Z: ZA-1, ZA-2, ZA-3, ZA-5) ───────────────────────────────────────────────────────────────────

  it(
    "[CF6-SUP-ZF1-1] ZA-1: campanas por link exacto o por nombre con límite de palabra; las de un homónimo, un substring o un comodín quedan",
    async () => {
      const fx = await fixture({ archived: true });
      const S = fx.sentinels.A;
      const T = fx.A.t;
      const A = fx.A.patientId;
      // El apellido con `_` (comodín de ILIKE): con `contains` de Prisma, «Paz_S» matcheaba «PazXS».
      await db.patient.update({ where: { id: A }, data: { lastName: `Paz_${S}` } });
      // Otra paciente del MISMO consultorio con el mismo nombre corto («Ana <s> P.»).
      const other = await db.patient.create({ data: { tenantId: T.tenantId, firstName: `Ana ${S}`, lastName: "Pereyra" }, select: { id: true } });
      const bell = async (title: string, link: string | null, body = "Aviso") =>
        (await db.notification.create({ data: { tenantId: T.tenantId, userId: T.userId, kind: "SYSTEM", title, body, link }, select: { id: true } })).id;
      const keep = [
        await bell(`Turno nuevo de Ana ${S} P.`, `/pacientes/${other.id}`), // homónimo con link a SU ficha
        await bell(`Mariana ${S} Paz_${S}x reservó`, null), // substring
        await bell(`Ana ${S} PazX${S} reservó`, null), // comodín `_`
        await bell(`Ana ${S} Paz_${S} reservó`, `/pacientes/${A}0`), // link a otra ficha (prefijo del id)
      ];
      const gone = [
        fx.A.notificationId, // link a la ficha (de la fixture)
        await bell("Nueva evolución", `/pacientes/${A}/historia`),
        await bell("Turno cancelado", `/pacientes/${A}?tab=turnos`),
        await bell("Turno cancelado", null, `Ana ${S} Paz_${S} canceló`),
        await bell(`Paz_${S} Ana ${S}, nuevo turno`, "/agenda"),
        await bell(`Ana ${S} P. reservó`, null), // nombre corto sin link: entra (A4 del informe)
      ];
      const r = await execute(fx);
      expect(r.ok).toBe(true);
      expect((await db.notification.findMany({ where: { id: { in: keep } }, select: { id: true } })).map((x) => x.id).sort()).toEqual([...keep].sort());
      expect(await db.notification.count({ where: { id: { in: gone } } })).toBe(0);
      // 6 del consultorio + la campana propia de la cuenta.
      if (r.ok) expect(r.data.result.scrubbed.notifications).toBe(gone.length + 1);
      await db.notification.deleteMany({ where: { id: { in: keep } } });
      await db.patient.delete({ where: { id: other.id } });
    },
    T_OUT
  );

  it(
    "[CF6-SUP-ZF1-2] ZA-2: los mails de OTRA ficha con la misma casilla (familia) quedan; los de esta ficha y los sin entidad se van",
    async () => {
      const fx = await fixture({ archived: true });
      const S = fx.sentinels.A;
      const T = fx.A.t;
      const other = await db.patient.create({
        data: { tenantId: T.tenantId, firstName: "Hermano", lastName: "Menor", email: `${S}@test.local` },
        select: { id: true },
      });
      const log = async (entity: string | null, entityId: string | null) =>
        (
          await db.emailLog.create({
            data: { tenantId: T.tenantId, kind: "booking_confirmation", toHash: emailToHash(`${S}@test.local`), toMasked: "zq***@test.local", entity, entityId, transport: "log", status: "sent" },
            select: { id: true },
          })
        ).id;
      const keep = [await log("Patient", other.id), await log("Booking", `bk-${uniqueSuffix()}`)];
      const gone = [...fx.A.emailLogIds, await log(null, null)];
      const r = await execute(fx);
      expect(r.ok).toBe(true);
      expect(await db.emailLog.count({ where: { id: { in: keep } } })).toBe(keep.length);
      expect(await db.emailLog.count({ where: { id: { in: gone } } })).toBe(0);
      // 3 de la ficha + el global de la cuenta (paso 11).
      if (r.ok) expect(r.data.result.scrubbed.emailLogs).toBe(gone.length + 1);
      await db.emailLog.deleteMany({ where: { id: { in: keep } } });
      await db.patient.delete({ where: { id: other.id } });
    },
    T_OUT
  );

  it(
    "[CF6-SUP-ZF1-3] ZA-3 (1): en Production sin PLATFORM_INBOX_EMAIL no se suprime (sin constancia); 0 cambios y ni el ban",
    async () => {
      const fx = await fixture({ archived: false });
      const hash = await scopeHash(fx.userId);
      const before = await snapshot(fx);
      const prevVercel = process.env.VERCEL_ENV;
      process.env.VERCEL_ENV = "production";
      delete process.env.PLATFORM_INBOX_EMAIL;
      try {
        const r = await execute(fx, { hash });
        expect(r).toEqual({ ok: false, code: "no_inbox", error: ERASURE_EXECUTE_COPY.no_inbox });
        expect(await snapshot(fx)).toEqual(before);
        expect(gotrue.calls).toEqual([]);
        // Fuera de Production (dev, E2E con la bandeja vacía, preview) sigue con un warn: la misma fixture se ejecuta.
        if (prevVercel === undefined) delete process.env.VERCEL_ENV;
        else process.env.VERCEL_ENV = prevVercel;
        expect(await execute(fx)).toMatchObject({ ok: true, data: { constancySent: false } });
        expect(mail.sent.filter((m) => m.kind === "privacy_erasure_platform")).toEqual([]);
      } finally {
        if (prevVercel === undefined) delete process.env.VERCEL_ENV;
        else process.env.VERCEL_ENV = prevVercel;
        process.env.PLATFORM_INBOX_EMAIL = INBOX;
      }
    },
    T_OUT
  );

  it(
    "[CF6-SUP-ZF1-4] ZA-3 (2)(3): la constancia lleva identidad y fechas; si no salió, «Reintentar limpieza» la manda una vez",
    async () => {
      const fx = await fixture({ archived: true });
      __setEmailTransportForTests(async (i) => {
        if (i.kind === "privacy_erasure_platform") {
          mail.sent.push(i);
          return { ok: false, transport: "resend", skipped: false, reason: "provider_error" };
        }
        return mail.transport(i);
      });
      const r = await execute(fx);
      expect(r).toMatchObject({ ok: true, data: { already: false, noticeSent: true, constancySent: false } });
      __setEmailTransportForTests(mail.transport);
      mail.sent.length = 0;

      const retry = await finalizePatientErasure(fx.requestId!);
      expect(retry).toEqual({ ok: true, data: { authDeleted: true, noticeSent: true, constancySent: true } });
      const req = await db.patientErasureRequest.findUniqueOrThrow({ where: { id: fx.requestId! } });
      expect(mail.sent.map((m) => [m.kind, m.to])).toEqual([["privacy_erasure_platform", INBOX]]);
      const text = mail.sent[0]!.text;
      expect(text).toContain(fx.requestId!);
      expect(text).toContain(fx.userId);
      expect(text).toContain("Identidad: link al email de la cuenta");
      expect(text).toMatch(/Confirmado: \d{1,2} de \w+ de \d{4}/);
      expect(text).toMatch(/Ejecutado: \d{1,2} de \w+ de \d{4}/);
      expect(text).not.toContain(fx.email);
      expect(req.identityVia).toBe("EMAIL_LINK");

      // Ya salió: el reintento no la repite.
      mail.sent.length = 0;
      expect(await finalizePatientErasure(fx.requestId!)).toEqual({ ok: true, data: { authDeleted: true, noticeSent: true, constancySent: true } });
      expect(mail.sent).toEqual([]);
    },
    T_OUT
  );

  it(
    "[CF6-SUP-ZF1-5] ZA-5: si el pedido se cierra mientras se archiva (S3), no hay ban de C-SUP6 ni supresión; la cuenta queda archivada",
    async () => {
      const fx = await fixture({ archived: false });
      const hash = await scopeHash(fx.userId);
      // La 1.ª llamada a Auth es el ban del archivado de S3 (después de su commit): ahí otro superadmin cierra el pedido.
      const orig = gotrue.updateUserById.bind(gotrue);
      let n = 0;
      gotrue.updateUserById = async (id, p) => {
        const out = await orig(id, p);
        n += 1;
        if (n === 1) {
          await db.patientErasureRequest.update({
            where: { id: fx.requestId! },
            data: { status: "CLOSED", closedAt: new Date(), closedByUserId: superId, closeReason: "withdrawn" },
          });
        }
        return out;
      };
      const r = await execute(fx, { hash });
      expect(r).toMatchObject({ ok: false, code: "not_confirmed" });
      expect(n).toBe(1);
      expect(await db.userProfile.findUniqueOrThrow({ where: { id: fx.userId }, select: { archivedReason: true } })).toEqual({ archivedReason: "platform" });
      expect(await db.patient.count({ where: { id: fx.A.patientId } })).toBe(1);
      expect(await db.platformAuditEvent.count({ where: { action: { startsWith: "platform.privacy." }, targetUserId: fx.userId } })).toBe(0);
    },
    T_OUT
  );
});
