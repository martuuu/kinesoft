/**
 * [GA-WA2-PLAT] Plataforma › WhatsApp de la tanda WA2 (diseño `wip-20/ga-wa2-design.md` §B «Plataforma (B7)», D-WA2-15),
 * contra Postgres real y el fake de Meta, dos roles.
 *
 * Qué se afirma:
 *  - la lectura da UNA FILA POR CUENTA (ya no deduplica por consultorio): la del consultorio, la del número propio de un
 *    profesional (con sus iniciales, nunca el nombre) y la vieja desconectada, cada una con SUS mensajes y plantillas
 *    sobre las 7 de `WA_TEMPLATE_KEYS`;
 *  - sin superadmin, ni la lectura ni las dos actions tocan nada;
 *  - «Forzar desconexión» exige motivo, deja la cuenta DISCONNECTED, cancela su cola (no la de la otra cuenta del mismo
 *    consultorio), borra la credencial y audita en el consultorio y en Plataforma con el motivo;
 *  - «Resincronizar plantillas» es idempotente con el fake: completa las que faltan y repetir no duplica;
 *  - en el DTO no aparece ningún teléfono completo ni el nombre del profesional.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { ForbiddenError } from "@/lib/session";
import { getPlatformWhatsAppOverview } from "@/lib/platform-whatsapp-read";
import { platformDisconnectWhatsApp, platformResyncWhatsAppTemplates } from "@/lib/platform-whatsapp-actions";
import { WA_TEMPLATE_KEYS } from "@/lib/whatsapp/types";
import { asUser } from "@/tests/helpers/actor";
import { ownerClient, createEphemeralTenant, addPractitioner, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { installFakeGraph, connectFakeWhatsApp, type FakeWhatsAppAccount, type InstalledFakeGraph } from "@/tests/helpers/whatsapp-fake";

const RUN = process.env.INTEGRATION === "1";
const DAY = 24 * 60 * 60 * 1000;
const HASH = "b".repeat(64);
const MASK = "+54 9 11 ****-0200";

describe.skipIf(!RUN)("[GA-WA2-PLAT] Plataforma › WhatsApp por cuenta", () => {
  let db: PrismaClient;
  let superId: string;
  let T: EphemeralTenant;
  let P: { userId: string; practitionerId: string };
  let pName: string;
  let clinic: FakeWhatsAppAccount;
  let prof: FakeWhatsAppAccount;
  let old: FakeWhatsAppAccount;
  let fake: InstalledFakeGraph;
  // El audit de Plataforma se acumula entre tests del mismo consultorio: cada test cuenta lo suyo desde acá.
  let t0: Date;

  async function wipe() {
    await db.whatsAppMessage.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppTemplate.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppCredential.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppAccount.deleteMany({ where: { tenantId: T.tenantId } });
  }

  let n = 0;
  function msg(accountId: string, status: string, extra: Record<string, unknown> = {}) {
    n++;
    const createdAt = new Date(Date.now() - 60_000);
    return {
      tenantId: T.tenantId,
      accountId,
      kind: "TEST" as const,
      trigger: "MANUAL" as const,
      status: status as never,
      idempotencyKey: `t:plat-${T.tenantId}-${n}`,
      templateName: "hello_world",
      toHash: HASH,
      toMasked: MASK,
      expiresAt: new Date(Date.now() + DAY),
      createdAt,
      ...(["SENT", "DELIVERED", "READ"].includes(status) ? { wamid: `wamid.plat.${T.tenantId}.${n}`, sentAt: createdAt } : {}),
      ...extra,
    };
  }

  beforeAll(async () => {
    db = ownerClient();
    superId = `test-user-${uniqueSuffix()}`;
    await db.userProfile.create({
      data: { id: superId, email: `${superId}@test.local`, fullName: "Super WA2-PLAT", isPlatformAdmin: true },
    });
    T = await createEphemeralTenant(db);
    P = await addPractitioner(db, T, "PRACTITIONER");
    pName = `Zulema ${uniqueSuffix()} Quiroga`;
    await db.userProfile.update({ where: { id: P.userId }, data: { fullName: pName } });
  });
  afterAll(async () => {
    if (!db) return;
    if (T) {
      await wipe();
      await T.cleanup();
    }
    // PlatformAuditEvent es solo inserción (trigger): sus filas quedan, como en el resto de las suites de Plataforma.
    await db.userProfile.deleteMany({ where: { id: superId } });
    await db.$disconnect();
  });

  beforeEach(async () => {
    t0 = new Date();
    fake = installFakeGraph();
    await wipe();
    old = await connectFakeWhatsApp(db, T, { status: "DISCONNECTED" });
    clinic = await connectFakeWhatsApp(db, T);
    prof = await connectFakeWhatsApp(db, T, { practitionerId: P.practitionerId, coexistence: true, templateStatus: "PENDING" });
    await db.whatsAppMessage.createMany({
      data: [
        msg(clinic.accountId, "READ"),
        msg(clinic.accountId, "FAILED", { failedAt: new Date(), errorCode: "rate_limit:131056" }),
        msg(clinic.accountId, "QUEUED"),
        msg(prof.accountId, "DELIVERED"),
        msg(prof.accountId, "QUEUED"),
        msg(prof.accountId, "QUEUED"),
      ],
    });
  });
  afterEach(() => {
    fake?.uninstall();
  });

  it("[GA-WA2-PLAT1] una fila por cuenta: consultorio, profesional con iniciales y la vieja desconectada", async () => {
    asUser(superId);
    const o = await getPlatformWhatsAppOverview();
    if (o.mode === "off" || !o.stats.available) throw new Error("se esperaba el detalle");
    const mine = o.stats.accounts.filter((r) => r.tenantId === T.tenantId);
    expect(mine).toHaveLength(3);

    const c = mine.find((r) => r.accountId === clinic.accountId)!;
    expect(c).toMatchObject({
      owner: { kind: "clinic" },
      coexistence: false,
      status: "ACTIVE",
      templatesApproved: WA_TEMPLATE_KEYS.length,
      templatesTotal: WA_TEMPLATE_KEYS.length,
      messages7d: { sent: 1, delivered: 1, read: 1, failed: 1, skipped: 0 },
      topErrors: [{ code: "rate_limit:131056", count: 1 }],
    });

    const p = mine.find((r) => r.accountId === prof.accountId)!;
    expect(p).toMatchObject({
      owner: { kind: "practitioner", initials: "ZQ" },
      coexistence: true,
      status: "ACTIVE",
      templatesApproved: 0,
      templatesTotal: 7,
      messages7d: { sent: 1, delivered: 1, read: 0, failed: 0, skipped: 0 },
      topErrors: [],
    });

    const d = mine.find((r) => r.accountId === old.accountId)!;
    expect(d.status).toBe("DISCONNECTED");
    expect(d.disconnectedAt).not.toBeNull();
    // Orden: dentro del consultorio, las vivas antes que la historia, y la del consultorio primero.
    expect(mine.map((r) => r.accountId)).toEqual([clinic.accountId, prof.accountId, old.accountId]);
  });

  it("[GA-WA2-PLAT2] sin superadmin: lectura y actions rebotan sin tocar nada", async () => {
    asUser(T.userId);
    await expect(getPlatformWhatsAppOverview()).rejects.toBeInstanceOf(ForbiddenError);
    await expect(platformDisconnectWhatsApp({ accountId: prof.accountId, reason: "Pedido del consultorio" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(platformResyncWhatsAppTemplates({ accountId: prof.accountId })).rejects.toBeInstanceOf(ForbiddenError);
    const acc = await db.whatsAppAccount.findUniqueOrThrow({ where: { id: prof.accountId }, select: { status: true } });
    expect(acc.status).toBe("ACTIVE");
    expect(await db.whatsAppMessage.count({ where: { accountId: prof.accountId, status: "QUEUED" } })).toBe(2);
  });

  it("[GA-WA2-PLAT3] forzar desconexión: cuenta cortada, su cola cancelada, credencial fuera y audit doble con motivo", async () => {
    asUser(superId);
    const reason = "Número dado de baja en Meta";
    const r = await platformDisconnectWhatsApp({ accountId: prof.accountId, reason });
    expect(r).toEqual({ ok: true, data: { cancelledMessages: 2 } });

    const acc = await db.whatsAppAccount.findUniqueOrThrow({ where: { id: prof.accountId }, select: { status: true, disconnectedByUserId: true } });
    expect(acc).toEqual({ status: "DISCONNECTED", disconnectedByUserId: superId });
    expect(await db.whatsAppMessage.count({ where: { accountId: prof.accountId, status: "CANCELLED" } })).toBe(2);
    expect(await db.whatsAppCredential.count({ where: { accountId: prof.accountId } })).toBe(0);
    // La otra cuenta del mismo consultorio sigue entera.
    expect(await db.whatsAppAccount.findUniqueOrThrow({ where: { id: clinic.accountId }, select: { status: true } })).toEqual({ status: "ACTIVE" });
    expect(await db.whatsAppMessage.count({ where: { accountId: clinic.accountId, status: "QUEUED" } })).toBe(1);

    const tenantAudit = await db.auditEvent.findFirst({
      where: { tenantId: T.tenantId, action: "whatsappAccount.disconnect", entityId: prof.accountId },
      select: { actorId: true, payload: true },
    });
    expect(tenantAudit?.actorId).toBe(superId);
    expect(tenantAudit?.payload).toMatchObject({ reason, cancelledMessages: 2 });
    const plat = await db.platformAuditEvent.findFirst({
      where: { tenantId: T.tenantId, action: "platform.whatsapp.disconnect", entityId: prof.accountId },
      select: { actorId: true, payload: true },
    });
    expect(plat?.actorId).toBe(superId);
    expect(plat?.payload).toMatchObject({ reason, kind: "practitioner", cancelledMessages: 2 });

    // Repetir: ya está desconectada.
    const again = await platformDisconnectWhatsApp({ accountId: prof.accountId, reason });
    expect(again.ok).toBe(false);
  });

  it("[GA-WA2-PLAT4] sin motivo (o muy corto) no desconecta", async () => {
    asUser(superId);
    for (const reason of ["", "  ", "ab"]) {
      const r = await platformDisconnectWhatsApp({ accountId: prof.accountId, reason });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.fieldErrors?.reason?.length).toBeGreaterThan(0);
    }
    expect(await db.whatsAppAccount.findUniqueOrThrow({ where: { id: prof.accountId }, select: { status: true } })).toEqual({ status: "ACTIVE" });
    expect(await db.platformAuditEvent.count({ where: { createdAt: { gte: t0 }, tenantId: T.tenantId, action: "platform.whatsapp.disconnect" } })).toBe(0);
  });

  it("[GA-WA2-PLAT5] resincronizar plantillas: completa las que faltan e idempotente", async () => {
    asUser(superId);
    // Una cuenta de antes de WA2: le faltan las dos de cancelación (en Meta ya están: el fake las aprovisionó).
    await db.whatsAppTemplate.deleteMany({ where: { accountId: clinic.accountId, key: { in: ["BOOKING_CANCELLED", "BOOKINGS_CANCELLED"] } } });
    const r1 = await platformResyncWhatsAppTemplates({ accountId: clinic.accountId });
    expect(r1).toEqual({ ok: true, data: { templates: WA_TEMPLATE_KEYS.length } });
    const r2 = await platformResyncWhatsAppTemplates({ accountId: clinic.accountId });
    expect(r2).toEqual({ ok: true, data: { templates: WA_TEMPLATE_KEYS.length } });
    expect(await db.whatsAppTemplate.count({ where: { accountId: clinic.accountId } })).toBe(WA_TEMPLATE_KEYS.length);
    expect(await db.platformAuditEvent.count({ where: { createdAt: { gte: t0 }, tenantId: T.tenantId, action: "platform.whatsapp.templates_resync", entityId: clinic.accountId } })).toBe(2);
  });

  it("[GA-WA2-PLAT6] resincronizar una cuenta desconectada o inexistente no hace nada", async () => {
    asUser(superId);
    const r = await platformResyncWhatsAppTemplates({ accountId: old.accountId });
    expect(r.ok).toBe(false);
    const r2 = await platformResyncWhatsAppTemplates({ accountId: "no-existe" });
    expect(r2.ok).toBe(false);
    const r3 = await platformResyncWhatsAppTemplates({ accountId: "" });
    expect(r3.ok).toBe(false);
    expect(await db.platformAuditEvent.count({ where: { createdAt: { gte: t0 }, tenantId: T.tenantId, action: "platform.whatsapp.templates_resync" } })).toBe(0);
  });

  it("[GA-WA2-PLAT7] el DTO no trae teléfonos completos ni el nombre del profesional", async () => {
    asUser(superId);
    const json = JSON.stringify(await getPlatformWhatsAppOverview());
    for (const acc of [clinic, prof, old]) {
      expect(json).not.toContain(acc.displayPhone);
      expect(json).not.toContain(acc.phoneNumberId);
      expect(json).not.toContain(acc.wabaId);
    }
    expect(json).not.toContain(pName);
    expect(json).not.toContain(P.practitionerId);
    expect(json).not.toContain(MASK);
    expect(json).not.toMatch(/displayPhone|phoneNumberId|toMasked|toHash|\+54/);
  });
});
