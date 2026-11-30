/**
 * GA · SIT-K (corrida 6, W1a): contratos PUROS del sitio en niveles. Símbolos reales, sin mocks.
 *
 *   [GA-SIT-K1]  `siteTierFor`: la matriz de §4.1 (ocho situaciones × dos columnas).
 *   [GA-SIT-K2]  `siteTierStatus`: `paused` por falta de pago, baja y plan; `keepsUntil` de cada fuente; prioridad.
 *   [GA-SIT-K3]  Base: el DTO no trae profesionales, coberturas, descripción, galería, portada, Instagram ni «Antes de
 *                venir»; `bookingOpen` se conserva; «Centrada» dirección + WhatsApp, «Partida» su lateral.
 *   [GA-SIT-K4]  `showPrices` apagado → todo `priceCents` null (en un estilo nuevo; el clásico como antes).
 *   [GA-SIT-K5]  `showBios` apagado → ninguna presentación.
 *   [GA-SIT-K6]  El schema sigue `.strict()` y rechaza un campo de más (también `showcaseListed`).
 *   [GA-SIT-K7]  Índice < 1 MB con 200 sedes y detalle < 32 kB en el peor caso; ida y vuelta índice + detalle.
 *   [GA-SIT-K9]  JSON-LD: Base «Partida» sin dirección, «Centrada» con; Sitio con `sameAs` e `image`.
 *   [GA-SIT-K10] El extracto de 200 corta en palabra y no parte un emoji.
 *   [GA-SIT-K11] `sitePublishable`: solo lectura → sí; suspendido y de baja → no; igual con enforce y con banner.
 *   [GA-SIT-K12] Sitio + `template` NULL → «clasica»; en Base el estilo no sale; un estilo no construido → «precisa».
 *   [GA-SIT-K13] Reglas de imágenes: claves, ruta pública, medidas y qué foto se ve por nivel.
 *   (`[GA-SIT-K8]`, demos, quedó diferido por el recorte de Martin del 21-nov.)
 */
import { afterEach, describe, expect, it } from "vitest";
import type { SaasPlan, SubscriptionStatus, TenantStatus } from "@prisma/client";
import {
  assembleClinicSite,
  clinicSiteJsonLd,
  clinicSiteRichOf,
  compactClinicSite,
  expandClinicSite,
  serviceExcerpt,
  sitePublishable,
  siteTemplateView,
  templateForNewSite,
  withClinicSiteRich,
  type ClinicSiteClinicInput,
  type ClinicSiteImageInput,
  type ClinicSiteInput,
} from "@/lib/clinic-site-logic";
import {
  SITE_TEMPLATES_AVAILABLE,
  TENANT_SITE_DEFAULTS,
  clinicSiteSchema,
  type TenantSiteSettings,
} from "@/lib/clinic-site-types";
import {
  grantCounts,
  siteSubscriptionFacts,
  siteTierFor,
  siteTierStatus,
  type SiteGrantRow,
  type SiteSubscriptionFacts,
  type SiteTierCtx,
} from "@/lib/site-tier";
import {
  SITE_IMAGE_SPECS,
  checkSiteImageDims,
  logoNeedsBox,
  nextGalleryPosition,
  parseSitePhotoFile,
  siteImageStorageKeys,
  sitePhotoPath,
  visibleSiteImageKinds,
} from "@/lib/site-image-logic";
import { tenantAccessFor } from "@/lib/tenant-access";

const NOW = new Date("2026-12-10T15:00:00.000Z"); // 12:00 AR
const DAY = 86_400_000;
const grant = (source: string, over: Partial<SiteGrantRow> = {}): SiteGrantRow => ({
  source,
  startsAt: new Date(NOW.getTime() - 30 * DAY),
  endsAt: null,
  revokedAt: null,
  ...over,
});
const ctx = (saasPlan: SaasPlan, subscriptionCurrent: boolean): SiteTierCtx => ({ saasPlan, subscriptionCurrent });
const facts = (over: Partial<SiteSubscriptionFacts> = {}): SiteSubscriptionFacts => ({
  accessReason: "active",
  graceEndsOn: null,
  cancelEffectiveOn: null,
  pendingPlan: null,
  pendingPlanEffectiveOn: null,
  ...over,
});

