import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA-SIT-UE] Configuración › «Sitio web» con los niveles (diseño de la corrida 6 §4.1, §4.8, §4.10; SIT-D §3.4 y §6).
 * Recortes del 21-nov: un solo estilo («Precisa»), sin vista previa con link → [UE2] pasa a ser «dejar el clásico».
 *
 * Sin jsdom (patrón del repo): render estático de los componentes reales y la lógica del guardado con el zod REAL del
 * server (`SiteSettingsInput`); se reemplazan solo las server actions (la red), el toast y el confirm.
 */
vi.mock("@/lib/clinic-site-settings", () => ({ getSiteSettings: vi.fn(), updateSiteSettings: vi.fn() }));
vi.mock("@/lib/clinic-site-request", () => ({ requestSiteUpgrade: vi.fn() }));
vi.mock("@/lib/clinic-showcase-settings", () => ({ setShowcaseListing: vi.fn() }));
vi.mock("@/lib/clinic-site-images", () => ({ uploadSiteImage: vi.fn(), removeSiteImage: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/configuracion" }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));

import { SiteForm, classicLeaveDialog, saveSiteForm, formFromSettings } from "@/components/configuracion/panels/site-panel";
import {
  editorFormDirty,
  editorFormFrom,
  editorInput,
  formatDayKey,
  siteSavedSummary,
  siteSourceLine,
  siteTierBand,
  siteTierLabel,
  SITE_TIER_COPY,
} from "@/components/configuracion/panels/site-panel/site-panel-logic";
import { SiteUpgradeCard, SITE_UPGRADE_COPY, sitePaymentOptions } from "@/components/configuracion/panels/site-panel/site-upgrade";
import { SITE_SECTION_ROWS, sectionRowVisible } from "@/components/configuracion/panels/site-panel/site-panel-logic";
import { ShowcaseCard, SHOWCASE_CARD_COPY, showcaseConfirmFor } from "@/components/configuracion/panels/site-panel/showcase-card";
import { BASE_LAYOUT_COPY } from "@/components/configuracion/panels/site-panel/base-layout-field";
import { SITE_CONTENT_COPY } from "@/components/configuracion/panels/site-panel/site-content-fields";
import { SITE_SETTINGS_COPY, type SiteEditor, type SiteSettings } from "@/lib/clinic-site-settings-schemas";
import { TENANT_SITE_DEFAULTS, SITE_SECTION_TOGGLES } from "@/lib/clinic-site-types";
import type { SiteTierStatus } from "@/lib/site-tier";
import { formatARS } from "@/lib/format";

const tier = (over: Partial<SiteTierStatus> = {}): SiteTierStatus => ({
  tier: "BASE",
  source: null,
  paused: null,
  bonusPaused: null,
  keepsUntil: null,
  hadSite: false,
  ...over,
});

const toggles = Object.fromEntries(SITE_SECTION_TOGGLES.map((k) => [k, TENANT_SITE_DEFAULTS[k]])) as Record<
  (typeof SITE_SECTION_TOGGLES)[number],
  boolean
>;

const editor = (over: Partial<SiteEditor> = {}): SiteEditor => ({
  tier: tier(),
  panel: "base",
  content: { baseLayout: "SPLIT", template: null, instagram: null, visitNote: null, ...toggles },
  siteUpdatedAt: null,
  request: null,
  templates: ["PRECISA"],
  locations: [
    { id: "loc_1", name: "Centro", isPrimary: true, arrivalNote: null },
    { id: "loc_2", name: "Fisherton", isPrimary: false, arrivalNote: "Tocá el timbre 3 A" },
  ],
  bios: { written: 1, total: 3 },
  sitePriceCents: 14_900_000,
  annualBonus: { planLabels: ["Consultorio", "Clínica"] },
  showcase: { listed: false, listedAt: null, label: null, defaultLabel: "Kinesiología y osteopatía", hiddenAt: null, hiddenReason: null },
  ...over,
});

const settings = (ed?: SiteEditor, over: Partial<SiteSettings> = {}): SiteSettings => ({
  slug: "zz-situe",
  sitePath: "/zz-situe",
  siteEnabled: true,
  siteEnabledAt: null,
  siteTagline: "Kinesiología en Rosario",
  publicDescription: "Atendemos con turno.",
  phone: "0341 455-1234",
  whatsapp: "+5493415551234",
  publicEmail: "hola@zz.test",
  hasLogo: true,
  slugReserved: false,
  updatedAt: "2026-11-20T12:00:00.000Z",
  editor: ed,
  ...over,
});

const html = (s: SiteSettings, extra: Partial<React.ComponentProps<typeof SiteForm>> = {}) =>
  renderToStaticMarkup(<SiteForm settings={s} onReload={() => {}} {...extra} />);

describe("[GA-SIT-UE] Configuración › Sitio web con niveles", () => {
  it("[GA-SIT-UE1] los cuatro estados: etiqueta, aviso del pedido y ajustes del Sitio solo con el Sitio", () => {
    const base = html(settings(editor()));
    expect(base).toContain('data-panel="base"');
    expect(base).toContain(SITE_TIER_COPY.baseLabel);
    expect(base).not.toContain(SITE_CONTENT_COPY.sectionsTitle);

    const req = html(settings(editor({ panel: "requested", request: { requestedAt: "2026-11-19T10:00:00.000Z", payment: "ONE_TIME", template: null } })));
    expect(req).toContain('data-panel="requested"');
    expect(req).toContain(SITE_TIER_COPY.requested);

    const site = html(settings(editor({ panel: "site", tier: tier({ tier: "SITIO", source: "PURCHASE", hadSite: true }), content: { ...editor().content, template: "PRECISA" } })));
    expect(site).toContain(SITE_TIER_COPY.siteLabel);
    expect(site).toContain("Lo compraste: es tuyo y no se vuelve a cobrar.");
    expect(site).toContain(SITE_CONTENT_COPY.sectionsTitle);
    expect(site).toContain(SITE_CONTENT_COPY.instagram);
    expect(site).toContain(SITE_CONTENT_COPY.arrival("Fisherton"));
    expect(site).toContain("Tocá el timbre 3 A");
    expect(site).toContain(SITE_CONTENT_COPY.bios(1, 3));
    // Un solo estilo: «Precisa», sin selector de los diferidos.
    expect(site).toContain(">Precisa<");
    expect(site).not.toContain("Cálida");

    const fallen = html(settings(editor({ panel: "fallen", tier: tier({ hadSite: true, paused: "unpaid", bonusPaused: "unpaid" }) })));
    expect(fallen).toContain(SITE_TIER_COPY.fallenLabel);
    expect(fallen).toContain("pago pendiente");
    expect(fallen).not.toContain(SITE_CONTENT_COPY.sectionsTitle);
    expect(siteTierLabel("fallen")).toBe(SITE_TIER_COPY.fallenLabel);
  });

  it("[GA-SIT-UE1b] «Mejorá tu sitio» con el precio de la oferta; pedido enviado deshabilita; caído muestra lo guardado", () => {
    const base = renderToStaticMarkup(<SiteUpgradeCard editor={editor()} hasSideImage={false} onRequested={() => {}} />);
    expect(base).toContain(formatARS(14_900_000));
    expect(base).toContain("por única vez");
    expect(base).toMatch(new RegExp(`<button(?![^>]*disabled)[^>]*>${SITE_UPGRADE_COPY.request}</button>`));
    const cheaper = renderToStaticMarkup(<SiteUpgradeCard editor={editor({ sitePriceCents: 16_900_000 })} hasSideImage={false} onRequested={() => {}} />);
    expect(cheaper).toContain(formatARS(16_900_000));

    const req = renderToStaticMarkup(<SiteUpgradeCard editor={editor({ panel: "requested" })} hasSideImage={false} onRequested={() => {}} />);
    expect(req).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*>${SITE_UPGRADE_COPY.requested}</button>`));

    const fallen = renderToStaticMarkup(
      <SiteUpgradeCard editor={editor({ panel: "fallen", content: { ...editor().content, template: "PRECISA" } })} hasSideImage onRequested={() => {}} />
    );
    expect(fallen).toContain(SITE_UPGRADE_COPY.fallenTitle);
    expect(fallen).toContain("Guardamos tu estilo (Precisa), la imagen de tu página y tus textos y qué secciones mostrar.");
    expect(fallen).toContain(SITE_UPGRADE_COPY.recover);
    expect(siteSavedSummary({ template: null, instagram: null, visitNote: null }, false)).toBe("Guardamos tu diseño y tus textos y qué secciones mostrar.");
  });

  it("[GA-C6-ZF-3] sin «con foto» ni «la foto de quien eligió mostrarla»: «Precisa» no pinta fotos", () => {
    const out = renderToStaticMarkup(<SiteUpgradeCard editor={editor()} hasSideImage={false} onRequested={() => {}} />);
    expect(out).not.toMatch(/foto/i);
    expect(SITE_SECTION_ROWS.map((r) => r.hint ?? "").join(" ")).not.toMatch(/foto/i);
  });

  it("[GA-C6-ZF-4u] la bonificación anual sale de la oferta: sin oferta vigente no hay línea ni opción ANNUAL; los planes, de la oferta", () => {
    const on = renderToStaticMarkup(<SiteUpgradeCard editor={editor({ annualBonus: { planLabels: ["Consultorio", "Clínica", "Libre"] } })} hasSideImage={false} onRequested={() => {}} />);
    expect(on).toContain("en los planes Consultorio, Clínica o Libre");
    expect(sitePaymentOptions({ planLabels: ["Consultorio"] })).toEqual(["ONE_TIME", "ANNUAL"]);
    const off = renderToStaticMarkup(<SiteUpgradeCard editor={editor({ annualBonus: null })} hasSideImage={false} onRequested={() => {}} />);
    expect(off).not.toContain("Bonificado");
    expect(sitePaymentOptions(null)).toEqual(["ONE_TIME"]);
  });

  it("[GA-C6-ZF-5] con el diseño clásico no se ofrecen Secciones, Instagram ni indicaciones; «Antes de venir» solo con «Cálida»", () => {
    const classic = html(settings(editor({ panel: "site", tier: tier({ tier: "SITIO", source: "LEGACY", hadSite: true }) })));
    expect(classic).toContain(SITE_CONTENT_COPY.switchTo("Precisa"));
    expect(classic).not.toContain(SITE_CONTENT_COPY.sectionsTitle);
    expect(classic).not.toContain(SITE_CONTENT_COPY.instagram);
    expect(classic).not.toContain(SITE_CONTENT_COPY.arrival("Fisherton"));
    const precisa = html(settings(editor({ panel: "site", tier: tier({ tier: "SITIO", source: "PURCHASE", hadSite: true }), content: { ...editor().content, template: "PRECISA" } })));
    expect(precisa).toContain(SITE_CONTENT_COPY.sectionsTitle);
    expect(precisa).not.toContain(SITE_CONTENT_COPY.visitNote);
  });

  it("[GA-C6-ZF-6] Servicios cuelga de Profesionales (el DTO lo saca de ahí) y Horarios avisa que sin ellos queda el resumen; con Profesionales apagado no se ven sus hijos ni nietos", () => {
    const row = (k: string) => SITE_SECTION_ROWS.find((r) => r.key === k)!;
    expect(row("showServices").parent).toBe("showPractitioners");
    // Horarios también gobierna `openingSummary`, que no depende de los profesionales: no cuelga, pero lo avisa.
    expect(row("showHours").parent).toBeUndefined();
    expect(row("showHours").hint).toContain("Sin Profesionales queda solo el resumen");
    expect(row("showPractitioners").hint).toContain("tampoco se ven los servicios ni la grilla de horarios");
    const t = { ...toggles, showPractitioners: false, showServices: true };
    expect(sectionRowVisible(row("showServices"), t)).toBe(false);
    expect(sectionRowVisible(row("showPrices"), t)).toBe(false);
    expect(sectionRowVisible(row("showLocations"), t)).toBe(true);
  });

  it("[GA-C6-ZF-9] con la bonificación en pausa, «Recuperar mi Sitio» lleva a la suscripción, no al Drawer de compra", () => {
    const paused = renderToStaticMarkup(
      <SiteUpgradeCard editor={editor({ panel: "fallen", tier: tier({ hadSite: true, paused: "unpaid", bonusPaused: "unpaid" }) })} hasSideImage={false} onRequested={() => {}} />
    );
    expect(paused).toMatch(new RegExp(`<a[^>]*href="/configuracion\\?tab=plan"[^>]*>${SITE_UPGRADE_COPY.recover}</a>`));
    const notPaused = renderToStaticMarkup(
      <SiteUpgradeCard editor={editor({ panel: "fallen", tier: tier({ hadSite: true }) })} hasSideImage={false} onRequested={() => {}} />
    );
    expect(notPaused).toMatch(new RegExp(`<button[^>]*>${SITE_UPGRADE_COPY.recover}</button>`));
  });

  it("[GA-SIT-UE2] dejar el diseño clásico: «Pasar a Precisa» y confirmación solo de null → estilo", () => {
    const site = html(settings(editor({ panel: "site", tier: tier({ tier: "SITIO", source: "LEGACY", hadSite: true }) })));
    expect(site).toContain(SITE_CONTENT_COPY.classic);
    expect(site).toContain(SITE_CONTENT_COPY.switchTo("Precisa"));
    const saved = editorFormFrom(editor());
    expect(classicLeaveDialog(saved, { ...saved, template: "PRECISA" })?.title).toBe("¿Cambiar al estilo Precisa?");
    expect(classicLeaveDialog({ ...saved, template: "PRECISA" }, { ...saved, template: "PRECISA" })).toBeNull();
    expect(classicLeaveDialog(saved, saved)).toBeNull();
    // Elegido y sin guardar: se avisa que el cambio pasa al guardar.
    const pending = html(settings(editor({ panel: "site", tier: tier({ tier: "SITIO", source: "LEGACY", hadSite: true }) })), {
      initialContent: { ...saved, template: "PRECISA" },
    });
    expect(pending).toContain(SITE_CONTENT_COPY.classicPending);
  });

  it("[GA-SIT-UE3] guardar: el payload según el estado, los dos sellos y lo normalizado vuelve como base", async () => {
    const calls: unknown[][] = [];
    const update = vi.fn(async (...a: unknown[]) => {
      calls.push(a);
      return { ok: true as const, data: { updatedAt: "2026-11-20T12:05:00.000Z", changed: ["instagram"], siteUpdatedAt: "2026-11-20T12:05:00.001Z" } };
    });
    const s = settings(editor());
    const content = { ...editorFormFrom(editor()), instagram: "https://www.instagram.com/ZZ.Kine/?igsh=abc", baseLayout: "CENTERED" as const };

    // Base: solo la variante viaja (el estilo y lo demás son del Sitio).
    const base = await saveSiteForm(formFromSettings(s), true, s.updatedAt, update, undefined, { content, panel: "base", expectedSiteUpdatedAt: null });
    expect(base.ok).toBe(true);
    const [inputBase, v1, v2] = calls[0] as [Record<string, unknown>, string, string | null];
    expect(inputBase.baseLayout).toBe("CENTERED");
    expect(inputBase).not.toHaveProperty("instagram");
    expect(inputBase).not.toHaveProperty("template");
    expect(v1).toBe(s.updatedAt);
    expect(v2).toBeNull();

    // Sitio: todo, con el sello del editor; Instagram vuelve normalizado.
    const site = await saveSiteForm(formFromSettings(s), true, s.updatedAt, update, undefined, {
      content: { ...content, template: "PRECISA" },
      panel: "site",
      expectedSiteUpdatedAt: "2026-11-20T11:00:00.000Z",
    });
    const [inputSite, , stamp] = calls[1] as [Record<string, unknown>, string, string | null];
    expect(stamp).toBe("2026-11-20T11:00:00.000Z");
    expect(inputSite.template).toBe("PRECISA");
    expect(inputSite.arrivalNotes).toEqual([
      { locationId: "loc_1", arrivalNote: "" },
      { locationId: "loc_2", arrivalNote: "Tocá el timbre 3 A" },
    ]);
    expect(site.ok && site.siteUpdatedAt).toBe("2026-11-20T12:05:00.001Z");
    expect(site.ok && site.content?.instagram).toBe("zz.kine");

    // El clásico nunca viaja (el server no deja volver a él).
    expect(editorInput({ ...content, template: null }, "site")).not.toHaveProperty("template");

    // Instagram inválido: lo frena el mismo zod del server, sin llamar.
    const bad = await saveSiteForm(formFromSettings(s), true, s.updatedAt, update, undefined, {
      content: { ...content, instagram: "instagram.com/p/xyz" },
      panel: "site",
      expectedSiteUpdatedAt: null,
    });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.fieldErrors.instagram).toBe(SITE_SETTINGS_COPY.instagram);
    expect(calls).toHaveLength(2);

    // CAS del editor que rebota: `stale` con el mensaje de siempre.
    const stale = await saveSiteForm(formFromSettings(s), true, s.updatedAt, async () => ({ ok: false as const, error: SITE_SETTINGS_COPY.stale }), undefined, {
      content,
      panel: "base",
      expectedSiteUpdatedAt: null,
    });
    expect(stale).toMatchObject({ ok: false, stale: true, error: SITE_SETTINGS_COPY.stale });
  });

  it("[GA-SIT-UE4] dirty-guard con los campos nuevos", () => {
    const a = editorFormFrom(editor());
    expect(editorFormDirty(a, a)).toBe(false);
    expect(editorFormDirty(a, { ...a, baseLayout: "CENTERED" })).toBe(true);
    expect(editorFormDirty(a, { ...a, toggles: { ...a.toggles, showPrices: true } })).toBe(true);
    expect(editorFormDirty(a, { ...a, arrivalNotes: { ...a.arrivalNotes, loc_1: "Timbre" } })).toBe(true);
    expect(editorFormDirty(a, { ...a, instagram: "  " })).toBe(false);
    const out = html(settings(editor()), { initialContent: { ...a, baseLayout: "CENTERED" } });
    expect(out).toContain("Tenés cambios sin guardar");
    expect(out).toMatch(/<button(?![^>]*disabled)[^>]*>Guardar<\/button>/);
  });

  it("[GA-SIT-UE5] cada banda con su fecha en día de Argentina", () => {
    expect(formatDayKey("2027-08-03")).toBe("3/8/2027");
    const bonus = siteTierBand(tier({ tier: "SITIO", source: "ANNUAL_BONUS", keepsUntil: "2027-08-03", hadSite: true }), "site");
    expect(bonus?.text).toBe("Tu Sitio sigue publicado hasta el 3/8/2027. Después tu página vuelve al Base y su contenido queda guardado.");
    expect(siteTierBand(tier({ tier: "SITIO", source: "PURCHASE", hadSite: true }), "site")).toBeNull();
    expect(siteSourceLine(tier({ tier: "SITIO", source: "PLATFORM", keepsUntil: "2027-06-30" }))).toBe("Habilitado por Consultorio Online hasta el 30/6/2027.");
    expect(siteTierBand(tier({ hadSite: true, paused: "plan" }), "fallen")?.text).toContain("tu plan es Individual");
    expect(siteTierBand(tier({ hadSite: true, paused: "cancelled" }), "fallen")?.text).toContain("se dio de baja");
    expect(siteTierBand(tier({ hadSite: true }), "fallen")?.text).toContain("vuelve tal como estaba");
    expect(siteTierBand(tier(), "base")).toBeNull();
    const out = html(settings(editor({ panel: "site", tier: tier({ tier: "SITIO", source: "ANNUAL_BONUS", keepsUntil: "2027-08-03", hadSite: true }) })));
    expect(out).toContain("hasta el 3/8/2027");
  });

  it("[GA-SIT-UE7] la variante de Base aparece en los cuatro estados", () => {
    for (const panel of ["base", "requested", "site", "fallen"] as const) {
      const out = html(settings(editor({ panel, tier: tier(panel === "site" ? { tier: "SITIO", source: "LEGACY", hadSite: true } : { hadSite: panel === "fallen" }) })));
      expect(out).toContain('data-testid="base-layout"');
      expect(out).toContain(BASE_LAYOUT_COPY.options.CENTERED.label);
      expect(out).toMatch(/data-layout-option="SPLIT"[^>]*>|aria-pressed="true"[^>]*data-layout-option="SPLIT"/);
    }
    const site = html(settings(editor({ panel: "site", tier: tier({ tier: "SITIO", source: "LEGACY", hadSite: true }) })));
    expect(site).toContain(BASE_LAYOUT_COPY.siteNote);
    // Sin `editor` (server viejo): el form de CF3 sin nada de GA.
    const cf3 = html(settings(undefined));
    expect(cf3).not.toContain('data-testid="base-layout"');
    expect(cf3).not.toContain('data-testid="site-tier"');
  });

  it("[GA-SIT-UE8] «Página de consultorios»: confirma solo al prender y muestra el motivo si Plataforma la ocultó", () => {
    expect(showcaseConfirmFor(true)?.title).toBe(SHOWCASE_CARD_COPY.confirmTitle);
    expect(showcaseConfirmFor(false)).toBeNull();
    const off = renderToStaticMarkup(<ShowcaseCard initial={editor().showcase} />);
    expect(off).toContain(SHOWCASE_CARD_COPY.lead);
    expect(off).toMatch(/role="switch"[^>]*aria-checked="false"/);
    expect(off).toContain('placeholder="Kinesiología y osteopatía"');
    expect(off).not.toContain('data-testid="showcase-hidden"');
    const hidden = renderToStaticMarkup(
      <ShowcaseCard initial={{ ...editor().showcase, listed: true, hiddenAt: "2026-11-18T10:00:00.000Z", hiddenReason: "Datos de contacto incompletos" }} />
    );
    expect(hidden).toContain("Datos de contacto incompletos");
    expect(hidden).toMatch(/role="switch"[^>]*aria-checked="true"/);
  });
});
