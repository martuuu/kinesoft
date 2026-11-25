/**
 * GA · WA2 · W0a · sesión WA2-MIG (25-nov): M42c `20261125130000_ga_wa2_whatsapp_v2` (`wip-20/ga-wa2-design.md` §B «M42c»,
 * plan §13; ADR-062). Molde `wa-m15.test.ts`: corre igual en `test:integration` (kinesoft_app) y en `:owner` (BYPASSRLS);
 * todo lo que escribe va en una tx del owner que termina en ROLLBACK (`inTx`), y lo de la app baja el rol con `asApp`.
 *
 *   [GA-WA2-MIG1]  columnas y defaults (WhatsAppAccount 3, Tenant 4) + el archivo: ADD VALUE fuera de la tx, UN DROP INDEX
 *                  (excepción D-WA2-M1), el CHECK de temas recreado como superset y el sha256 = checksum del Docker.
 *   [GA-WA2-MIG2]  la FK compuesta rechaza un profesional de OTRO consultorio (23503) y no deja borrar al profesional con cuenta.
 *   [GA-WA2-MIG3]  dos cuentas vivas del consultorio → 23505.
 *   [GA-WA2-MIG4]  dos cuentas vivas del MISMO profesional → 23505.
 *   [GA-WA2-MIG5]  consultorio + 2 profesionales vivos en el mismo consultorio → OK.
 *   [GA-WA2-MIG6]  el mismo phoneNumberId (o wabaId) en dos cuentas vivas → 23505, aunque sean de alcances distintos (D-WA2-2).
 *   [GA-WA2-MIG7]  DISCONNECTED no cuenta en ninguno de los 4 parciales.
 *   [GA-WA2-MIG8]  CHECK de autoReplyMessage: NULL, 1..600 y no en blanco.
 *   [GA-WA2-MIG9]  CHECK de la cola: BOOKINGS_CANCELLED sin seriesCount → 23514; BOOKING_CANCELLED sin paciente u horario → 23514.
 *   [GA-WA2-MIG10] CHECK de Tenant: prendido ⇒ los tres sellos con versión válida; apagado con sellos (rastro) OK.
 *   [GA-WA2-MIG11] kinesoft_app: lee solo las cuentas de su consultorio (con las columnas nuevas) y no escribe; el consentimiento
 *                  por defecto sí lo escribe en SU Tenant (policy tenant_self_update), nunca en otro.
 *   [GA-WA2-MIG12] orden de los enums (los nuevos al final) y temas de ticket: WITHDRAWAL / CANCELLATION entran, uno inventado no.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { type Prisma, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asApp, attempt, columns, enumLabels, inTx } from "@/tests/helpers/migration-sql";
import {
  addPatient,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const NAME = "20261125130000_ga_wa2_whatsapp_v2";
const SQL_PATH = path.join(process.cwd(), "prisma", "migrations", NAME, "migration.sql");
type Tx = Prisma.TransactionClient;

let numSeq = 0;
/** Id numérico de Meta único por corrida (5..25 dígitos). */
const metaId = () => `${Date.now()}${String(++numSeq).padStart(4, "0")}`;
const hex64 = () => randomBytes(32).toString("hex");

type AccOpts = { practitionerId?: string | null; status?: "ACTIVE" | "SETUP" | "DISCONNECTED"; phoneNumberId?: string; wabaId?: string; autoReplyMessage?: string | null };
async function account(tx: Tx, tenantId: string, o: AccOpts = {}): Promise<string> {
  const id = `wa2-acc-${uniqueSuffix()}`;
  const status = o.status ?? "ACTIVE";
  await tx.$executeRaw`
    INSERT INTO "WhatsAppAccount" (id, "tenantId", "practitionerId", mode, "wabaId", "phoneNumberId", status, "setupStep",
      "autoReplyMessage", "connectedByUserId", "connectedAt", "disconnectedAt", "updatedAt")
    VALUES (${id}, ${tenantId}, ${o.practitionerId ?? null}, 'fake', ${o.wabaId ?? metaId()}, ${o.phoneNumberId ?? metaId()},
      ${status}::"WhatsAppAccountStatus", ${status === "ACTIVE" ? "DONE" : "TOKEN"}::"WhatsAppSetupStep", ${o.autoReplyMessage ?? null},
      'test-user', now(), CASE WHEN ${status} = 'DISCONNECTED' THEN now() END, now())`;
  return id;
}