describe("[GA-SIT-K1] nivel efectivo: la matriz de §4.1", () => {
  // Cada fila: [situación, plan, subscriptionCurrent (modo efectivo)] → [con LEGACY/PURCHASE/PLATFORM, solo ANNUAL_BONUS]
  const rows: [string, SaasPlan, boolean, "SITIO" | "BASE", "SITIO" | "BASE"][] = [
    ["suscripción al día", "CONSULTORIO", true, "SITIO", "SITIO"],
    ["en los días de gracia", "CONSULTORIO", true, "SITIO", "SITIO"],
    ["solo lectura por falta de pago", "CONSULTORIO", false, "SITIO", "BASE"],
    ["baja efectiva (CANCELLED)", "CLINICA", false, "SITIO", "BASE"],
    ["pasó de anual a mensual", "CLINICA", true, "SITIO", "SITIO"],
    ["bajó a Individual", "INDIVIDUAL", true, "SITIO", "BASE"],
    ["pagó lo vencido / volvió a Consultorio", "CONSULTORIO", true, "SITIO", "SITIO"],
  ];
  for (const [label, plan, current, withOther, onlyBonus] of rows) {
    it(label, () => {
      for (const src of ["LEGACY", "PURCHASE", "PLATFORM"]) {
        expect(siteTierFor([grant(src)], NOW, ctx(plan, current)), src).toBe(withOther);
      }
      expect(siteTierFor([grant("ANNUAL_BONUS")], NOW, ctx(plan, current))).toBe(onlyBonus);
    });
  }
  it("suspendido o dado de baja por Plataforma: lo decide la publicación (C-SIT13), no el nivel → 404", () => {
    const t = { siteEnabled: true, slug: "tmp", subscriptionStatus: "ACTIVE" as SubscriptionStatus, trialEndsAt: null, subscriptionStatusChangedAt: null };
    for (const status of ["SUSPENDED", "CLOSED"] as TenantStatus[]) {
      expect(sitePublishable({ ...t, status }, NOW)).toBe(false);
    }
  });
  it("vivo = sin revocar, ya empezó y antes del fin (exclusivo); un origen desconocido no cuenta; sin filas = Base", () => {
    const c = ctx("CONSULTORIO", true);
    expect(siteTierFor([], NOW, c)).toBe("BASE");
    expect(siteTierFor([grant("PLATFORM", { revokedAt: new Date(NOW.getTime() - DAY) })], NOW, c)).toBe("BASE");
    expect(siteTierFor([grant("PLATFORM", { startsAt: new Date(NOW.getTime() + 1) })], NOW, c)).toBe("BASE");
    expect(siteTierFor([grant("PLATFORM", { endsAt: NOW })], NOW, c)).toBe("BASE");
    expect(siteTierFor([grant("PLATFORM", { endsAt: new Date(NOW.getTime() + 1) })], NOW, c)).toBe("SITIO");
    expect(grantCounts(grant("REGALO"), NOW, c)).toBe(false);
  });
});

