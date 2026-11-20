/**
 * [GA-SIT-G1..G5, G7..G9] Otorgamientos del Sitio desde Plataforma (diseño GA corrida 6 §4.1, §4.9, §8 «W1b»; C-SIT1,
 * C-SIT2, C-SIT10, C-SIT16; SIT-D §7.1-§7.2).
 *
 * Corren las actions REALES de `lib/platform-site-grants.ts` (y por ellas el escritor único
 * `lib/site-grants-internal.ts`) contra Postgres, con `requirePlatformAdmin` real. Solo se mockean la sesión de Supabase,
 * `next/headers` y `next/cache` (integration-setup.ts) y el step-up de 2FA que pide la clave `billing.write` (riesgo
 * alto: la dependencia, no la action). Se corre con los dos roles (`kinesoft_app` con RLS y el owner BYPASSRLS de
 * prod): Plataforma va por el canal service, así que el resultado tiene que ser el mismo.
 * Las aserciones son sobre las FILAS (`TenantSiteGrant`, `TenantSite`, `AuditEvent`, `PlatformAuditEvent`).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { revalidatePathSpy, revalidateTagSpy } from "@/tests/helpers/integration-setup";

vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

const RUN = process.env.INTEGRATION === "1";
const SITES = "global:sites";
const actions = () => import("@/lib/platform-site-grants");

describe.skipIf(!RUN)("[GA-SIT-G] otorgamientos del Sitio (Plataforma)", () => {
  let db: PrismaClient;
  /** Sin sitio. */
  let A: EphemeralTenant;
  /** Con LEGACY del backfill y diseño clásico. */
  let B: EphemeralTenant;
  /** Consultorio con bonificación (G7). */
  let C: EphemeralTenant;
  /** Superadmin (su home). */
  let S: EphemeralTenant;

  const grants = (tenantId: string) => db.tenantSiteGrant.findMany({ where: { tenantId }, orderBy: { createdAt: "asc" } });
  const site = (tenantId: string) => db.tenantSite.findUnique({ where: { tenantId } });
  const audits = (tenantId: string, action: string) =>
    Promise.all([
      db.auditEvent.count({ where: { tenantId, action } }),
      db.platformAuditEvent.count({ where: { tenantId, action } }),
    ]);

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    B = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    C = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    S = await createEphemeralTenant(db);
    await db.userProfile.update({ where: { id: S.userId }, data: { isPlatformAdmin: true } });
    // B: lo que deja el backfill de M42 (D-GA-5) para un sitio ya publicado, con su diseño clásico (template NULL).
    await db.$executeRaw`INSERT INTO "TenantSiteGrant" ("id","tenantId","source","note","updatedAt")
      VALUES (${"sitegrant_legacy_" + B.tenantId}, ${B.tenantId}, 'LEGACY', 'Sitio publicado antes de los niveles (D-GA-5)', now())`;
    await db.tenantSite.create({ data: { tenantId: B.tenantId } });
  });

  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await C?.cleanup();
    await S?.cleanup();
    await db?.$disconnect();
  });

  beforeEach(() => {
    revalidateTagSpy.mockClear();
    revalidatePathSpy.mockClear();
  });

  it("[GA-SIT-G4] sin superadmin → rechazado y nada escrito (leer, otorgar, fin y revocar)", async () => {
    const m = await actions();
    asUser(A.userId); // OWNER del consultorio: no es superadmin
    await expect(m.grantTenantSite({ tenantId: A.tenantId, source: "PLATFORM" })).rejects.toThrow();
    await expect(m.getTenantSiteGrants(A.tenantId)).rejects.toThrow();
    await expect(m.listSiteGrantsToReview()).rejects.toThrow();
    await expect(
      m.revokeTenantSiteGrant({ tenantId: B.tenantId, grantId: `sitegrant_legacy_${B.tenantId}`, expectedUpdatedAt: new Date().toISOString(), reason: "Probando" })
    ).rejects.toThrow();
    expect(await grants(A.tenantId)).toHaveLength(0);
    expect((await grants(B.tenantId))[0].revokedAt).toBeNull();
    expect(revalidateTagSpy).not.toHaveBeenCalled();
  });

  it("[GA-SIT-G5] [GA-SIT-G2] otorgar limpia el pedido y deja estilo («Precisa» si el pedido no está disponible)", async () => {
    const m = await actions();
    // El pedido de «Pedir el Sitio» (lo escribe SIT-S): un estilo que todavía no se construye (recorte del 21-nov).
    await db.tenantSite.create({
      data: {
        tenantId: A.tenantId,
        requestedAt: new Date(),
        requestedPayment: "ONE_TIME",
        requestedTemplate: "EDITORIAL",
        requestedByUserId: A.userId,
        requestThreadId: "thread_x",
      },
    });
    asUser(S.userId);
    const r = await m.grantTenantSite({ tenantId: A.tenantId, source: "PURCHASE", amount: "149.000", note: "Transferencia" });
    expect(r).toMatchObject({ ok: true, data: { changed: true } });
    const [g] = await grants(A.tenantId);
    expect(g).toMatchObject({ source: "PURCHASE", amountCents: 14_900_000, note: "Transferencia", grantedByUserId: S.userId, endsAt: null, revokedAt: null });
    expect(await site(A.tenantId)).toMatchObject({
      template: "PRECISA",
      requestedAt: null,
      requestedPayment: null,
      requestedTemplate: null,
      requestedByUserId: null,
      requestThreadId: null,
    });
    expect(await audits(A.tenantId, "platform.site.grant")).toEqual([1, 1]);
    expect(revalidateTagSpy.mock.calls.map((c) => c[0])).toContain(SITES);
    expect(revalidatePathSpy.mock.calls.map((c) => c[0])).toContain(`/${A.slug}`);
  });

  it("[GA-SIT-G2] con LEGACY vivo, otorgar otro origen deja el diseño clásico (template NULL)", async () => {
    const m = await actions();
    asUser(S.userId);
    expect(await m.grantTenantSite({ tenantId: B.tenantId, source: "PLATFORM" })).toMatchObject({ ok: true, data: { changed: true } });
    expect((await site(B.tenantId))?.template).toBeNull();
    expect((await grants(B.tenantId)).map((g) => g.source).sort()).toEqual(["LEGACY", "PLATFORM"]);
  });

  it("[GA-SIT-G1] otorgar dos veces el mismo origen = una fila (también a la vez); el repetido no audita ni revalida", async () => {
    const m = await actions();
    asUser(S.userId);
    const [r1, r2] = await Promise.all([
      m.grantTenantSite({ tenantId: C.tenantId, source: "PLATFORM" }),
      m.grantTenantSite({ tenantId: C.tenantId, source: "PLATFORM" }),
    ]);
    expect([r1, r2].every((r) => r.ok)).toBe(true);
    expect((await grants(C.tenantId)).filter((g) => g.source === "PLATFORM")).toHaveLength(1);
    expect(await audits(C.tenantId, "platform.site.grant")).toEqual([1, 1]);

    revalidateTagSpy.mockClear();
    expect(await m.grantTenantSite({ tenantId: C.tenantId, source: "PLATFORM" })).toMatchObject({ ok: true, data: { changed: false } });
    expect((await grants(C.tenantId)).filter((g) => g.source === "PLATFORM")).toHaveLength(1);
    expect(await audits(C.tenantId, "platform.site.grant")).toEqual([1, 1]);
    expect(revalidateTagSpy).not.toHaveBeenCalled();
  });

  it("[GA-SIT-G3] fin, restauración y revocación auditados en el consultorio afectado; revocar no borra", async () => {
    const m = await actions();
    asUser(S.userId);
    const g = (await grants(C.tenantId)).find((x) => x.source === "PLATFORM")!;

    // Poner fecha de fin (cortesía hasta el 31/12/2099).
    const e = await m.setTenantSiteGrantEnd({ tenantId: C.tenantId, grantId: g.id, expectedUpdatedAt: g.updatedAt.toISOString(), endsOn: "2099-12-31" });
    expect(e).toMatchObject({ ok: true, data: { changed: true } });
    let row = await db.tenantSiteGrant.findUniqueOrThrow({ where: { id: g.id } });
    expect(row.endsAt?.toISOString()).toBe("2100-01-01T03:00:00.000Z");
    expect(row.endsReason).toBe("MANUAL");
    expect(await audits(C.tenantId, "platform.site.end")).toEqual([1, 1]);
    expect(revalidateTagSpy.mock.calls.map((c) => c[0])).toContain(SITES);

    // CAS: con el sello viejo → «otro cambio», nada escrito.
    const stale = await m.setTenantSiteGrantEnd({ tenantId: C.tenantId, grantId: g.id, expectedUpdatedAt: g.updatedAt.toISOString(), endsOn: null });
    expect(stale).toMatchObject({ ok: false });
    expect((await db.tenantSiteGrant.findUniqueOrThrow({ where: { id: g.id } })).endsAt).not.toBeNull();

    // Quitar la fecha = restaurar.
    const back = await m.setTenantSiteGrantEnd({ tenantId: C.tenantId, grantId: g.id, expectedUpdatedAt: row.updatedAt.toISOString(), endsOn: null });
    expect(back).toMatchObject({ ok: true, data: { changed: true } });
    row = await db.tenantSiteGrant.findUniqueOrThrow({ where: { id: g.id } });
    expect(row).toMatchObject({ endsAt: null, endsReason: null });
    expect(await audits(C.tenantId, "platform.site.restore")).toEqual([1, 1]);

    // El id de un otorgamiento de OTRO consultorio no se toca (filtro a mano por tenantId: canal service).
    const cross = await m.revokeTenantSiteGrant({ tenantId: A.tenantId, grantId: g.id, expectedUpdatedAt: row.updatedAt.toISOString(), reason: "Cruzado" });
    expect(cross).toMatchObject({ ok: false });
    expect((await db.tenantSiteGrant.findUniqueOrThrow({ where: { id: g.id } })).revokedAt).toBeNull();

    // Revocar con motivo: la fila queda (nada se borra en duro) con el trío completo.
    const rv = await m.revokeTenantSiteGrant({ tenantId: C.tenantId, grantId: g.id, expectedUpdatedAt: row.updatedAt.toISOString(), reason: "  Cortesía cargada por error  " });
    expect(rv).toMatchObject({ ok: true, data: { changed: true } });
    row = await db.tenantSiteGrant.findUniqueOrThrow({ where: { id: g.id } });
    expect(row).toMatchObject({ revokedReason: "Cortesía cargada por error", revokedByUserId: S.userId });
    expect(row.revokedAt).not.toBeNull();
    const [local, global] = await audits(C.tenantId, "platform.site.revoke");
    expect([local, global]).toEqual([1, 1]);
    // [GA-C6-ZF-7] (C6-ZA-7): el motivo es texto libre y vive en la fila; la auditoría (las dos) lleva solo su largo.
    const revokeRows = [
      ...(await db.auditEvent.findMany({ where: { tenantId: C.tenantId, action: "platform.site.revoke" } })),
      ...(await db.platformAuditEvent.findMany({ where: { tenantId: C.tenantId, action: "platform.site.revoke" } })),
    ];
    for (const ev of revokeRows) {
      expect(JSON.stringify(ev)).not.toContain("Cortesía cargada por error");
      expect(JSON.stringify(ev)).toContain('"reasonLength":26');
    }

    // Revocada no se le pone fecha; otorgar de nuevo crea otra fila (la revocada queda como historia).
    expect(await m.setTenantSiteGrantEnd({ tenantId: C.tenantId, grantId: g.id, expectedUpdatedAt: row.updatedAt.toISOString(), endsOn: "2099-12-31" })).toMatchObject({ ok: false });
    expect(await m.grantTenantSite({ tenantId: C.tenantId, source: "PLATFORM" })).toMatchObject({ ok: true, data: { changed: true } });
    expect((await grants(C.tenantId)).filter((x) => x.source === "PLATFORM")).toHaveLength(2);
  });

  it("[GA-SIT-G8] compra con monto negativo, monto en una cortesía, o fin a lo comprado → rechazado y nada escrito", async () => {
    const m = await actions();
    asUser(S.userId);
    const before = await grants(C.tenantId);
    expect(await m.grantTenantSite({ tenantId: C.tenantId, source: "PURCHASE", amount: "-149.000" })).toMatchObject({ ok: false });
    expect(await m.grantTenantSite({ tenantId: C.tenantId, source: "PLATFORM", amount: "149.000" })).toMatchObject({ ok: false });
    expect(await m.grantTenantSite({ tenantId: C.tenantId, source: "PLATFORM", endsOn: "2001-01-01" })).toMatchObject({ ok: false });
    expect(await grants(C.tenantId)).toEqual(before);

    // Lo comprado y lo que ya se tenía no vencen: solo se revocan (TenantSiteGrant_permanent_check).
    const purchase = (await grants(A.tenantId)).find((x) => x.source === "PURCHASE")!;
    expect(
      await m.setTenantSiteGrantEnd({ tenantId: A.tenantId, grantId: purchase.id, expectedUpdatedAt: purchase.updatedAt.toISOString(), endsOn: "2099-12-31" })
    ).toMatchObject({ ok: false });
    expect((await db.tenantSiteGrant.findUniqueOrThrow({ where: { id: purchase.id } })).endsAt).toBeNull();

    // El escritor mismo (lo que llamará BIL) rechaza un monto fuera de una compra, aunque el caller saltee el schema.
    const { grantSiteInTx } = await import("@/lib/site-grants-internal");
    const { prismaService } = await import("@/lib/db");
    await expect(
      prismaService.$transaction((tx) =>
        grantSiteInTx(tx, { tenantId: C.tenantId, source: "ANNUAL_BONUS", amountCents: 100, actor: { userId: S.userId, email: null, homeTenantId: null } })
      )
    ).rejects.toThrow();
    expect((await grants(C.tenantId)).some((x) => x.source === "ANNUAL_BONUS")).toBe(false);
  });

  it("[GA-SIT-G7] bonificación viva + Individual → Base; de vuelta en Consultorio → Sitio, sin que nadie escriba", async () => {
    const m = await actions();
    asUser(S.userId);
    // C: se revoca la cortesía vigente para que la bonificación sea lo único.
    const live = (await grants(C.tenantId)).find((x) => x.source === "PLATFORM" && x.revokedAt === null)!;
    await m.revokeTenantSiteGrant({ tenantId: C.tenantId, grantId: live.id, expectedUpdatedAt: live.updatedAt.toISOString(), reason: "Pasa a bonificación" });
    expect(await m.grantTenantSite({ tenantId: C.tenantId, source: "ANNUAL_BONUS" })).toMatchObject({ ok: true, data: { changed: true } });

    const view = async () => {
      const r = await m.getTenantSiteGrants(C.tenantId);
      if (!r.ok) throw new Error(r.error);
      return r.data;
    };
    expect((await view()).status).toMatchObject({ tier: "SITIO", source: "ANNUAL_BONUS", paused: null });
    const snapshot = await grants(C.tenantId);

    await db.tenant.update({ where: { id: C.tenantId }, data: { saasPlan: "INDIVIDUAL" } });
    expect((await view()).status).toMatchObject({ tier: "BASE", source: null, paused: "plan", bonusPaused: "plan", hadSite: true });
    const review = await m.listSiteGrantsToReview();
    expect(review.ok && review.data.find((x) => x.tenantId === C.tenantId)).toMatchObject({ kind: "bonus_paused", reason: "plan" });

    await db.tenant.update({ where: { id: C.tenantId }, data: { saasPlan: "CONSULTORIO" } });
    expect((await view()).status).toMatchObject({ tier: "SITIO", source: "ANNUAL_BONUS", paused: null });
    // C-SIT2 / C-SIT1: nadie escribió nada para que cayera ni para que volviera.
    expect(await grants(C.tenantId)).toEqual(snapshot);
  });

  it("[GA-SIT-G9] la lista «para revisar» trae las cortesías que vencen en 30 días, no las lejanas", async () => {
    const m = await actions();
    asUser(S.userId);
    const g = (await grants(B.tenantId)).find((x) => x.source === "PLATFORM")!;
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    expect(
      await m.setTenantSiteGrantEnd({ tenantId: B.tenantId, grantId: g.id, expectedUpdatedAt: g.updatedAt.toISOString(), endsOn: soon })
    ).toMatchObject({ ok: true });
    let review = await m.listSiteGrantsToReview();
    expect(review.ok && review.data.find((x) => x.tenantId === B.tenantId)).toMatchObject({ kind: "courtesy_ending", until: soon, grantId: g.id });

    const row = await db.tenantSiteGrant.findUniqueOrThrow({ where: { id: g.id } });
    await m.setTenantSiteGrantEnd({ tenantId: B.tenantId, grantId: g.id, expectedUpdatedAt: row.updatedAt.toISOString(), endsOn: "2099-12-31" });
    review = await m.listSiteGrantsToReview();
    expect(review.ok && review.data.some((x) => x.tenantId === B.tenantId)).toBe(false);
  });
});