type MsgOpts = { kind: string; patientId?: string | null; scheduled?: boolean; seriesCount?: number | null };
async function message(tx: Tx, tenantId: string, accountId: string, o: MsgOpts): Promise<string> {
  const id = `wa2-msg-${uniqueSuffix()}`;
  await tx.$executeRaw`
    INSERT INTO "WhatsAppMessage" (id, "tenantId", "accountId", kind, trigger, "idempotencyKey", "patientId", "bookingScheduledFor",
      "seriesCount", "templateName", "toHash", "toMasked", "expiresAt", "updatedAt")
    VALUES (${id}, ${tenantId}, ${accountId}, ${o.kind}::"WhatsAppMessageKind", 'AUTO', ${`bx:${randomUUID()}`}, ${o.patientId ?? null},
      CASE WHEN ${o.scheduled ?? true} THEN now() + interval '2 days' END, ${o.seriesCount ?? null}::int, 'cs_turno_cancelado_v1',
      ${hex64()}, '+54 9 11 ****-1234', now() + interval '1 day', now())`;
  return id;
}

describe.skipIf(!RUN)("[GA-WA2-MIG] M42c · WhatsApp v2, consentimiento por defecto y temas de LEGC", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let pA2: string; // segundo profesional de A
  let patientA: string;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    pA2 = (await addPractitioner(db, A)).practitionerId;
    patientA = await addPatient(db, A);
  });
  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await db?.$disconnect();
  });

  it("[GA-WA2-MIG1] columnas y defaults; el archivo: ADD VALUE fuera de la tx, un solo DROP INDEX, el CHECK de temas superset y el sha256 = checksum", async () => {
    expect(await columns(db, "WhatsAppAccount", ["practitionerId", "coexistence", "autoReplyMessage"])).toEqual({
      practitionerId: "text YES",
      coexistence: "bool NO false",
      autoReplyMessage: "text YES",
    });
    expect(await columns(db, "Tenant", ["waConsentDefault", "waConsentDefaultAt", "waConsentDefaultByUserId", "waConsentDefaultVersion"])).toEqual({
      waConsentDefault: "bool NO false",
      waConsentDefaultAt: "timestamp YES",
      waConsentDefaultByUserId: "text YES",
      waConsentDefaultVersion: "text YES",
    });
    // Los consultorios existentes quedan con el consentimiento por defecto APAGADO (DEFAULT false, solo catálogo).
    const t = await db.tenant.findUniqueOrThrow({ where: { id: A.tenantId }, select: { waConsentDefault: true, waConsentDefaultAt: true } });
    expect(t).toEqual({ waConsentDefault: false, waConsentDefaultAt: null });

    const raw = readFileSync(SQL_PATH, "utf8");
    const sql = raw.replace(/--[^\n]*/g, "");
    const begin = sql.indexOf("BEGIN;");
    // ADD VALUE ANTES del BEGIN (como M15): no puede ir en la misma tx que lo usa.
    expect(sql.slice(0, begin).match(/ALTER TYPE "\w+" ADD VALUE IF NOT EXISTS '\w+';/g)).toHaveLength(4);
    expect(sql.slice(begin)).not.toMatch(/ADD VALUE/);
    expect(sql).toMatch(/SET LOCAL lock_timeout = '5s';/);
    expect(sql.trimEnd().endsWith("COMMIT;")).toBe(true);
    // DROP: el índice aprobado (D-WA2-M1) y el CHECK de temas que se recrea (superset). Nada más.
    expect(sql.match(/\bDROP\b/g)).toHaveLength(2);
    expect(sql).toContain(`DROP INDEX "WhatsAppAccount_tenant_live_key";`);
    expect(sql).toContain(`DROP CONSTRAINT "SupportThread_topic_check",`);
    expect(sql).toContain(`"topic" IN ('SITE_PRO','SITE_REQUEST','WITHDRAWAL','CANCELLATION')`);
    expect(sql).not.toMatch(/SET NOT NULL|UPDATE "|DELETE FROM|CREATE POLICY|CONCURRENTLY/);
    // Tenant AL FINAL (tabla caliente).
    expect(sql.lastIndexOf(`ALTER TABLE "Tenant"`)).toBeGreaterThan(sql.lastIndexOf(`ALTER TABLE "SupportThread"`));
    const [ck] = await db.$queryRaw<{ c: string }[]>`
      SELECT checksum AS c FROM _prisma_migrations WHERE migration_name = ${NAME} AND finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    expect(ck?.c).toBe(createHash("sha256").update(readFileSync(SQL_PATH)).digest("hex"));
  });

  it("[GA-WA2-MIG2] la FK compuesta rechaza un profesional de otro consultorio (23503) y es RESTRICT al borrarlo", async () => {
    await inTx(db, async (tx) => {
      // El profesional de B en una cuenta de A: (practitionerId, tenantId) no existe en Practitioner.
      expect((await attempt(tx, () => account(tx, A.tenantId, { practitionerId: B.practitionerId }))).code).toBe("23503");
      expect((await attempt(tx, () => account(tx, A.tenantId, { practitionerId: "no-existe" }))).code).toBe("23503");
      expect((await attempt(tx, () => account(tx, A.tenantId, { practitionerId: A.practitionerId }))).code).toBe("OK");
      expect((await attempt(tx, () => tx.$executeRaw`DELETE FROM "Practitioner" WHERE id = ${A.practitionerId}`)).code).toBe("23503");
    });
  });

  it("[GA-WA2-MIG3] dos cuentas vivas del consultorio → 23505", async () => {
    await inTx(db, async (tx) => {
      await account(tx, A.tenantId);
      expect((await attempt(tx, () => account(tx, A.tenantId, { status: "SETUP" }))).code).toBe("23505");
      // Otro consultorio no choca.
      expect((await attempt(tx, () => account(tx, B.tenantId))).code).toBe("OK");
    });
  });

  it("[GA-WA2-MIG4] dos cuentas vivas del mismo profesional → 23505", async () => {
    await inTx(db, async (tx) => {
      await account(tx, A.tenantId, { practitionerId: pA2 });
      const dup = await attempt(tx, () => account(tx, A.tenantId, { practitionerId: pA2, status: "SETUP" }));
      expect(dup.code).toBe("23505");
      expect(dup.message).toMatch(/WhatsAppAccount_tenant_practitioner_live_key|23505/);
    });
  });

  it("[GA-WA2-MIG5] consultorio + 2 profesionales vivos en el mismo consultorio → OK", async () => {
    await inTx(db, async (tx) => {
      expect((await attempt(tx, () => account(tx, A.tenantId))).code).toBe("OK");
      expect((await attempt(tx, () => account(tx, A.tenantId, { practitionerId: A.practitionerId }))).code).toBe("OK");
      expect((await attempt(tx, () => account(tx, A.tenantId, { practitionerId: pA2, status: "SETUP" }))).code).toBe("OK");
      const [{ n }] = await tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM "WhatsAppAccount" WHERE "tenantId" = ${A.tenantId} AND status <> 'DISCONNECTED'`;
      expect(n).toBe(3);
    });
  });

  it("[GA-WA2-MIG6] el mismo número o WABA en dos cuentas vivas → 23505 (global, aunque sean consultorio y profesional)", async () => {
    await inTx(db, async (tx) => {
      const phone = metaId();
      const waba = metaId();
      await account(tx, A.tenantId, { phoneNumberId: phone, wabaId: waba });
      expect((await attempt(tx, () => account(tx, A.tenantId, { practitionerId: pA2, phoneNumberId: phone }))).code).toBe("23505");
      expect((await attempt(tx, () => account(tx, B.tenantId, { phoneNumberId: phone }))).code).toBe("23505");
      expect((await attempt(tx, () => account(tx, A.tenantId, { practitionerId: pA2, wabaId: waba }))).code).toBe("23505");
    });
  });

  it("[GA-WA2-MIG7] DISCONNECTED no cuenta: libera el consultorio, el profesional, el número y el WABA", async () => {
    await inTx(db, async (tx) => {
      const phone = metaId();
      const waba = metaId();
      await account(tx, A.tenantId, { status: "DISCONNECTED", phoneNumberId: phone, wabaId: waba });
      await account(tx, A.tenantId, { status: "DISCONNECTED", practitionerId: pA2 });
      await account(tx, A.tenantId, { status: "DISCONNECTED", practitionerId: pA2 });
      expect((await attempt(tx, () => account(tx, A.tenantId, { phoneNumberId: phone, wabaId: waba }))).code).toBe("OK");
      expect((await attempt(tx, () => account(tx, A.tenantId, { practitionerId: pA2 }))).code).toBe("OK");
    });
  });

  it("[GA-WA2-MIG8] CHECK de autoReplyMessage: NULL, 1..600 y no en blanco", async () => {
    await inTx(db, async (tx) => {
      for (const bad of ["", "   ", "\n\t ", "x".repeat(601)]) {
        expect((await attempt(tx, () => account(tx, B.tenantId, { autoReplyMessage: bad }))).code, JSON.stringify(bad.slice(0, 5))).toBe("23514");
      }
      expect((await attempt(tx, () => account(tx, B.tenantId, { autoReplyMessage: "x".repeat(600) }))).code).toBe("OK");
      const acc = await account(tx, A.tenantId, { autoReplyMessage: "Hola, escribinos al {telefono}." });
      expect(await tx.$executeRaw`UPDATE "WhatsAppAccount" SET "autoReplyMessage" = NULL WHERE id = ${acc}`).toBe(1);
    });
  });

  it("[GA-WA2-MIG9] CHECK de la cola: BOOKINGS_CANCELLED sin seriesCount → 23514; BOOKING_CANCELLED sin paciente u horario → 23514", async () => {
    await inTx(db, async (tx) => {
      const acc = await account(tx, A.tenantId);
      const lot = (seriesCount: number | null) => attempt(tx, () => message(tx, A.tenantId, acc, { kind: "BOOKINGS_CANCELLED", patientId: patientA, seriesCount }));
      expect((await lot(null)).code).toBe("23514");
      expect((await lot(1)).code).toBe("23514");
      expect((await lot(501)).code).toBe("23514");
      expect((await lot(2)).code).toBe("OK");
      expect((await lot(500)).code).toBe("OK");
      const one = (o: Partial<MsgOpts>) => attempt(tx, () => message(tx, A.tenantId, acc, { kind: "BOOKING_CANCELLED", ...o }));
      expect((await one({ patientId: null })).code).toBe("23514");
      expect((await one({ patientId: patientA, scheduled: false })).code).toBe("23514");
      expect((await one({ patientId: patientA })).code).toBe("OK");
      expect((await attempt(tx, () => message(tx, A.tenantId, acc, { kind: "BOOKINGS_CANCELLED", patientId: null, seriesCount: 3 }))).code).toBe("23514");
      // Los tipos de M15 no cambian (refs_check intacto): BOOKINGS_UPDATED sigue exigiendo seriesCount.
      expect((await attempt(tx, () => message(tx, A.tenantId, acc, { kind: "BOOKINGS_UPDATED", patientId: patientA }))).code).toBe("23514");
    });
  });

  it("[GA-WA2-MIG10] CHECK de Tenant: prendido exige los tres sellos y una versión válida; apagado con sellos es rastro", async () => {
    await inTx(db, async (tx) => {
      const set = (on: boolean, at: boolean, by: string | null, v: string | null) =>
        attempt(tx, () => tx.$executeRaw`
          UPDATE "Tenant" SET "waConsentDefault" = ${on}, "waConsentDefaultAt" = CASE WHEN ${at} THEN now() END,
            "waConsentDefaultByUserId" = ${by}, "waConsentDefaultVersion" = ${v} WHERE id = ${A.tenantId}`);
      expect((await set(true, false, null, null)).code).toBe("23514");
      expect((await set(true, true, null, "wa-default-2026-11-v1")).code).toBe("23514");
      expect((await set(true, false, A.userId, "wa-default-2026-11-v1")).code).toBe("23514");
      expect((await set(true, true, A.userId, null)).code).toBe("23514");
      expect((await set(true, true, A.userId, "WA Default")).code).toBe("23514");
      expect((await set(true, true, A.userId, "x".repeat(33))).code).toBe("23514");
      expect((await set(true, true, A.userId, "wa-default-2026-11-v1")).code).toBe("OK");
      // Apagar no borra los sellos (rastro) y apagado sin sellos también vale.
      expect((await set(false, true, A.userId, "wa-default-2026-11-v1")).code).toBe("OK");
      expect((await set(false, false, null, null)).code).toBe("OK");
    });
  });

  it("[GA-WA2-MIG11] kinesoft_app: lee solo lo suyo (con las columnas nuevas) y no escribe cuentas; el consentimiento por defecto, solo en su Tenant", async () => {
    await inTx(db, async (tx) => {
      const accA = await account(tx, A.tenantId, { practitionerId: pA2, autoReplyMessage: "Respuesta de A" });
      const accB = await account(tx, B.tenantId);
      await asApp(tx, A.tenantId);
      const seen = await tx.$queryRaw<{ id: string; p: string | null; x: boolean; r: string | null }[]>`
        SELECT id, "practitionerId" AS p, coexistence AS x, "autoReplyMessage" AS r FROM "WhatsAppAccount" WHERE id IN (${accA}, ${accB})`;
      expect(seen).toEqual([{ id: accA, p: pA2, x: false, r: "Respuesta de A" }]);
      // TENANT_READONLY (M15) sigue: ni INSERT (42501) ni UPDATE (0 filas), aun lo propio y aun las columnas nuevas.
      expect((await attempt(tx, () => account(tx, A.tenantId, { practitionerId: A.practitionerId }))).code).toBe("42501");
      expect(await tx.$executeRaw`UPDATE "WhatsAppAccount" SET "autoReplyMessage" = 'otra', coexistence = true WHERE id = ${accA}`).toBe(0);
      // El consentimiento por defecto lo escribe la app en SU consultorio (tenant_self_update, `setWhatsAppConsentDefault`).
      expect(await tx.$executeRaw`
        UPDATE "Tenant" SET "waConsentDefault" = true, "waConsentDefaultAt" = now(), "waConsentDefaultByUserId" = ${A.userId},
          "waConsentDefaultVersion" = 'wa-default-2026-11-v1' WHERE id = ${A.tenantId}`).toBe(1);
      expect(await tx.$executeRaw`
        UPDATE "Tenant" SET "waConsentDefault" = true, "waConsentDefaultAt" = now(), "waConsentDefaultByUserId" = ${A.userId},
          "waConsentDefaultVersion" = 'wa-default-2026-11-v1' WHERE id = ${B.tenantId}`).toBe(0);
    });
  });

  it("[GA-WA2-MIG12] enums con los valores nuevos AL FINAL y temas de ticket: WITHDRAWAL / CANCELLATION entran, uno inventado no", async () => {
    expect(await enumLabels(db, ["WhatsAppTemplateKey", "WhatsAppMessageKind"])).toEqual({
      WhatsAppTemplateKey: ["BOOKING_CREATED", "BOOKING_MOVED", "BOOKINGS_UPDATED", "BOOKING_REMINDER", "DOCUMENT_SHARED", "BOOKING_CANCELLED", "BOOKINGS_CANCELLED"],
      WhatsAppMessageKind: [
        "BOOKING_CREATED", "BOOKING_MOVED", "BOOKINGS_UPDATED", "BOOKING_REMINDER", "DOCUMENT_SHARED", "TEST", "REPLY", "BOOKING_CANCELLED", "BOOKINGS_CANCELLED",
      ],
    });
    await inTx(db, async (tx) => {
      const lead = (topic: string | null) =>
        attempt(tx, () =>
          tx.supportThread.create({
            data: { kind: "LEAD", subject: "Pedido · WA2-MIG", leadName: "Test", leadEmail: `wa2-${uniqueSuffix()}@test.local`, source: "LANDING", topic },
          })
        );
      for (const topic of ["WITHDRAWAL", "CANCELLATION", "SITE_PRO", null]) expect((await lead(topic)).code, String(topic)).toBe("OK");
      for (const topic of ["REFUND", "withdrawal", ""]) {
        const bad = await lead(topic);
        expect(bad.message, topic).toMatch(/SupportThread_topic_check|23514/);
      }
      // Hilo TENANT con tema nuevo también lo acepta la base (la regla tema ↔ hilo la aplica el escritor, no el CHECK).
      expect((await attempt(tx, () =>
        tx.supportThread.create({
          data: { kind: "TENANT", tenantId: A.tenantId, subject: "Baja · WA2-MIG", createdById: A.userId, source: "TENANT_SUPPORT", topic: "CANCELLATION" },
        })
      )).code).toBe("OK");
    });
  });
});