describe("[GA-SIT-K2] siteTierStatus", () => {
  it("prioridad del origen: PURCHASE > LEGACY > PLATFORM > ANNUAL_BONUS", () => {
    const all = [grant("ANNUAL_BONUS"), grant("PLATFORM"), grant("LEGACY"), grant("PURCHASE")];
    const c = ctx("CONSULTORIO", true);
    expect(siteTierStatus(all, NOW, c, facts()).source).toBe("PURCHASE");
    expect(siteTierStatus(all.slice(0, 3), NOW, c, facts()).source).toBe("LEGACY");
    expect(siteTierStatus(all.slice(0, 2), NOW, c, facts()).source).toBe("PLATFORM");
    expect(siteTierStatus(all.slice(0, 1), NOW, c, facts()).source).toBe("ANNUAL_BONUS");
  });
  it("paused: plan, baja y falta de pago; null si otro origen sostiene el Sitio (bonusPaused igual lo dice)", () => {
    const b = [grant("ANNUAL_BONUS")];
    expect(siteTierStatus(b, NOW, ctx("INDIVIDUAL", true), facts()).paused).toBe("plan");
    expect(siteTierStatus(b, NOW, ctx("CONSULTORIO", false), facts({ accessReason: "cancelled" })).paused).toBe("cancelled");
    expect(siteTierStatus(b, NOW, ctx("CONSULTORIO", false), facts({ accessReason: "past_due" })).paused).toBe("unpaid");
    expect(siteTierStatus(b, NOW, ctx("CONSULTORIO", false), facts({ accessReason: "trial_expired" })).paused).toBe("unpaid");
    const both = siteTierStatus([grant("PURCHASE"), ...b], NOW, ctx("INDIVIDUAL", true), facts());
    expect(both).toMatchObject({ tier: "SITIO", source: "PURCHASE", paused: null, bonusPaused: "plan", keepsUntil: null });
    expect(siteTierStatus(b, NOW, ctx("CONSULTORIO", true), facts()).paused).toBeNull();
  });
  it("[GA-C6-ZF-10] suspendido o dado de baja por Plataforma no se rotula «pago pendiente»: motivo propio «account»", () => {
    const b = [grant("ANNUAL_BONUS")];
    for (const accessReason of ["tenant_suspended", "tenant_closed"]) {
      expect(siteTierStatus(b, NOW, ctx("CONSULTORIO", false), facts({ accessReason })).paused).toBe("account");
    }
  });
  it("keepsUntil: cortesía con fin = su último día AR; comprado y de antes sin fin", () => {
    // Fin a las 00:00 AR del 20-dic (03:00 UTC): el último día vivo es el 19.
    const courtesy = grant("PLATFORM", { endsAt: new Date("2026-12-20T03:00:00.000Z") });
    expect(siteTierStatus([courtesy], NOW, ctx("CONSULTORIO", true), facts()).keepsUntil).toBe("2026-12-19");
    expect(siteTierStatus([grant("LEGACY")], NOW, ctx("CONSULTORIO", true), facts()).keepsUntil).toBeNull();
    expect(siteTierStatus([grant("PURCHASE")], NOW, ctx("CONSULTORIO", true), facts()).keepsUntil).toBeNull();
  });
  it("keepsUntil de la bonificación: el primero entre su fin, la gracia, la baja (X−1) y la bajada a Individual (X−1)", () => {
    const bonus = grant("ANNUAL_BONUS", { endsAt: new Date("2027-12-01T03:00:00.000Z") });
    const c = ctx("CONSULTORIO", true);
    expect(siteTierStatus([bonus], NOW, c, facts()).keepsUntil).toBe("2027-11-30");
    expect(siteTierStatus([bonus], NOW, c, facts({ graceEndsOn: "2026-12-15" })).keepsUntil).toBe("2026-12-15");
    expect(siteTierStatus([bonus], NOW, c, facts({ cancelEffectiveOn: "2027-01-04" })).keepsUntil).toBe("2027-01-03");
    expect(
      siteTierStatus([bonus], NOW, c, facts({ pendingPlan: "INDIVIDUAL", pendingPlanEffectiveOn: "2027-01-04" })).keepsUntil
    ).toBe("2027-01-03");
    // Pasar a otro plan elegible (o a mensual) no la hace caer.
    expect(
      siteTierStatus([bonus], NOW, c, facts({ pendingPlan: "CONSULTORIO", pendingPlanEffectiveOn: "2027-01-04" })).keepsUntil
    ).toBe("2027-11-30");
  });
  it("hadSite: hubo algún otorgamiento, aunque esté revocado", () => {
    const revoked = grant("PLATFORM", { revokedAt: new Date(NOW.getTime() - DAY) });
    expect(siteTierStatus([revoked], NOW, ctx("CONSULTORIO", true), facts())).toMatchObject({ tier: "BASE", hadSite: true });
    expect(siteTierStatus([], NOW, ctx("CONSULTORIO", true), facts()).hadSite).toBe(false);
  });
  it("siteSubscriptionFacts: la gracia y la baja solo cortan con enforce; la bajada a Individual siempre", () => {
    const grace = { mode: "grace" as const, reason: "past_due_grace", daysLeft: 3 };
    const sub = {
      cancelAtPeriodEnd: true,
      cancelEffectiveOn: new Date("2027-01-04T00:00:00.000Z"), // @db.Date
      pendingPlan: "INDIVIDUAL" as SaasPlan,
      pendingPlanEffectiveOn: new Date("2027-02-04T00:00:00.000Z"),
    };
    expect(siteSubscriptionFacts(grace, sub, NOW, "enforce")).toEqual({
      accessReason: "past_due_grace",
      graceEndsOn: "2026-12-12",
      cancelEffectiveOn: "2027-01-04",
      pendingPlan: "INDIVIDUAL",
      pendingPlanEffectiveOn: "2027-02-04",
    });
    expect(siteSubscriptionFacts(grace, sub, NOW, "banner")).toMatchObject({ graceEndsOn: null, cancelEffectiveOn: null, pendingPlanEffectiveOn: "2027-02-04" });
    expect(siteSubscriptionFacts(grace, { ...sub, cancelAtPeriodEnd: false }, NOW, "enforce").cancelEffectiveOn).toBeNull();
    expect(siteSubscriptionFacts(grace, null, NOW, "enforce")).toMatchObject({ pendingPlan: null, cancelEffectiveOn: null });
  });
});

// ──────────────────────────────────────────────────────────────────────
// DTO
// ──────────────────────────────────────────────────────────────────────

const LOGO_AT = new Date("2026-11-01T12:00:00.000Z");
const IMG_ID = (n: number) => `ckimg${String(n).padStart(20, "0")}`;
const image = (kind: string, n: number, position = 0): ClinicSiteImageInput => ({
  id: IMG_ID(n),
  kind,
  position,
  width: kind === "BASE_SIDE" ? 1600 : 1200,
  height: kind === "BASE_SIDE" ? 1600 : 900,
  focusX: 40,
  focusY: 55,
  caption: kind === "GALLERY" ? `Sala ${n}` : "no viaja",
});

