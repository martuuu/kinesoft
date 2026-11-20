/**
 * GA · SIT-SNAP (corrida 6, W1b; C-SIT1, C-SIT3, C-SIT4, C-SIT13, §4.4 de `wip-20/ga-c6-design.md`) · índice + detalle
 * de la sede `/<slug>` contra Postgres real, con el nivel calculado.
 *
 * Corre las funciones REALES (`buildClinicSiteSnapshot`, `buildClinicSiteRich`, `getClinicSite`: canal service +
 * `getPublicClinic`); `next/cache` es el del setup de integración. `@/lib/db` lleva el contador de sentencias (mismos
 * clientes, solo un listener) para [GA-SIT-SNAP7]. Se corre con los dos roles: el loader usa `prismaService`, así que
 * el resultado tiene que ser el mismo con RLS aplicado o con BYPASSRLS (prod, [GA-SIT-SNAP6]: el filtro es a mano).
 *
 * Nacieron rojos contra el loader de CF3 (gate `publicSurfacesOpenFor`, sin nivel, clave v3) y los dio vuelta SIT-SNAP.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient, SaasPlan, SubscriptionStatus, TenantStatus } from "@prisma/client";
import { useRealUnstableCache, usePassthroughUnstableCache } from "@/tests/helpers/integration-setup";
import { createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { buildClinicSiteRich, buildClinicSiteSnapshot, getClinicSite } from "@/lib/clinic-site-internal";
import { expandClinicSite } from "@/lib/clinic-site-logic";
import { clinicSiteSchema, type ClinicSite } from "@/lib/clinic-site-types";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;

type Rec = { active: boolean; events: { query: string }[] };
const rec = () => (globalThis as unknown as { __kineQueryRecorder: Rec }).__kineQueryRecorder;

describe.skipIf(!RUN)("[GA-SIT-SNAP] índice + detalle de la sede con el nivel calculado", () => {
  let db: PrismaClient;
  const tenants: EphemeralTenant[] = [];
  const s = uniqueSuffix();
  const prevEnforcement = process.env.TENANT_ACCESS_ENFORCEMENT;
  let LEG: EphemeralTenant;
  let BONUS: EphemeralTenant;
  let BUY: EphemeralTenant;
  let SUSP: EphemeralTenant;
  let CLOSED: EphemeralTenant;
  let BASE: EphemeralTenant;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  const BIO_A = `Presentación de A ${s}`;
  const BIO_B = `Presentación de B ${s}`;

  async function site(o: {
    grant?: "LEGACY" | "PURCHASE" | "ANNUAL_BONUS";
    template?: "PRECISA";
    saasPlan?: SaasPlan;
    status?: TenantStatus;
    subscriptionStatus?: SubscriptionStatus;
    since?: Date;
  }) {
    const t = await createEphemeralTenant(db, { saasPlan: o.saasPlan ?? "CONSULTORIO" });
    tenants.push(t);
    await db.tenant.update({
      where: { id: t.tenantId },
      data: {
        siteEnabled: true,
        siteEnabledAt: new Date(),
        siteTagline: "Rehabilitación",
        publicDescription: `Descripción ${s}`,
        whatsapp: "5493415550000",
        ...(o.status ? { status: o.status, statusChangedAt: new Date() } : {}),
        ...(o.subscriptionStatus ? { subscriptionStatus: o.subscriptionStatus, subscriptionStatusChangedAt: o.since ?? new Date() } : {}),
      },
    });
    if (o.grant) await db.tenantSiteGrant.create({ data: { tenantId: t.tenantId, source: o.grant } });
    if (o.template) await db.tenantSite.create({ data: { tenantId: t.tenantId, template: o.template } });
    return t;
  }

  const fromIndex = async (slug: string): Promise<ClinicSite | null> => {
    const c = (await buildClinicSiteSnapshot()).sites.find((x) => x.slug === slug);
    return c ? expandClinicSite(c) : null;
  };
  const enforce = () => {
    process.env.TENANT_ACCESS_ENFORCEMENT = "enforce";
  };

  beforeAll(async () => {
    if (!RUN) return;
    delete process.env.TENANT_ACCESS_ENFORCEMENT;
    db = ownerClient();
    const longAgo = new Date(Date.now() - 40 * DAY); // PAST_DUE hace 40 días: pasada la gracia de 10 → solo lectura
    LEG = await site({ grant: "LEGACY" });
    BONUS = await site({ grant: "ANNUAL_BONUS", template: "PRECISA", subscriptionStatus: "PAST_DUE", since: longAgo });
    BUY = await site({ grant: "PURCHASE", template: "PRECISA", subscriptionStatus: "PAST_DUE", since: longAgo });
    SUSP = await site({ grant: "LEGACY", status: "SUSPENDED" });
    CLOSED = await site({ grant: "LEGACY", status: "CLOSED" });
    BASE = await site({});
    A = await site({ grant: "PURCHASE", template: "PRECISA" });
    B = await site({ grant: "PURCHASE", template: "PRECISA" });
    await db.practitioner.update({ where: { id: A.practitionerId }, data: { bio: BIO_A } });
    await db.practitioner.update({ where: { id: B.practitionerId }, data: { bio: BIO_B } });
    await db.location.create({
      data: { tenantId: A.tenantId, name: "Centro", address: "Córdoba 1234", city: "Rosario", isPrimary: true, arrivalNote: "Tocá el timbre 3 A" },
    });
  });

  afterAll(async () => {
    if (!RUN) return;
    if (prevEnforcement === undefined) delete process.env.TENANT_ACCESS_ENFORCEMENT;
    else process.env.TENANT_ACCESS_ENFORCEMENT = prevEnforcement;
    // `TenantSiteGrant` → `Tenant` es ON DELETE RESTRICT (M42).
    await db.tenantSiteGrant.deleteMany({ where: { tenantId: { in: tenants.map((t) => t.tenantId) } } });
    for (const t of tenants) await t.cleanup();
    await db.$disconnect();
  });

  afterEach(() => {
    usePassthroughUnstableCache();
    delete process.env.TENANT_ACCESS_ENFORCEMENT;
  });

  it("[GA-SIT-SNAP1] LEGACY + template NULL → nivel Sitio, diseño clásico, DTO cerrado", async () => {
    const site = (await getClinicSite(LEG.slug)) as ClinicSite;
    expect(() => clinicSiteSchema.parse(site)).not.toThrow();
    expect(site).toMatchObject({ tier: "sitio", template: "clasica", description: `Descripción ${s}` });
    expect(site.practitioners.length).toBeGreaterThan(0);
  });

  it("[GA-SIT-SNAP2] bonificación + gracia vencida con enforce → Base, sin contenido del Sitio; con banner sigue Sitio", async () => {
    expect((await fromIndex(BONUS.slug))?.tier).toBe("sitio"); // banner: el modo efectivo sigue full
    enforce();
    const site = (await fromIndex(BONUS.slug))!;
    expect(site).not.toBeNull(); // el solo lectura no despublica (C-SIT13)
    expect(site).toMatchObject({
      tier: "base",
      template: null,
      description: null,
      practitioners: [],
      coverages: [],
      openingSummary: null,
      instagram: null,
      visitNote: null,
      online: { bookingOpen: false },
    });
    expect(site.contact.phone).toBeNull();
    expect(await buildClinicSiteRich(BONUS.slug)).toBeNull();
  });

  it("[GA-SIT-SNAP3] compra + solo lectura con enforce → sigue publicada, nivel Sitio, bookingOpen false (antes: 404)", async () => {
    enforce();
    const site = (await getClinicSite(BUY.slug)) as ClinicSite;
    expect(site).not.toBeNull();
    expect(site).toMatchObject({ tier: "sitio", template: "precisa", description: `Descripción ${s}`, online: { bookingOpen: false } });
    expect(site.practitioners).toEqual([]);
  });

  it("[GA-SIT-SNAP4] suspendido y dado de baja → 404 (con banner y con enforce)", async () => {
    for (const mode of [undefined, "enforce"] as const) {
      if (mode) enforce();
      expect(await getClinicSite(SUSP.slug)).toBeNull();
      expect(await getClinicSite(CLOSED.slug)).toBeNull();
      expect(await buildClinicSiteRich(SUSP.slug)).toBeNull();
      expect(await buildClinicSiteRich(CLOSED.slug)).toBeNull();
    }
  });

  it("[GA-SIT-SNAP5] el detalle no se arma para un slug que no está en el índice ni para una sede Base", async () => {
    const { keyParts } = useRealUnstableCache();
    const base = (await getClinicSite(BASE.slug)) as ClinicSite;
    expect(base.tier).toBe("base");
    await getClinicSite(`no-existe-${s}`);
    await getClinicSite(SUSP.slug);
    await getClinicSite(BASE.slug.toUpperCase()); // redirect: tampoco
    expect(keyParts.some((k) => k[0] === "clinic-site:rich:v1")).toBe(false);
    await getClinicSite(A.slug);
    expect(keyParts.filter((k) => k[0] === "clinic-site:rich:v1")).toHaveLength(1);
    // El builder re-chequea el gate él mismo.
    expect(await buildClinicSiteRich(BASE.slug)).toBeNull();
    expect(await buildClinicSiteRich(`no-existe-${s}`)).toBeNull();
    expect(await buildClinicSiteRich("../../etc")).toBeNull();
  });

  it("[GA-SIT-SNAP6] el detalle es del consultorio pedido: la presentación de otro no aparece (filtro a mano)", async () => {
    const rich = (await buildClinicSiteRich(A.slug))!;
    expect(rich.slug).toBe(A.slug);
    expect(rich.bios).toEqual({ [A.practitionerId]: BIO_A });
    expect(JSON.stringify(rich)).not.toContain(BIO_B);
    const site = (await getClinicSite(A.slug)) as ClinicSite;
    expect(site.practitioners.find((p) => p.id === A.practitionerId)?.bio).toBe(BIO_A);
    expect(site.locations[0]?.arrivalNote).toBe("Tocá el timbre 3 A");
    // C-SIT4: la presentación vive en el detalle, nunca en el índice.
    const index = JSON.stringify(await buildClinicSiteSnapshot());
    expect(index).not.toContain(BIO_A);
    expect(index).not.toContain(BIO_B);
  });

  it("[GA-SIT-SNAP7] el índice suma tres sentencias (TenantSite, TenantSiteGrant, TenantSiteImage), ni una más", async () => {
    const r = rec();
    r.events = [];
    r.active = true;
    try {
      await buildClinicSiteSnapshot();
    } finally {
      r.active = false;
    }
    const on = (table: string) => r.events.filter((e) => e.query.includes(`"${table}"`)).length;
    expect({ site: on("TenantSite"), grant: on("TenantSiteGrant"), image: on("TenantSiteImage") }).toEqual({ site: 1, grant: 1, image: 1 });
    // Sin la presentación ni la galería en el índice.
    expect(r.events.some((e) => /"Practitioner"\."bio"/.test(e.query))).toBe(false);
    expect(r.events.filter((e) => e.query.includes('"TenantSiteImage"')).every((e) => /"kind" IN/.test(e.query))).toBe(true);
  });

  it("[GA-SIT-SNAP8] la clave del índice es v4 y la del detalle rich:v1", async () => {
    const { keyParts } = useRealUnstableCache();
    await getClinicSite(LEG.slug);
    expect(keyParts[0]).toEqual(["clinic-site:snapshot:v4"]);
    expect(keyParts.map((k) => k[0])).toContain("clinic-site:rich:v1");
  });
});
