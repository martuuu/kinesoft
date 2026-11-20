/**
 * GA · SIT-SHOW (corrida 6, W1b; §4.10, C-SIT17, D-SIT-29): permiso propio de `/consultorios`, su lista y la
 * moderación de Plataforma.
 *
 * Corren los símbolos reales: `setShowcaseListing` (`lib/clinic-showcase-settings.ts`), `hideShowcaseTenant` /
 * `showShowcaseTenant` (`lib/platform-showcase.ts`) y `buildClinicShowcase` (`lib/clinic-showcase-internal.ts`, el
 * armado sin cache). Se mockean solo la sesión, `next/headers` y `next/cache` (integration-setup.ts). Dos roles: con
 * el owner BYPASSRLS de prod el filtro a mano es la única barrera ([GA-SIT-SHOW7]).
 *
 * La base local es compartida con otras sesiones: la lista se filtra a los slugs de este archivo.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { cookies } from "next/headers";
import {
  addStaff,
  createEphemeralTenant,
  ownerClient,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { revalidateTagSpy } from "@/tests/helpers/integration-setup";
import { getActor } from "@/lib/session";
import { startSupport } from "@/lib/platform-support";
import { SUPPORT_COOKIE } from "@/lib/support-session-internal";

vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("[GA-SIT-SHOW] /consultorios: permiso, lista y moderación", () => {
  let db: PrismaClient;
  /** Listado con sitio publicado. */
  let A: EphemeralTenant;
  /** Listado, oculto por Plataforma. */
  let H: EphemeralTenant;
  /** Listado, suspendido. */
  let SU: EphemeralTenant;
  /** Listado, sin sitio ni turnero. */
  let N: EphemeralTenant;
  /** Listado con el turnero abierto y slug reservado. */
  let R: EphemeralTenant;
  /** En el directorio pero NO en /consultorios. */
  let D: EphemeralTenant;
  /** Superadmin. */
  let S: EphemeralTenant;
  let secretaria: { userId: string };
  let reservedSlug = "";
  const showSettings = () => import("@/lib/clinic-showcase-settings");
  const platform = () => import("@/lib/platform-showcase");
  const internal = () => import("@/lib/clinic-showcase-internal");

  const mine = async () => {
    const { buildClinicShowcase } = await internal();
    const { expandShowcase } = await import("@/lib/clinic-showcase-logic");
    const slugs = new Set([A, H, SU, N, R, D].map((t) => t.slug).concat(reservedSlug));
    return expandShowcase(await buildClinicShowcase(new Date())).entries.filter((e) => slugs.has(e.slug));
  };
  const list = (t: EphemeralTenant) =>
    db.tenantSite.upsert({
      where: { tenantId: t.tenantId },
      create: { tenantId: t.tenantId, showcaseListed: true, showcaseListedAt: new Date(), showcaseListedByUserId: t.userId },
      update: { showcaseListed: true, showcaseListedAt: new Date(), showcaseListedByUserId: t.userId },
    });

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db, { publicBookingEnabled: false });
    H = await createEphemeralTenant(db);
    SU = await createEphemeralTenant(db);
    N = await createEphemeralTenant(db, { publicBookingEnabled: false });
    R = await createEphemeralTenant(db);
    D = await createEphemeralTenant(db);
    S = await createEphemeralTenant(db);
    await db.userProfile.update({ where: { id: S.userId }, data: { isPlatformAdmin: true } });
    secretaria = await addStaff(db, A, "ASSISTANT", { grantSettings: true });
    await db.tenant.update({ where: { id: A.tenantId }, data: { siteEnabled: true, siteEnabledAt: new Date() } });
    await db.location.create({ data: { tenantId: A.tenantId, name: "Centro", city: "Rosario", province: "Santa Fe", isPrimary: true } });
    await db.tenant.update({ where: { id: SU.tenantId }, data: { status: "SUSPENDED" } });
    // Un slug reservado libre en la base local (otra sesión podría estar usando uno).
    const taken = new Set((await db.tenant.findMany({ select: { slug: true } })).map((t) => t.slug));
    reservedSlug = ["offline", "favicon", "manifest", "sitemap"].find((s) => !taken.has(s)) ?? "";
    if (reservedSlug) await db.tenant.update({ where: { id: R.tenantId }, data: { slug: reservedSlug } });
    await db.tenant.update({ where: { id: D.tenantId }, data: { directoryListed: true, directoryListedAt: new Date() } }).catch(() => undefined);
    for (const t of [H, SU, N, R]) await list(t);
    await db.tenantSite.update({
      where: { tenantId: H.tenantId },
      data: { showcaseHiddenAt: new Date(), showcaseHiddenReason: "Fixture", showcaseHiddenById: S.userId },
    });
  });

  afterAll(async () => {
    if (reservedSlug && R) await db.tenant.update({ where: { id: R.tenantId }, data: { slug: R.slug } }).catch(() => undefined);
    for (const t of [A, H, SU, N, R, D, S]) await t?.cleanup();
    await db?.$disconnect();
  });

  beforeEach(() => revalidateTagSpy.mockClear());

  it("[GA-SIT-SHOW1] sin tenant.sensitive (Secretaría con «Configuración») o como soporte → prohibido y nada escrito", async () => {
    const { setShowcaseListing } = await showSettings();
    asUser(secretaria.userId);
    expect(await setShowcaseListing({ listed: true })).toMatchObject({ ok: false });
    expect(await db.tenantSite.findUnique({ where: { tenantId: A.tenantId } })).toBeNull();

    try {
      cookies().delete(SUPPORT_COOKIE);
      asUser(S.userId);
      const started = await startSupport(A.tenantId, "Revisar el sitio ([GA-SIT-SHOW1])");
      if (!started.ok) throw new Error(started.error);
      expect((await getActor()).support).toBeTruthy();
      expect(await setShowcaseListing({ listed: true })).toEqual({
        ok: false,
        error: "Aparecer en la página de consultorios lo decide el consultorio: soporte no lo prende ni lo apaga.",
      });
    } finally {
      cookies().delete(SUPPORT_COOKIE);
      await db.supportSession.deleteMany({ where: { superadminId: S.userId } });
    }
    expect(await db.tenantSite.findUnique({ where: { tenantId: A.tenantId } })).toBeNull();
  });

  it("[GA-SIT-SHOW2] prender crea TenantSite, sella fecha y usuario, audita tenant.showcase.update y no cambia el sello del editor", async () => {
    const { setShowcaseListing } = await showSettings();
    asUser(A.userId);
    const r = await setShowcaseListing({ listed: true, label: "Kinesiología deportiva" });
    expect(r).toMatchObject({ ok: true, data: { listed: true, label: "Kinesiología deportiva" } });
    const row = await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } });
    expect(row).toMatchObject({ showcaseListed: true, showcaseListedByUserId: A.userId, showcaseLabel: "Kinesiología deportiva" });
    expect(row.showcaseListedAt).toBeInstanceOf(Date);
    expect(row.updatedAt.getTime()).toBe(row.createdAt.getTime());
    const audits = await db.auditEvent.findMany({ where: { tenantId: A.tenantId, action: "tenant.showcase.update" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].payload).toMatchObject({ listed: true });
    expect(JSON.stringify(audits[0].payload)).not.toContain("deportiva");
    expect(revalidateTagSpy).toHaveBeenCalledWith("global:sites");
    // Repetir sin cambios: ni write ni audit.
    expect(await setShowcaseListing({ listed: true, label: "Kinesiología deportiva" })).toMatchObject({ ok: true });
    expect(await db.auditEvent.count({ where: { tenantId: A.tenantId, action: "tenant.showcase.update" } })).toBe(1);
  });

  it("[GA-SIT-SHOW3] en la lista: listado y publicado sí; oculto, suspendido, sin sitio ni turnero o con slug reservado, no", async () => {
    const entries = await mine();
    expect(entries.map((e) => e.slug)).toEqual([A.slug]);
    expect(entries[0]).toMatchObject({
      name: expect.any(String),
      label: "Kinesiología deportiva",
      city: "Rosario",
      province: "Santa Fe",
      siteUrl: `/${A.slug}`,
      bookingUrl: null,
    });
  });

  it("[GA-SIT-SHOW5] directoryListed sin showcaseListed → no aparece; DIRECTORY_MODE=off no cambia la lista", async () => {
    const before = await mine();
    expect(before.some((e) => e.slug === D.slug)).toBe(false);
    const prev = process.env.DIRECTORY_MODE;
    process.env.DIRECTORY_MODE = "off";
    try {
      expect(await mine()).toEqual(before);
    } finally {
      if (prev === undefined) delete process.env.DIRECTORY_MODE;
      else process.env.DIRECTORY_MODE = prev;
    }
  });

  it("[GA-SIT-SHOW6] ocultar pide motivo de 3 a 500 y directory.moderate, y audita en el consultorio", async () => {
    const { hideShowcaseTenant, showShowcaseTenant } = await platform();
    asUser(A.userId);
    await expect(hideShowcaseTenant({ tenantId: A.tenantId, reason: "Spam" })).rejects.toThrow();
    asUser(S.userId);
    expect(await hideShowcaseTenant({ tenantId: A.tenantId, reason: "no" })).toMatchObject({ ok: false });
    expect(await hideShowcaseTenant({ tenantId: A.tenantId, reason: "x".repeat(501) })).toMatchObject({ ok: false });
    expect(await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } })).toMatchObject({ showcaseHiddenAt: null });

    const before = await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } });
    expect(await hideShowcaseTenant({ tenantId: A.tenantId, reason: "  Datos de contacto falsos  " })).toEqual({ ok: true, data: { changed: true } });
    const hidden = await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } });
    expect(hidden).toMatchObject({ showcaseHiddenReason: "Datos de contacto falsos", showcaseHiddenById: S.userId, showcaseListed: true });
    expect(hidden.updatedAt).toEqual(before.updatedAt);
    expect((await mine()).map((e) => e.slug)).toEqual([]);
    const audit = await db.auditEvent.findFirst({ where: { tenantId: A.tenantId, action: "platform.showcase.hide" } });
    expect(audit).not.toBeNull();
    expect(JSON.stringify(audit?.payload)).not.toContain("falsos");
    expect(await db.platformAuditEvent.count({ where: { tenantId: A.tenantId, action: "platform.showcase.hide" } })).toBe(1);

    expect(await showShowcaseTenant({ tenantId: A.tenantId })).toEqual({ ok: true, data: { changed: true } });
    expect(await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } })).toMatchObject({
      showcaseHiddenAt: null,
      showcaseHiddenReason: null,
      showcaseHiddenById: null,
    });
    expect((await mine()).map((e) => e.slug)).toEqual([A.slug]);
    expect(await showShowcaseTenant({ tenantId: A.tenantId })).toEqual({ ok: true, data: { changed: false } });
  });

  it("[GA-SIT-SHOW7] un consultorio no puede prender a otro (el id viene del actor; un tenantId de más se rechaza)", async () => {
    const { setShowcaseListing } = await showSettings();
    asUser(A.userId);
    const r = await setShowcaseListing({ listed: true, tenantId: D.tenantId } as never);
    expect(r).toMatchObject({ ok: false });
    expect(await db.tenantSite.findUnique({ where: { tenantId: D.tenantId } })).toBeNull();
    // Apagar el propio no toca a nadie más.
    expect(await setShowcaseListing({ listed: false })).toMatchObject({ ok: true, data: { listed: false } });
    expect(await db.tenantSite.findUniqueOrThrow({ where: { tenantId: H.tenantId } })).toMatchObject({ showcaseListed: true });
    expect(await db.tenantSite.findUnique({ where: { tenantId: D.tenantId } })).toBeNull();
    expect((await mine()).map((e) => e.slug)).toEqual([]);
  });
});