function input(over: Partial<ClinicSiteInput> = {}): ClinicSiteInput {
  const pro = (id: string, name: string) =>
    ({ id, name, specialty: "Kinesiología", licenseNumber: "MN 1", acceptedInsurerIds: ["os-1"], photoUrl: null }) as ClinicSiteClinicInput["practitioners"][number];
  return {
    tenant: {
      slug: "tmp",
      name: "TMP Kinesiología",
      siteTagline: "Rehabilitación en Rosario",
      publicDescription: "Kinesiología y osteopatía.",
      phone: "3415550000",
      whatsapp: "5493415550000",
      logoStorageKey: "tenant/logo.jpg",
      logoUpdatedAt: LOGO_AT,
    },
    clinic: {
      openingSummary: "Lun a vie 8 a 19",
      practitioners: [pro("pro-a", "Ana Pérez"), pro("pro-b", "Beto Ruiz")],
      services: [
        { id: "svc-1", name: "Kinesiología", durationMin: 45, priceCents: 900_000, practitionerId: null, practitionerIds: ["pro-a", "pro-b"] },
      ],
    },
    locations: [
      { name: "Centro", address: "Córdoba 1234", addressLine2: null, city: "Rosario", province: "Santa Fe", arrivalNote: "Timbre 3 A." },
      { name: "Norte", address: "Alberdi 50", addressLine2: null, city: "Rosario", province: "Santa Fe", arrivalNote: null },
    ],
    insurers: [{ id: "os-1", name: "OSDE", isParticular: false }],
    showPublicPrice: { "pro-a": true, "pro-b": true },
    practitionerPrices: {},
    particularCopagoCents: 800_000,
    practitionerHours: { "pro-a": [{ dow: 1, startMin: 480, endMin: 840, validFrom: null, validUntil: null }] },
    today: "2026-12-10",
    practitionerBios: { "pro-a": "Trabajo con deportistas desde 2010.", "pro-b": null },
    serviceDescriptions: { "svc-1": "Sesiones de 45 minutos con ejercicios." },
    images: [image("BASE_SIDE", 1), image("COVER", 2), image("GALLERY", 3, 1), image("GALLERY", 4, 0)],
    ...over,
  };
}
const site = (s: Partial<TenantSiteSettings>): TenantSiteSettings => ({ ...TENANT_SITE_DEFAULTS, ...s });
const PRECISA = site({ template: "PRECISA", instagram: "tmp.kine", visitNote: "Traé ropa cómoda." });

describe("[GA-SIT-K3] Base: lo que el nivel no muestra no viaja", () => {
  for (const layout of ["SPLIT", "CENTERED"] as const) {
    it(`Base «${layout === "SPLIT" ? "Partida" : "Centrada"}»`, () => {
      const s = assembleClinicSite(input({ tier: "BASE", site: { ...PRECISA, baseLayout: layout } }));
      expect(() => clinicSiteSchema.parse(s)).not.toThrow();
      expect(s).toMatchObject({
        tier: "base",
        template: null,
        description: null,
        practitioners: [],
        coverages: [],
        openingSummary: null,
        instagram: null,
        visitNote: null,
        online: { bookingOpen: true }, // calculado antes del recorte
        tagline: "Rehabilitación en Rosario",
      });
      expect(s.images.cover).toBeNull();
      expect(s.images.gallery).toEqual([]);
      const json = JSON.stringify(s);
      for (const leak of ["Ana Pérez", "OSDE", "Kinesiología y osteopatía.", "tmp.kine", "Traé ropa", "Trabajo con", "Timbre"]) {
        expect(json, leak).not.toContain(leak);
      }
      if (layout === "CENTERED") {
        expect(s.baseLayout).toBe("centrada");
        expect(s.contact).toEqual({ phone: null, whatsapp: "5493415550000" });
        expect(s.locations.map((l) => l.name)).toEqual(["Centro"]);
        expect(s.images.baseSide).toBeNull();
      } else {
        expect(s.baseLayout).toBe("partida");
        expect(s.contact).toEqual({ phone: null, whatsapp: null });
        expect(s.locations).toEqual([]);
        expect(s.images.baseSide).toMatchObject({ url: `/tmp/foto/${IMG_ID(1)}-l.jpg`, thumbUrl: `/tmp/foto/${IMG_ID(1)}-s.jpg`, caption: null });
        expect(s.logoBoxed).toBe(true); // logo JPG: va en recuadro
      }
    });
  }
  it("sin turnero, Base sigue con «Sacar turno» apagado y sin nada más", () => {
    const s = assembleClinicSite(input({ tier: "BASE", clinic: null }));
    expect(s.online).toEqual({ bookingOpen: false });
  });
});

