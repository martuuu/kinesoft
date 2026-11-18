/**
 * CF6c · LEG-UI (W3b; §36 Anexo C §C.4, C-LEG3 / L4; LEG-NOTICE-H3) · `getLegalNoticeStatus` (`lib/platform-legal-read.ts`),
 * la lectura de estado de Plataforma › Legales, con el símbolo REAL contra Postgres en los 3 roles (app, owner y service).
 * Solo se reemplazan la sesión de Supabase y `next/*` (integration-setup).
 *
 * Qué se afirma:
 *  - la barrera va ANTES de leer (quien no es superadmin rebota);
 *  - los conteos salen de las reservas `platform.legal.notice.sent` de ESA versión (L4) y de la entrega en `EmailLog`
 *    (`entity = 'LegalNotice'`, `entityId = "<versión>:<userId>"`, `kind = legal_update_notice`, `status = sent`): un mail
 *    fallido o de otra versión no cuenta como entregado; los reenvíos (`…retried`) no suman reservas;
 *  - `completedOn` es la fecha AR del `platform.legal.notice.completed` (la que el push B copia a
 *    `LEGAL_HISTORY.noticeCompletedOn`): un evento a las 23:30 de AR (02:30 UTC del día siguiente) da el día AR;
 *  - sin argumento lee la versión del repo (`LEGAL_NEXT`, hoy `draft`) y devuelve su estado;
 *  - sin PHI: el DTO tiene exactamente las claves de conteo y fecha;
 *  - [CF6-LEG-ZF1-1] (ZA-4): una reserva cuya cuenta ya no existe (suprimida: el paso 11 de C-SUP4 borra su `EmailLog`)
 *    cuenta como entregada, no como «sin entrega» fantasma.
 *
 * La base es compartida: cada caso usa versiones que ninguna otra suite escribe (2042-…) y la limpieza borra por versión
 * en modo réplica (`PlatformAuditEvent` es solo inserción).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getLegalNoticeStatus } from "@/lib/platform-legal-read";
import { auditPlatformGlobalInTx, type PlatformActorRef } from "@/lib/audit";
import { LEGAL_NEXT } from "@/lib/legal";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { asUser } from "@/tests/helpers/actor";
import { createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const V = { counts: "2042-01-01", other: "2042-02-01", done: "2042-03-01", gone: "2042-04-01" } as const;
const ALL_VERSIONS = Object.values(V);

describe.skipIf(!RUN)("[CF6-LEG-UR] estado del aviso de 15 días (getLegalNoticeStatus)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let S: string;
  /** Cuentas reales: desde ZA-4 la lectura distingue «sin entrega» de «la cuenta ya no existe». */
  const U: string[] = [];
  const actor = (): PlatformActorRef => ({ userId: S, email: `${S}@test.local`, homeTenantId: null });

  async function cleanup(): Promise<void> {
    await db.$transaction([
      db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
      db.$executeRaw`DELETE FROM "PlatformAuditEvent"
        WHERE (entity = 'LegalNotice' AND payload->>'version' = ANY(${ALL_VERSIONS}::text[]))
           OR "actorId" = ${S ?? "-"}`,
    ]);
    await db.$executeRaw`DELETE FROM "EmailLog"
      WHERE entity = 'LegalNotice' AND split_part("entityId", ':', 1) = ANY(${ALL_VERSIONS}::text[])`;
  }

  async function reserve(version: string, userId: string, action = "platform.legal.notice.sent", key?: string): Promise<void> {
    await db.$transaction((tx) =>
      auditPlatformGlobalInTx(tx, {
        actor: actor(),
        action: action as "platform.legal.notice.sent",
        entity: "LegalNotice",
        entityId: `${version}:${userId}`,
        targetUserId: userId,
        payload: { version, audience: "team" },
        idempotencyKey: key ?? `legal-notice:${version}:${userId}`,
      })
    );
  }

  async function mailLog(version: string, userId: string, status: "sent" | "failed"): Promise<void> {
    await db.emailLog.create({
      data: {
        kind: "legal_update_notice",
        toHash: "0".repeat(64),
        toMasked: "x***@test.local",
        entity: "LegalNotice",
        entityId: `${version}:${userId}`,
        transport: "test",
        status,
        actorId: S,
      },
    });
  }

  beforeAll(async () => {
    db = ownerClient();
    S = `test-user-legur-sa-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: S, email: `${S}@test.local`, fullName: "Soporte", isPlatformAdmin: true } });
    for (const n of [1, 2, 3]) {
      const id = `test-user-legur-u${n}-${uniqueSuffix()}`;
      await db.userProfile.create({ data: { id, email: `${id}@test.local`, fullName: "Persona" } });
      U.push(id);
    }
    A = await createEphemeralTenant(db);
    await cleanup();
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    await cleanup();
    await A?.cleanup();
    await db.userProfile.deleteMany({ where: { id: { in: [S, ...U] } } });
    await db.$disconnect();
  }, 120_000);

  beforeEach(() => {
    __rateLimitInternals.reset();
    asUser(S);
  });

  it("[CF6-LEG-UR1] sin superadmin rebota antes de leer (titular de un consultorio)", async () => {
    asUser(A.userId);
    await expect(getLegalNoticeStatus(V.counts)).rejects.toThrow();
    await expect(getLegalNoticeStatus()).rejects.toThrow();
  });

  it("[CF6-LEG-UR2] reservados / entregados / sin entrega por versión; fallidos, reenvíos y otras versiones no suman", async () => {
    const u = (n: number) => U[n - 1]!; // cuentas que existen: la lectura solo mira si existen (ZA-4), no las devuelve
    for (const n of [1, 2, 3]) await reserve(V.counts, u(n));
    await mailLog(V.counts, u(1), "sent");
    await mailLog(V.counts, u(2), "failed");
    await mailLog(V.counts, u(2), "sent"); // entregado al reintento: cuenta una vez
    await mailLog(V.counts, u(3), "failed");
    // Un reenvío de u3 (no es otra reserva) y una reserva de OTRA versión con su mail en sent.
    await reserve(V.counts, u(3), "platform.legal.notice.retried", `legal-notice-retry:${V.counts}:${u(3)}:1`);
    await reserve(V.other, u(1));
    await mailLog(V.other, u(1), "sent");

    const st = await getLegalNoticeStatus(V.counts);
    expect(st).toEqual({ version: V.counts, status: null, reserved: 3, delivered: 2, failedPending: 1, completedOn: null });
    expect(Object.keys(st).sort()).toEqual(["completedOn", "delivered", "failedPending", "reserved", "status", "version"]);

    const other = await getLegalNoticeStatus(V.other);
    expect(other).toMatchObject({ reserved: 1, delivered: 1, failedPending: 0, completedOn: null });
  });

  it("[CF6-LEG-UR3] completedOn = día AR del `completed` (23:30 de AR = 02:30 UTC del día siguiente)", async () => {
    await reserve(V.done, U[0]!);
    await mailLog(V.done, U[0]!, "sent");
    await db.$transaction((tx) =>
      auditPlatformGlobalInTx(tx, {
        actor: actor(),
        action: "platform.legal.notice.completed",
        entity: "LegalNotice",
        entityId: V.done,
        payload: { version: V.done },
        idempotencyKey: `legal-notice-completed:${V.done}`,
      })
    );
    // Fechar el evento (solo inserción: en réplica, como `[CF6-LEG-N8]`).
    await db.$transaction([
      db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
      db.$executeRaw`UPDATE "PlatformAuditEvent" SET "createdAt" = '2042-02-11 02:30:00'
        WHERE action = 'platform.legal.notice.completed' AND payload->>'version' = ${V.done}`,
    ]);
    const st = await getLegalNoticeStatus(V.done);
    expect(st).toMatchObject({ reserved: 1, delivered: 1, failedPending: 0, completedOn: "2042-02-10" });
  });

  it("[CF6-LEG-ZF1-1] ZA-4: la reserva de una cuenta suprimida cuenta como entregada (sin «sin entrega» fantasma)", async () => {
    // U[1] existe y su mail falló (pendiente de verdad); la otra cuenta ya no existe (C-SUP4 paso 11 se llevó su EmailLog).
    await reserve(V.gone, U[1]!);
    await mailLog(V.gone, U[1]!, "failed");
    await reserve(V.gone, `test-user-legur-borrada-${uniqueSuffix()}`);
    const st = await getLegalNoticeStatus(V.gone);
    expect(st).toMatchObject({ reserved: 2, delivered: 1, failedPending: 1, completedOn: null });
  });

  it("[CF6-LEG-UR4] sin argumento: la versión del repo (`LEGAL_NEXT`, hoy en borrador) con su estado", async () => {
    expect(LEGAL_NEXT?.status).toBe("draft");
    const st = await getLegalNoticeStatus();
    expect(st.version).toBe(LEGAL_NEXT!.version);
    expect(st.status).toBe("draft");
    // En borrador las actions se niegan: no puede haber reservas de la versión del repo.
    expect(st).toMatchObject({ reserved: 0, delivered: 0, failedPending: 0, completedOn: null });
    await expect(getLegalNoticeStatus("31/12/2042")).rejects.toThrow(/mal formada/);
  });
});
