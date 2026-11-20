/**
 * [GA-SIT-UP6] Plataforma › Sitios, «Consultorios listados» (`components/plataforma/sites/load-showcase.ts`): lista a quien
 * prendió el permiso o quedó oculto por Plataforma, con «Aparece» calculado por la MISMA función que arma `/consultorios`
 * (`buildClinicShowcase`), y solo para el superadmin. Consultorios ficticios de `tenant-factory`, borrados al terminar.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("[GA-SIT-UP6] Plataforma › Sitios: consultorios listados", () => {
  let db: PrismaClient;
  /** Listado con sitio publicado: aparece. */
  let V: EphemeralTenant;
  /** Listado y oculto por Plataforma. */
  let H: EphemeralTenant;
  /** Listado, sin sitio ni turnero: no aparece. */
  let N: EphemeralTenant;
  /** No listado: no está en la lista de Plataforma. */
  let O: EphemeralTenant;
  /** Superadmin. */
  let S: EphemeralTenant;
  const load = async () => (await import("@/components/plataforma/sites/load-showcase")).loadShowcaseAdmin(new Date());

  beforeAll(async () => {
    db = ownerClient();
    V = await createEphemeralTenant(db, { publicBookingEnabled: false });
    H = await createEphemeralTenant(db);
    N = await createEphemeralTenant(db, { publicBookingEnabled: false });
    O = await createEphemeralTenant(db);
    S = await createEphemeralTenant(db);
    await db.userProfile.update({ where: { id: S.userId }, data: { isPlatformAdmin: true } });
    await db.tenant.update({ where: { id: V.tenantId }, data: { siteEnabled: true, siteEnabledAt: new Date() } });
    for (const t of [V, H, N]) {
      await db.tenantSite.upsert({
        where: { tenantId: t.tenantId },
        create: { tenantId: t.tenantId, showcaseListed: true, showcaseListedAt: new Date(), showcaseLabel: t === V ? "Kinesiología deportiva" : null },
        update: { showcaseListed: true, showcaseListedAt: new Date() },
      });
    }
    await db.tenantSite.update({
      where: { tenantId: H.tenantId },
      data: { showcaseHiddenAt: new Date(), showcaseHiddenReason: "Fixture SIT-UP", showcaseHiddenById: S.userId },
    });
  });

  afterAll(async () => {
    for (const t of [V, H, N, O, S]) await t?.cleanup();
    await db?.$disconnect();
  });

  it("sin superadmin → prohibido", async () => {
    asUser(V.userId);
    await expect(load()).rejects.toThrow();
  });

  it("lista listados y ocultos con su estado; el no listado no está", async () => {
    asUser(S.userId);
    const { rows } = await load();
    const of = (t: EphemeralTenant) => rows.find((r) => r.tenantId === t.tenantId);
    expect(of(V)).toMatchObject({ listed: true, visible: true, hidden: null, label: "Kinesiología deportiva", slug: V.slug });
    expect(of(H)).toMatchObject({ listed: true, visible: false, hidden: { reason: "Fixture SIT-UP" } });
    expect(of(N)).toMatchObject({ listed: true, visible: false, hidden: null });
    expect(of(O)).toBeUndefined();
    // DTO cerrado: ni teléfonos ni mails.
    expect(Object.keys(of(V)!).sort()).toEqual(["hidden", "label", "listed", "listedAt", "name", "slug", "tenantId", "visible"]);
  });
});