describe("Sitio «Precisa» y el clásico", () => {
  it("Precisa: interruptores prendidos → presentaciones, extractos, Instagram e indicaciones; sin fotos ni «Antes de venir»", () => {
    const s = assembleClinicSite(input({ tier: "SITIO", site: { ...PRECISA, showPrices: true } }));
    expect(() => clinicSiteSchema.parse(s)).not.toThrow();
    expect(s).toMatchObject({ tier: "sitio", template: "precisa", instagram: "tmp.kine", visitNote: null });
    expect(s.practitioners[0].bio).toBe("Trabajo con deportistas desde 2010.");
    expect(s.practitioners[1].bio).toBeNull();
    expect(s.practitioners[0].services[0].description).toBe("Sesiones de 45 minutos con ejercicios.");
    expect(s.locations[0].arrivalNote).toBe("Timbre 3 A.");
    expect(s.images).toEqual({ baseSide: null, cover: null, gallery: [] }); // «Precisa» no usa fotos
    expect(s.practitioners[0].services[0].priceCents).toBe(800_000);
  });
  it("Cálida (del CHECK, todavía no construida) se pinta como «Precisa»", () => {
    const s = assembleClinicSite(input({ tier: "SITIO", site: site({ template: "CALIDA", visitNote: "x" }) }));
    expect(s.template).toBe("precisa");
    expect(s.visitNote).toBeNull();
  });
  it("interruptores apagados: la sección no viaja", () => {
    const s = assembleClinicSite(
      input({
        tier: "SITIO",
        site: { ...PRECISA, showHours: false, showLocations: false, showCoverages: false, showServices: false },
      })
    );
    expect(s.openingSummary).toBeNull();
    expect(s.practitioners.every((p) => p.hours.length === 0 && p.services.length === 0)).toBe(true);
    expect(s.locations).toEqual([]);
    expect(s.coverages).toEqual([]);
    expect(s.online.bookingOpen).toBe(true);
    const off = assembleClinicSite(input({ tier: "SITIO", site: { ...PRECISA, showPractitioners: false } }));
    expect(off.practitioners).toEqual([]);
    expect(off.online.bookingOpen).toBe(true);
    const noDesc = assembleClinicSite(input({ tier: "SITIO", site: { ...PRECISA, showServiceDescriptions: false } }));
    expect(noDesc.practitioners[0].services[0].description).toBeNull();
  });
  it("clásico (C-SIT14): sin entradas nuevas da lo de antes del deploy; los interruptores y lo nuevo no rigen", () => {
    const legacy = assembleClinicSite(input({ tier: undefined, site: undefined, practitionerBios: undefined, serviceDescriptions: undefined, images: undefined }));
    const withRow = assembleClinicSite(input({ tier: "SITIO", site: site({ showPrices: false, showHours: false, instagram: "tmp.kine" }) }));
    for (const s of [legacy, withRow]) {
      expect(s).toMatchObject({ tier: "sitio", template: "clasica", instagram: null, visitNote: null, openingSummary: "Lun a vie 8 a 19" });
      expect(s.practitioners[0].services[0].priceCents).toBe(800_000); // como hoy: manda `showPublicPrice`
      expect(s.practitioners[0].bio).toBeNull();
      expect(s.practitioners[0].services[0].description).toBeNull();
      expect(s.locations[0].arrivalNote).toBeNull();
      expect(s.images).toEqual({ baseSide: null, cover: null, gallery: [] });
    }
  });
});

describe("[GA-SIT-K4] showPrices", () => {
  it("apagado → todo priceCents null aunque el profesional lo muestre", () => {
    const s = assembleClinicSite(input({ tier: "SITIO", site: { ...PRECISA, showPrices: false } }));
    expect(s.practitioners.flatMap((p) => p.services.map((x) => x.priceCents))).toEqual([null, null]);
  });
  it("prendido → manda igual el `showPublicPrice` de cada uno", () => {
    const s = assembleClinicSite(input({ tier: "SITIO", site: { ...PRECISA, showPrices: true }, showPublicPrice: { "pro-a": false, "pro-b": true } }));
    expect(s.practitioners.map((p) => p.services[0].priceCents)).toEqual([null, 800_000]);
  });
});

describe("[GA-SIT-K5] showBios", () => {
  it("apagado → ninguna presentación", () => {
    const s = assembleClinicSite(input({ tier: "SITIO", site: { ...PRECISA, showBios: false } }));
    expect(s.practitioners.map((p) => p.bio)).toEqual([null, null]);
    expect(JSON.stringify(s)).not.toContain("deportistas");
  });
});

describe("[GA-C6-ZF-11] la foto del profesional viaja solo si el estilo la pinta (C-SIT3)", () => {
  // Hotfix del 29-nov: «Precisa» pasó a pintar la foto del profesional (tarjeta con la foto en el tercio superior).
  it("«Precisa» y el clásico (template NULL) la llevan", () => {
    const withPhoto = (over: Partial<ClinicSiteInput>) => {
      const base = input(over);
      const pros = base.clinic!.practitioners.map((p) => ({ ...p, photoUrl: `/api/public/pro-photo/${p.id}?v=1700000000000` }));
      return { ...base, clinic: { ...base.clinic!, practitioners: pros } };
    };
    const precisa = assembleClinicSite(withPhoto({ tier: "SITIO", site: PRECISA }));
    expect(precisa.practitioners.length).toBeGreaterThan(0);
    expect(precisa.practitioners[0].photoUrl).toBe("/api/public/pro-photo/pro-a?v=1700000000000");
    const classic = assembleClinicSite(withPhoto({ tier: "SITIO", site: site({ template: null }) }));
    expect(classic.practitioners[0].photoUrl).toBe("/api/public/pro-photo/pro-a?v=1700000000000");
  });
});

describe("[GA-SIT-K6] schema cerrado", () => {
  it("rechaza un campo de más arriba y en las fotos (también el permiso de /consultorios)", () => {
    const s = assembleClinicSite(input({ tier: "SITIO", site: PRECISA }));
    expect(() => clinicSiteSchema.parse(s)).not.toThrow();
    expect(() => clinicSiteSchema.parse({ ...s, showcaseListed: true })).toThrow();
    expect(() => clinicSiteSchema.parse({ ...s, grants: [] })).toThrow();
    expect(() => clinicSiteSchema.parse({ ...s, images: { ...s.images, storageKey: "x" } })).toThrow();
    expect(() => clinicSiteSchema.parse({ ...s, template: "otro" })).toThrow();
    const cal = assembleClinicSite(input({ tier: "BASE" }));
    expect(() => clinicSiteSchema.parse({ ...cal, images: { ...cal.images, baseSide: { ...cal.images.baseSide, storageKey: "t/site/x/l.jpg" } } })).toThrow();
  });
});

