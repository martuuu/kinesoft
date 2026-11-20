/**
 * GA · SIT-S (corrida 6, W1b; §4.8 del diseño, SIT-D §6.2, C-SIT1/2/11, D-SIT-13/18, C-SIT18): Configuración ›
 * «Sitio web» con los ajustes de `TenantSite`, las indicaciones por sede y «Pedir el Sitio».
 *
 * Corren las actions REALES (`lib/clinic-site-settings.ts`, `lib/clinic-site-request.ts`) con el `getActor()` real
 * contra Postgres; solo se mockean la sesión, `next/headers` y `next/cache` (integration-setup.ts). Se corre con los dos
 * roles (`kinesoft_app` con RLS y el owner BYPASSRLS de prod): el resultado tiene que ser el mismo, porque el filtro por
 * consultorio va a mano.
 *
 * Los otorgamientos (`TenantSiteGrant`) se siembran con el cliente owner: el escritor único de la app es
 * `lib/site-grants-internal.ts` (SIT-G); acá solo hace falta el dato para que el nivel se calcule.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";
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

describe.skipIf(!RUN)("[GA-SIT-S] ajustes del sitio y «Pedir el Sitio»", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let secretaria: { userId: string };
  let locA: string;
  let locB: string;
  const settings = () => import("@/lib/clinic-site-settings");
  const request = () => import("@/lib/clinic-site-request");

  const tenantStamp = async (t: EphemeralTenant) =>
    (await db.tenant.findUniqueOrThrow({ where: { id: t.tenantId }, select: { updatedAt: true } })).updatedAt.toISOString();
  const base = {
    siteEnabled: false,
    siteTagline: null,
    publicDescription: null,
    phone: null,
    whatsapp: null,
    publicEmail: null,
  };

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    secretaria = await addStaff(db, A, "ASSISTANT", { grantSettings: true });
    locA = (await db.location.create({ data: { tenantId: A.tenantId, name: "Centro", city: "Rosario", isPrimary: true }, select: { id: true } })).id;
    locB = (await db.location.create({ data: { tenantId: B.tenantId, name: "Ajena", city: "Córdoba" }, select: { id: true } })).id;
  });

  afterAll(async () => {
    // `TenantSiteGrant` es ON DELETE RESTRICT (explica plata): sin esto el cleanup del consultorio no pasa.
    if (db) await db.tenantSiteGrant.deleteMany({ where: { tenantId: { in: [A?.tenantId, B?.tenantId].filter(Boolean) as string[] } } });
    await A?.cleanup();
    await B?.cleanup();
    await db?.$disconnect();
  });

  beforeEach(() => revalidateTagSpy.mockClear());

  it("[GA-SIT-S1] guardar crea TenantSite; otro guardado con el sello viejo → «Otro cambio se guardó antes»", async () => {
    asUser(A.userId);
    const { updateSiteSettings } = await settings();
    expect(await db.tenantSite.findUnique({ where: { tenantId: A.tenantId } })).toBeNull();
    const r = await updateSiteSettings({ ...base, baseLayout: "CENTERED", showHours: false }, await tenantStamp(A), null);
    expect(r).toMatchObject({ ok: true });
    const row = await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } });
    expect(row).toMatchObject({ baseLayout: "CENTERED", showHours: false, showPrices: false, template: null });
    const stamp = (r as { data: { siteUpdatedAt: string | null } }).data.siteUpdatedAt;
    expect(stamp).toBe(row.updatedAt.toISOString());

    // Otra pestaña abierta antes del primer guardado (sello null) y una con el sello ya viejo: las dos rebotan.
    const stale1 = await updateSiteSettings({ ...base, baseLayout: "SPLIT" }, await tenantStamp(A), null);
    expect(stale1).toEqual({ ok: false, error: "Otro cambio se guardó antes. Recargá y revisá." });
    const ok2 = await updateSiteSettings({ ...base, showHours: true }, await tenantStamp(A), stamp);
    expect(ok2).toMatchObject({ ok: true });
    const stale2 = await updateSiteSettings({ ...base, baseLayout: "SPLIT" }, await tenantStamp(A), stamp);
    expect(stale2).toEqual({ ok: false, error: "Otro cambio se guardó antes. Recargá y revisá." });
    expect(await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } })).toMatchObject({
      baseLayout: "CENTERED",
      showHours: true,
    });
  });

  it("[GA-SIT-S2] indicación con la sede de otro consultorio → rechazado y nada escrito", async () => {
    asUser(A.userId);
    const { getSiteSettings, updateSiteSettings } = await settings();
    const before = await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } });
    const read = (await getSiteSettings()) as { ok: true; data: { editor?: { siteUpdatedAt: string | null } } };
    const r = await updateSiteSettings(
      {
        ...base,
        visitNote: "Traé ropa cómoda.",
        arrivalNotes: [
          { locationId: locA, arrivalNote: "Timbre 2B" },
          { locationId: locB, arrivalNote: "Esto no es tuyo" },
        ],
      },
      await tenantStamp(A),
      read.data.editor?.siteUpdatedAt ?? null
    );
    expect(r).toMatchObject({ ok: false, error: "Una de las sedes ya no existe. Recargá la página." });
    expect(await db.location.findUniqueOrThrow({ where: { id: locA } })).toMatchObject({ arrivalNote: null });
    expect(await db.location.findUniqueOrThrow({ where: { id: locB } })).toMatchObject({ arrivalNote: null });
    expect(await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } })).toEqual(before);

    // La propia sí entra (y es la misma tx que el resto).
    const ok = await updateSiteSettings(
      { ...base, arrivalNotes: [{ locationId: locA, arrivalNote: "  Timbre 2B  " }] },
      await tenantStamp(A),
      read.data.editor?.siteUpdatedAt ?? null
    );
    expect(ok).toMatchObject({ ok: true });
    expect(await db.location.findUniqueOrThrow({ where: { id: locA } })).toMatchObject({ arrivalNote: "Timbre 2B" });
  });

  it("[GA-SIT-S3] estilo sin Sitio → rechazado; la variante de Base se guarda en cualquier nivel; con Sitio, el estilo entra", async () => {
    asUser(A.userId);
    const { getSiteSettings, updateSiteSettings } = await settings();
    const stampOf = async () =>
      ((await getSiteSettings()) as { ok: true; data: { editor?: { siteUpdatedAt: string | null } } }).data.editor?.siteUpdatedAt ?? null;
    const noSite = await updateSiteSettings({ ...base, template: "PRECISA", baseLayout: "SPLIT" }, await tenantStamp(A), await stampOf());
    expect(noSite).toMatchObject({ ok: false, error: "El estilo se elige cuando tenés el Sitio." });
    expect(await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } })).toMatchObject({ template: null, baseLayout: "CENTERED" });

    const layout = await updateSiteSettings({ ...base, baseLayout: "SPLIT" }, await tenantStamp(A), await stampOf());
    expect(layout).toMatchObject({ ok: true });
    expect(await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } })).toMatchObject({ baseLayout: "SPLIT" });

    // Un estilo que todavía no existe (recorte del 21-nov) no pasa el zod.
    const calida = await updateSiteSettings({ ...base, template: "CALIDA" as never }, await tenantStamp(A), await stampOf());
    expect(calida).toMatchObject({ ok: false });

    await db.tenantSiteGrant.create({ data: { tenantId: A.tenantId, source: "PLATFORM", note: "[GA-SIT-S3]", grantedByUserId: A.userId } });
    const withSite = await updateSiteSettings({ ...base, template: "PRECISA" }, await tenantStamp(A), await stampOf());
    expect(withSite).toMatchObject({ ok: true });
    expect(await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } })).toMatchObject({ template: "PRECISA" });
    // Del estilo no se vuelve al clásico (D-SIT-2).
    const back = await updateSiteSettings({ ...base, template: null }, await tenantStamp(A), await stampOf());
    expect(back).toMatchObject({ ok: false, error: "El diseño anterior no se puede volver a elegir." });
  });

  it("[GA-SIT-S4] Secretaría con «Configuración» → prohibido al leer, guardar y pedir el Sitio", async () => {
    asUser(secretaria.userId);
    const { getSiteSettings, updateSiteSettings } = await settings();
    const { requestSiteUpgrade } = await request();
    const before = await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } });
    expect(await getSiteSettings()).toMatchObject({ ok: false });
    expect(await updateSiteSettings({ ...base, baseLayout: "CENTERED" }, await tenantStamp(A), before.updatedAt.toISOString())).toMatchObject({ ok: false });
    expect(await requestSiteUpgrade({ payment: "ONE_TIME" })).toMatchObject({ ok: false });
    expect(await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } })).toEqual(before);
    expect(await db.supportThread.count({ where: { tenantId: A.tenantId } })).toBe(0);
  });

  it("[GA-SIT-S5] «Pedir el Sitio» dos veces = un ticket, con tema SITE_REQUEST y origen PLAN_CHANGE", async () => {
    asUser(B.userId);
    const { requestSiteUpgrade } = await request();
    const r1 = await requestSiteUpgrade({ payment: "ONE_TIME", template: "PRECISA", message: "Lo quiero para marzo." });
    expect(r1).toMatchObject({ ok: true, data: { alreadySent: false } });
    const r2 = await requestSiteUpgrade({ payment: "ANNUAL" });
    expect(r2).toMatchObject({ ok: true, data: { alreadySent: true } });
    const threads = await db.supportThread.findMany({ where: { tenantId: B.tenantId } });
    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({ kind: "TENANT", source: "PLAN_CHANGE", topic: "SITE_REQUEST", status: "OPEN" });
    expect(threads[0].subject.startsWith("Pedido del Sitio · ")).toBe(true);
    const site = await db.tenantSite.findUniqueOrThrow({ where: { tenantId: B.tenantId } });
    expect(site).toMatchObject({
      requestedPayment: "ONE_TIME",
      requestedTemplate: "PRECISA",
      requestedByUserId: B.userId,
      requestThreadId: threads[0].id,
    });
    expect(site.requestedAt).toBeInstanceOf(Date);
    // El pedido no es un guardado del editor: no le cambia el sello (C-SIT2: tampoco toca el contenido).
    expect(site.updatedAt.getTime()).toBe(site.createdAt.getTime());
    const audits = await db.auditEvent.findMany({ where: { tenantId: B.tenantId, action: "tenant.site.request" } });
    expect(audits).toHaveLength(1);

    // Con el Sitio vigente ya no se pide.
    await db.tenantSiteGrant.create({ data: { tenantId: B.tenantId, source: "PLATFORM", note: "[GA-SIT-S5]", grantedByUserId: B.userId } });
    await db.tenantSite.update({ where: { tenantId: B.tenantId }, data: { requestedAt: null, requestedPayment: null, requestedTemplate: null, requestedByUserId: null, requestThreadId: null } });
    expect(await requestSiteUpgrade({ payment: "ONE_TIME" })).toEqual({ ok: false, error: "Ya tenés el Sitio." });
    expect(await db.supportThread.count({ where: { tenantId: B.tenantId } })).toBe(1);
  });

  it("[GA-C6-ZF-2] Plataforma cierra el ticket sin otorgar: el panel deja de decir «Pedido enviado» y se puede pedir de nuevo (ticket nuevo)", async () => {
    const C = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    try {
      asUser(C.userId);
      const { requestSiteUpgrade } = await request();
      const { getSiteSettings } = await settings();
      const r1 = await requestSiteUpgrade({ payment: "ONE_TIME" });
      expect(r1).toMatchObject({ ok: true, data: { alreadySent: false } });
      const first = (r1 as { ok: true; data: { threadId: string } }).data.threadId;
      const open = (await getSiteSettings()) as { ok: true; data: { editor: { panel: string; request: unknown } } };
      expect(open.data.editor.panel).toBe("requested");

      await db.supportThread.update({ where: { id: first }, data: { status: "CLOSED", closedAt: new Date() } });
      const closed = (await getSiteSettings()) as { ok: true; data: { editor: { panel: string; request: unknown } } };
      expect(closed.data.editor.panel).toBe("base");
      expect(closed.data.editor.request).toBeNull();

      const r2 = await requestSiteUpgrade({ payment: "ONE_TIME", message: "Otra vez." });
      expect(r2).toMatchObject({ ok: true, data: { alreadySent: false } });
      const second = (r2 as { ok: true; data: { threadId: string } }).data.threadId;
      expect(second).not.toBe(first);
      expect(await db.supportThread.count({ where: { tenantId: C.tenantId } })).toBe(2);
      expect((await db.tenantSite.findUniqueOrThrow({ where: { tenantId: C.tenantId } })).requestThreadId).toBe(second);
      expect(((await getSiteSettings()) as { ok: true; data: { editor: { panel: string } } }).data.editor.panel).toBe("requested");
    } finally {
      await C.cleanup();
    }
  });

  it("[GA-C6-ZF-4] «Bonificado con el pago anual» solo si la oferta lanzamiento rige hoy para el plan del consultorio", async () => {
    const cfg0 = await db.saasOfferConfig.findUniqueOrThrow({ where: { id: "default" } });
    const C = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    const I = await createEphemeralTenant(db, { saasPlan: "INDIVIDUAL" });
    try {
      const { requestSiteUpgrade } = await request();
      const { getSiteSettings } = await settings();
      // Oferta apagada (etapa «lista»): ni la línea ni la opción, y el server rechaza ANNUAL.
      await db.saasOfferConfig.update({ where: { id: "default" }, data: { annualPublic: false } });
      asUser(C.userId);
      const off = (await getSiteSettings()) as { ok: true; data: { editor: { annualBonus: unknown } } };
      expect(off.data.editor.annualBonus).toBeNull();
      expect(await requestSiteUpgrade({ payment: "ANNUAL" })).toMatchObject({ ok: false });
      expect(await db.supportThread.count({ where: { tenantId: C.tenantId } })).toBe(0);

      // Etapa «anual» con la oferta prendida para Consultorio y Clínica, sin fechas: rige para C, no para Individual.
      await db.saasOfferConfig.update({
        where: { id: "default" },
        data: { annualPublic: true, launchEnabled: true, launchStartsOn: null, launchEndsOn: null, launchPlans: ["CONSULTORIO", "CLINICA"] },
      });
      const on = (await getSiteSettings()) as { ok: true; data: { editor: { annualBonus: { planLabels: string[] } | null } } };
      expect(on.data.editor.annualBonus?.planLabels).toEqual(["Consultorio", "Clínica"]);
      asUser(I.userId);
      expect(((await getSiteSettings()) as { ok: true; data: { editor: { annualBonus: unknown } } }).data.editor.annualBonus).toBeNull();
      expect(await requestSiteUpgrade({ payment: "ANNUAL" })).toMatchObject({ ok: false });
      // Vencida (terminó ayer): tampoco.
      await db.saasOfferConfig.update({ where: { id: "default" }, data: { launchEndsOn: new Date("2026-01-01T00:00:00Z") } });
      asUser(C.userId);
      expect(await requestSiteUpgrade({ payment: "ANNUAL" })).toMatchObject({ ok: false });
      await db.saasOfferConfig.update({ where: { id: "default" }, data: { launchEndsOn: null } });
      expect(await requestSiteUpgrade({ payment: "ANNUAL" })).toMatchObject({ ok: true, data: { alreadySent: false } });
      expect((await db.tenantSite.findUniqueOrThrow({ where: { tenantId: C.tenantId } })).requestedPayment).toBe("ANNUAL");
    } finally {
      const { id: _id, updatedAt: _u, ...rest } = cfg0;
      await db.saasOfferConfig.update({ where: { id: "default" }, data: rest });
      await C.cleanup();
      await I.cleanup();
    }
  });

  it("[GA-SIT-S6] la auditoría lleva las claves que cambiaron, nunca los valores", async () => {
    asUser(A.userId);
    const { getSiteSettings, updateSiteSettings } = await settings();
    await db.auditEvent.deleteMany({ where: { tenantId: A.tenantId, action: "tenant.site.update" } });
    const read = (await getSiteSettings()) as { ok: true; data: { editor?: { siteUpdatedAt: string | null } } };
    const r = await updateSiteSettings(
      { ...base, instagram: "@Secreto.Kine", visitNote: "Traé la orden médica.", showPrices: true, arrivalNotes: [{ locationId: locA, arrivalNote: "Portón verde" }] },
      await tenantStamp(A),
      read.data.editor?.siteUpdatedAt ?? null
    );
    expect(r).toMatchObject({ ok: true });
    const audits = await db.auditEvent.findMany({ where: { tenantId: A.tenantId, action: "tenant.site.update" } });
    expect(audits).toHaveLength(1);
    const payload = audits[0].payload as { changed: string[] };
    expect(new Set(payload.changed)).toEqual(new Set(["instagram", "visitNote", "showPrices", "arrivalNotes"]));
    const raw = JSON.stringify(audits[0].payload);
    for (const secret of ["secreto.kine", "orden médica", "Portón verde"]) expect(raw).not.toContain(secret);
    expect(revalidateTagSpy).toHaveBeenCalledWith("global:sites");
  });

  it("[GA-SIT-S7] `@Alameda.Kine` y la URL de Instagram se guardan como `alameda.kine`", async () => {
    asUser(A.userId);
    const { getSiteSettings, updateSiteSettings } = await settings();
    for (const raw of ["@Alameda.Kine", "https://www.instagram.com/Alameda.Kine/?igsh=abc"]) {
      // Reset con el cliente owner ANTES de leer el sello (Prisma sube `updatedAt` solo: `@updatedAt`).
      await db.tenantSite.update({ where: { tenantId: A.tenantId }, data: { instagram: null } });
      const read = (await getSiteSettings()) as { ok: true; data: { editor?: { siteUpdatedAt: string | null } } };
      const r = await updateSiteSettings({ ...base, instagram: raw }, await tenantStamp(A), read.data.editor?.siteUpdatedAt ?? null);
      expect(r).toMatchObject({ ok: true });
      expect(await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } })).toMatchObject({ instagram: "alameda.kine" });
    }
    const read = (await getSiteSettings()) as { ok: true; data: { editor?: { siteUpdatedAt: string | null } } };
    const bad = await updateSiteSettings({ ...base, instagram: "no válido!" }, await tenantStamp(A), read.data.editor?.siteUpdatedAt ?? null);
    expect(bad).toMatchObject({ ok: false });
  });

  it("[GA-SIT-S8] getSiteSettings trae el precio del Sitio de la oferta vigente y el estado calculado del nivel", async () => {
    const offer = await db.saasOfferConfig.findUnique({ where: { id: "default" }, select: { sitePriceCents: true } });
    asUser(A.userId);
    const { getSiteSettings } = await settings();
    const r = await getSiteSettings();
    expect(r).toMatchObject({ ok: true });
    const editor = (r as { ok: true; data: { editor: Record<string, unknown> } }).data.editor;
    expect(editor.sitePriceCents).toBe(offer?.sitePriceCents ?? 14_900_000);
    expect(editor.tier).toMatchObject({ tier: "SITIO", source: "PLATFORM", hadSite: true });
    expect(editor.panel).toBe("site");
    expect(editor.templates).toEqual(["PRECISA"]);
    expect(editor.locations).toEqual([{ id: locA, name: "Centro", isPrimary: true, arrivalNote: "Portón verde" }]);
    expect(editor.content).toMatchObject({ instagram: "alameda.kine", template: "PRECISA" });

    asUser(B.userId);
    const rb = (await getSiteSettings()) as { ok: true; data: { editor: { panel: string; request: unknown; locations: unknown[] } } };
    // B tiene el Sitio por cortesía (S5) y un pedido limpio: «Ya lo tenés»; sus sedes no se mezclan con las de A.
    expect(rb.data.editor.panel).toBe("site");
    expect(rb.data.editor.locations).toEqual([{ id: locB, name: "Ajena", isPrimary: false, arrivalNote: null }]);
  });

  it("[GA-SIT-S9] soporte (D-SIT-18) edita el contenido pero no publica ni pide el Sitio", async () => {
    const H = await createEphemeralTenant(db);
    await db.userProfile.update({ where: { id: H.userId }, data: { isPlatformAdmin: true } });
    const { getSiteSettings, updateSiteSettings } = await settings();
    const { requestSiteUpgrade } = await request();
    try {
      cookies().delete(SUPPORT_COOKIE);
      asUser(H.userId);
      const started = await startSupport(A.tenantId, "Poner a punto el sitio ([GA-SIT-S9])");
      if (!started.ok) throw new Error(started.error);
      expect((await getActor()).support).toBeTruthy();
      const read = (await getSiteSettings()) as { ok: true; data: { siteEnabled: boolean; editor?: { siteUpdatedAt: string | null } } };
      expect(read.ok).toBe(true);
      const stamp = read.data.editor?.siteUpdatedAt ?? null;

      const publish = await updateSiteSettings({ ...base, siteEnabled: !read.data.siteEnabled, visitNote: "Por soporte" }, await tenantStamp(A), stamp);
      expect(publish).toMatchObject({
        ok: false,
        error: "Soporte puede ayudar con el contenido del sitio, pero publicarlo o despublicarlo lo decide el consultorio.",
      });
      expect(await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } })).not.toMatchObject({ visitNote: "Por soporte" });

      const content = await updateSiteSettings({ ...base, siteEnabled: read.data.siteEnabled, visitNote: "Por soporte" }, await tenantStamp(A), stamp);
      expect(content).toMatchObject({ ok: true });
      expect(await db.tenantSite.findUniqueOrThrow({ where: { tenantId: A.tenantId } })).toMatchObject({ visitNote: "Por soporte" });

      expect(await requestSiteUpgrade({ payment: "ONE_TIME" })).toEqual({
        ok: false,
        error: "El pedido del Sitio lo hace el consultorio: soporte no lo puede pedir en su nombre.",
      });
    } finally {
      cookies().delete(SUPPORT_COOKIE);
      await db.supportSession.deleteMany({ where: { superadminId: H.userId } });
      await H.cleanup();
    }
  });
});