describe("[GA-SIT-K7] índice + detalle: ida y vuelta y tamaños", () => {
  it("índice sin presentaciones, extractos ni galería; detalle los devuelve; un detalle viejo no se pinta en Base", () => {
    const s = assembleClinicSite(input({ tier: "SITIO", site: PRECISA }));
    const compact = JSON.parse(JSON.stringify(compactClinicSite(s)));
    expect(JSON.stringify(compact)).not.toMatch(/deportistas|Sesiones de 45/);
    const rich = JSON.parse(JSON.stringify(clinicSiteRichOf(s)));
    expect(expandClinicSite(compact, rich)).toEqual(s);
    expect(clinicSiteSchema.parse(expandClinicSite(compact))).toBeTruthy();
    const base = assembleClinicSite(input({ tier: "BASE" }));
    expect(clinicSiteRichOf(base)).toBeNull();
    expect(withClinicSiteRich(base, { ...rich, slug: "tmp" })).toBe(base);
    expect(withClinicSiteRich(s, { ...rich, slug: "otro" })).toBe(s);
  });
  it("200 sedes en el índice < 1 MB; el peor detalle < 32 kB", () => {
    const pros = Array.from({ length: 5 }, (_, i) => ({ id: `pro-${i}`, name: `Profesional Número ${i}`, specialty: "Kinesiología deportiva", licenseNumber: "MN 123456", acceptedInsurerIds: [], photoUrl: null }));
    const services = Array.from({ length: 10 }, (_, i) => ({ id: `svc-${i}-xxxxxxxxxxxxxxxxxxxxx`, name: `Servicio de kinesiología ${i}`, durationMin: 45, priceCents: 900_000, practitionerId: null, practitionerIds: pros.map((p) => p.id) }));
    const one = (n: number) =>
      compactClinicSite(
        assembleClinicSite(
          input({
            tenant: { ...input().tenant, slug: `consultorio-${n}`, name: `Consultorio ${n}` },
            clinic: { openingSummary: "Lun a vie 8 a 19", practitioners: pros as ClinicSiteClinicInput["practitioners"], services },
            tier: "SITIO",
            site: { ...PRECISA, visitNote: "á".repeat(240) },
            locations: Array.from({ length: 3 }, (_, i) => ({ name: `Sede ${i}`, address: "Avenida Siempreviva 742", addressLine2: "3.º B", city: "Rosario", province: "Santa Fe", arrivalNote: "é".repeat(200) })),
          })
        )
      );
    const index = JSON.stringify(Array.from({ length: 200 }, (_, n) => one(n)));
    expect(Buffer.byteLength(index)).toBeLessThan(1024 * 1024);

    const bigPros = Array.from({ length: 20 }, (_, i) => ({ ...pros[0], id: `pro-${i}` }));
    const bigSvcs = Array.from({ length: 40 }, (_, i) => ({ ...services[0], id: `svc-${i}-xxxxxxxxxxxxxxxxxxxxx`, practitionerIds: bigPros.map((p) => p.id) }));
    const worst = clinicSiteRichOf(
      assembleClinicSite(
        input({
          clinic: { openingSummary: null, practitioners: bigPros as ClinicSiteClinicInput["practitioners"], services: bigSvcs },
          tier: "SITIO",
          site: PRECISA,
          // Texto real en castellano (tildes y eñes sueltas, ~1,07 bytes por carácter), al tope de cada campo.
          practitionerBios: Object.fromEntries(bigPros.map((p) => [p.id, "Rehabilitación kinésica señora ".repeat(13).slice(0, 400)])),
          serviceDescriptions: Object.fromEntries(bigSvcs.map((s) => [s.id, "Sesión de osteopatía estructural ".repeat(30)])),
        })
      )
    );
    expect(Buffer.byteLength(JSON.stringify(worst))).toBeLessThan(32 * 1024);
  });
});

describe("[GA-SIT-K9] JSON-LD describe lo que se ve", () => {
  const O = "https://consultorio-online.com";
  it("Base «Partida» sin dirección ni descripción; «Centrada» con la dirección de la principal", () => {
    const split = clinicSiteJsonLd(assembleClinicSite(input({ tier: "BASE", site: site({ baseLayout: "SPLIT" }) })), O);
    expect(split).not.toHaveProperty("address");
    expect(split).not.toHaveProperty("description");
    expect(split).not.toHaveProperty("telephone");
    expect(split).toMatchObject({ "@type": "MedicalClinic", url: `${O}/tmp`, potentialAction: { "@type": "ReserveAction" } });
    const centered = clinicSiteJsonLd(assembleClinicSite(input({ tier: "BASE", site: site({ baseLayout: "CENTERED" }) })), O);
    expect(centered.address).toEqual([{ "@type": "PostalAddress", streetAddress: "Córdoba 1234", addressLocality: "Rosario", addressRegion: "Santa Fe", addressCountry: "AR" }]);
  });
  it("Sitio: `sameAs` con el Instagram, `image` (portada si el estilo la usa; si no, el logo) y horarios en un estilo nuevo", () => {
    const ld = clinicSiteJsonLd(assembleClinicSite(input({ tier: "SITIO", site: PRECISA })), O);
    expect(ld.sameAs).toEqual(["https://www.instagram.com/tmp.kine/"]);
    expect(ld.image).toBe(`${O}/tmp/logo?v=${LOGO_AT.getTime()}`);
    expect(ld.openingHoursSpecification).toEqual([
      { "@type": "OpeningHoursSpecification", dayOfWeek: "https://schema.org/Monday", opens: "08:00", closes: "14:00" },
    ]);
    // Con portada (un estilo con fotos, armado a mano porque todavía no hay uno disponible).
    const s = assembleClinicSite(input({ tier: "SITIO", site: PRECISA }));
    const withCover = { ...s, images: { ...s.images, cover: { url: "/tmp/foto/x-l.jpg", thumbUrl: "/tmp/foto/x-s.jpg", width: 1600, height: 1200, focusX: 50, focusY: 50, caption: null } } };
    expect(clinicSiteJsonLd(withCover, O).image).toBe(`${O}/tmp/foto/x-l.jpg`);
    const classic = clinicSiteJsonLd(assembleClinicSite(input()), O);
    expect(classic).not.toHaveProperty("openingHoursSpecification");
    expect(classic).not.toHaveProperty("sameAs");
  });
});

describe("[GA-SIT-K10] extracto de la descripción", () => {
  it("corta en palabra, con «…», hasta 200 grafemas", () => {
    const text = "palabra ".repeat(40); // 320
    const ex = serviceExcerpt(text)!;
    expect(ex.endsWith("palabra…")).toBe(true);
    expect(Array.from(ex).length).toBeLessThanOrEqual(200);
    expect(serviceExcerpt("  corto  \n texto ")).toBe("corto texto");
    expect(serviceExcerpt("   ")).toBeNull();
    expect(serviceExcerpt(null)).toBeNull();
    expect(serviceExcerpt("x".repeat(300))!.length).toBe(200);
  });
  it("no parte un emoji (ni uno compuesto con ZWJ)", () => {
    const family = "👩‍👩‍👧";
    const text = "a".repeat(198) + family + " fin y más texto después";
    const ex = serviceExcerpt("a".repeat(197) + family + family + family)!;
    expect(ex.includes("‍") ? ex.match(/👩‍👩‍👧/g)?.join("").length : 0).not.toBeUndefined();
    for (const out of [serviceExcerpt(text)!, ex]) {
      // Ningún surrogate suelto ni ZWJ colgando al final.
      expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      expect(out.replace(/…$/, "")).not.toMatch(/‍$/);
    }
  });
});

describe("[GA-SIT-K11] sitePublishable (C-SIT13)", () => {
  const prevEnf = process.env.TENANT_ACCESS_ENFORCEMENT;
  afterEach(() => {
    if (prevEnf === undefined) delete process.env.TENANT_ACCESS_ENFORCEMENT;
    else process.env.TENANT_ACCESS_ENFORCEMENT = prevEnf;
  });
  const t = (status: TenantStatus, subscriptionStatus: SubscriptionStatus, changedDaysAgo = 40) => ({
    siteEnabled: true,
    slug: "tmp",
    status,
    subscriptionStatus,
    trialEndsAt: null,
    subscriptionStatusChangedAt: new Date(NOW.getTime() - changedDaysAgo * DAY),
  });
  it("solo lectura (falta de pago, baja de la suscripción) → publica; suspendido y de baja → no; con enforce y con banner", () => {
    for (const enf of ["enforce", "banner", "off"]) {
      process.env.TENANT_ACCESS_ENFORCEMENT = enf;
      expect(tenantAccessFor(t("ACTIVE", "PAST_DUE"), NOW).mode).toBe("read_only");
      expect(sitePublishable(t("ACTIVE", "PAST_DUE"), NOW), enf).toBe(true);
      expect(sitePublishable(t("ACTIVE", "CANCELLED"), NOW), enf).toBe(true);
      expect(sitePublishable(t("ACTIVE", "ACTIVE"), NOW), enf).toBe(true);
      expect(sitePublishable(t("SUSPENDED", "ACTIVE"), NOW), enf).toBe(false);
      expect(sitePublishable(t("CLOSED", "ACTIVE"), NOW), enf).toBe(false);
    }
  });
  it("apagado, slug con forma inválida o reservado → no", () => {
    expect(sitePublishable({ ...t("ACTIVE", "ACTIVE"), siteEnabled: false }, NOW)).toBe(false);
    expect(sitePublishable({ ...t("ACTIVE", "ACTIVE"), slug: "Tmp" }, NOW)).toBe(false);
    expect(sitePublishable({ ...t("ACTIVE", "ACTIVE"), slug: "consultorios" }, NOW)).toBe(false);
    expect(sitePublishable({ ...t("ACTIVE", "ACTIVE"), slug: "precios" }, NOW)).toBe(false);
  });
});

describe("[GA-SIT-K12] estilo", () => {
  it("Sitio + NULL → «clasica»; en Base no sale; lo no construido → «precisa»; un Sitio nuevo nace con el disponible", () => {
    expect(siteTemplateView(null)).toBe("clasica");
    expect(siteTemplateView("PRECISA")).toBe("precisa");
    expect(siteTemplateView("EDITORIAL")).toBe("precisa");
    expect(siteTemplateView("<script>")).toBe("precisa");
    expect(assembleClinicSite(input({ tier: "SITIO", site: site({ template: null }) })).template).toBe("clasica");
    expect(assembleClinicSite(input({ tier: "BASE", site: site({ template: "PRECISA" }) })).template).toBeNull();
    expect(SITE_TEMPLATES_AVAILABLE).toEqual(["PRECISA"]);
    expect(templateForNewSite(null)).toBe("PRECISA");
    expect(templateForNewSite("CALIDA")).toBe("PRECISA");
    expect(templateForNewSite("PRECISA")).toBe("PRECISA");
  });
});

describe("[GA-SIT-K13] reglas de imágenes", () => {
  it("claves y ruta pública: forma cerrada, nada de ids con ruta", () => {
    expect(siteImageStorageKeys("tenant_1", IMG_ID(7))).toEqual({
      storageKey: `tenant_1/site/${IMG_ID(7)}/l.jpg`,
      thumbKey: `tenant_1/site/${IMG_ID(7)}/s.jpg`,
    });
    expect(() => siteImageStorageKeys("../otro", IMG_ID(7))).toThrow();
    expect(() => siteImageStorageKeys("t", "../../logo")).toThrow();
    expect(sitePhotoPath("tmp", IMG_ID(7), "s")).toBe(`/tmp/foto/${IMG_ID(7)}-s.jpg`);
    expect(parseSitePhotoFile(`${IMG_ID(7)}-l.jpg`)).toEqual({ imageId: IMG_ID(7), variant: "l" });
    for (const bad of [`${IMG_ID(7)}-x.jpg`, `${IMG_ID(7)}-l.png`, "logo.png", `../${IMG_ID(7)}-l.jpg`, `${IMG_ID(7)}-l.jpg?x=1`]) {
      expect(parseSitePhotoFile(bad), bad).toBeNull();
    }
  });
  it("medidas: proporción, mínimo, tope y chica = mitad", () => {
    expect(checkSiteImageDims("BASE_SIDE", { w: 1600, h: 1600 }, { w: 800, h: 800 })).toEqual({ ok: true });
    expect(checkSiteImageDims("BASE_SIDE", { w: 1200, h: 1201 }, { w: 600, h: 600 })).toEqual({ ok: true });
    expect(checkSiteImageDims("BASE_SIDE", { w: 1100, h: 1100 }, { w: 550, h: 550 })).toEqual({ ok: false, error: "too_small" });
    expect(checkSiteImageDims("BASE_SIDE", { w: 1600, h: 1200 }, { w: 800, h: 600 })).toEqual({ ok: false, error: "ratio" });
    expect(checkSiteImageDims("COVER", { w: 1600, h: 1200 }, { w: 800, h: 600 })).toEqual({ ok: true });
    expect(checkSiteImageDims("COVER", { w: 2400, h: 1800 }, { w: 1200, h: 900 })).toEqual({ ok: false, error: "too_large" });
    expect(checkSiteImageDims("GALLERY", { w: 1200, h: 900 }, { w: 500, h: 450 })).toEqual({ ok: false, error: "thumb" });
    expect(checkSiteImageDims("GALLERY", { w: 800, h: 600 }, { w: 400, h: 300 })).toEqual({ ok: true });
    expect(SITE_IMAGE_SPECS.GALLERY.max).toBe(6);
    expect(nextGalleryPosition([0, 1, 3])).toBe(2);
    expect(nextGalleryPosition([0, 1, 2, 3, 4, 5])).toBeNull();
  });
  it("qué se ve hoy: Base «Partida» el lateral, «Centrada» nada; Sitio sin fotos en «Precisa» y en el clásico", () => {
    const v = (tier: "BASE" | "SITIO", baseLayout: "SPLIT" | "CENTERED", template: "clasica" | "calida" | "precisa", showGallery = true) =>
      [...visibleSiteImageKinds({ tier, baseLayout, template, showGallery })].sort();
    expect(v("BASE", "SPLIT", "precisa")).toEqual(["BASE_SIDE"]);
    expect(v("BASE", "CENTERED", "precisa")).toEqual([]);
    expect(v("SITIO", "SPLIT", "precisa")).toEqual([]);
    expect(v("SITIO", "SPLIT", "clasica")).toEqual([]);
    expect(v("SITIO", "SPLIT", "calida")).toEqual(["COVER", "GALLERY"]);
    expect(v("SITIO", "SPLIT", "calida", false)).toEqual(["COVER"]);
    expect(logoNeedsBox("t/logo.png")).toBe(false);
    expect(logoNeedsBox("t/logo.JPG")).toBe(true);
    expect(logoNeedsBox(null)).toBe(false);
  });
});
