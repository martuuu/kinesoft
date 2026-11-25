import { describe, it, expect, vi } from "vitest";
import { PHONE_COPY } from "@/lib/phone-schema";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA-SET-2S-6..14] C-SET8 en la UI: el contacto del consultorio con un solo hogar («Datos del consultorio» › Contacto,
 * `ClinicContactCard`), el resumen con enlace en «Sitio web» y la descripción de solo lectura en «Directorio».
 *
 * Sin jsdom (patrón del repo): render estático de los componentes reales y la lógica del guardado
 * (`saveClinicContactForm`) con el zod REAL del server (`ClinicContactInput`) y las actions reemplazadas por dobles (son
 * la red). Se mockean solo las server actions, el router, el toast y el confirm; nunca lo que se prueba.
 */
vi.mock("@/lib/clinic-contact", () => ({
  getClinicContact: vi.fn(async () => ({ ok: false, error: "no se debería llamar" })),
  updateClinicContact: vi.fn(async () => ({ ok: false, error: "no se debería llamar" })),
}));
vi.mock("@/lib/clinic-site-settings", () => ({
  getSiteSettings: vi.fn(async () => ({ ok: false, error: "x" })),
  updateSiteSettings: vi.fn(async () => ({ ok: false, error: "no se debería llamar" })),
}));
vi.mock("@/lib/directory-settings", () => ({
  setDirectoryListed: async () => ({ ok: true, data: { listed: true } }),
  setPublicDescription: async () => ({ ok: true, data: { description: null } }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));

import {
  CLINIC_CONTACT_CARD_COPY,
  ClinicContactCard,
  contactFormDirty,
  contactFormFrom,
  saveClinicContactForm,
} from "@/components/configuracion/panels/clinic-contact-card";
import { SITE_PANEL_COPY, SiteContactSummary, SiteForm } from "@/components/configuracion/panels/site-panel";
import { DIRECTORY_DESCRIPTION_COPY, DirectoryPanel } from "@/components/configuracion/panels/directory-panel";
import { CLINIC_CONTACT_COPY, SITE_SETTINGS_COPY, type ClinicContact, type SiteSettings } from "@/lib/clinic-site-settings-schemas";
import type { ConfiguracionDirectoryData } from "@/lib/configuracion-page-loader";
import { homesOf, linksOf } from "@/tests/helpers/single-home";
import { formatLoadOffenders, loadOffenders, loadScanFiles } from "@/tests/helpers/load-scan";

const VERSION = "2026-11-20T12:00:00.000Z";
const CONTACT: ClinicContact = { phone: "0341 455-1234", whatsapp: "+5493415551234", publicEmail: "hola@movare.test", updatedAt: VERSION };

const siteSettings = (over: Partial<SiteSettings> = {}): SiteSettings => ({
  slug: "movare",
  sitePath: "/movare",
  siteEnabled: true,
  siteEnabledAt: null,
  siteTagline: "Kinesiología en Rosario",
  publicDescription: "Atendemos con turno.",
  phone: CONTACT.phone,
  whatsapp: CONTACT.whatsapp,
  publicEmail: CONTACT.publicEmail,
  hasLogo: false,
  slugReserved: false,
  updatedAt: VERSION,
  ...over,
});

const DIR = {
  slug: "kine-centro",
  listed: true,
  turneroOn: true,
  hidden: null,
  mode: "preview",
  description: "Kinesiología deportiva.\nAtendemos con turno.",
  practitioners: [{ practitionerId: "p1", name: "Ana Pérez", status: "published", inTurnero: true }],
} as unknown as ConfiguracionDirectoryData;

const card = (extra: Partial<React.ComponentProps<typeof ClinicContactCard>> = {}) =>
  renderToStaticMarkup(<ClinicContactCard initial={CONTACT} {...extra} />);

describe("[GA-SET-2S] Sitio web y Directorio después de la mudanza del contacto", () => {
  it("[GA-SET-2S-6] Sitio web: sin campos de contacto, con el resumen y el enlace a Datos del consultorio", () => {
    const html = renderToStaticMarkup(<SiteForm settings={siteSettings()} onReload={() => {}} />);
    expect(html).not.toContain('type="tel"');
    expect(html).not.toContain('type="email"');
    expect(html).toContain('data-set-link="contacto"');
    expect(html).toContain(">0341 455-1234<");
    expect(html).toContain(">+5493415551234<");
    expect(html).toContain("hola@movare.test");
    expect(html).toContain(SITE_PANEL_COPY.contactWhere);
    expect(html).toContain('href="/configuracion?tab=general#contacto"');
    // El aviso del logo: «Subilo en Datos del consultorio» (Anexo C), a Marca.
    expect(html).toContain(SITE_PANEL_COPY.noLogo);
    expect(html).toContain('href="/configuracion?tab=general#marca"');
    // Sin contacto cargado: «Sin cargar», sin la nota del email (no hay nada que no se publique).
    const empty = renderToStaticMarkup(<SiteContactSummary settings={{ phone: null, whatsapp: null, publicEmail: null }} />);
    expect(empty.match(new RegExp(SITE_PANEL_COPY.contactEmpty, "g"))).toHaveLength(3);
    expect(empty).not.toContain(SITE_PANEL_COPY.contactEmailNote);
  });

  it("[GA-SET-2S-7] Directorio: la descripción de solo lectura con el enlace a Sitio web", () => {
    const html = renderToStaticMarkup(<DirectoryPanel directory={DIR} />);
    expect(html).toContain('data-set-link="descripcion"');
    expect(html).toContain("Kinesiología deportiva.");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("Guardar descripción");
    expect(html).toContain(DIRECTORY_DESCRIPTION_COPY.where);
    expect(html).toContain('href="/configuracion?tab=sitio-web"');
    const none = renderToStaticMarkup(<DirectoryPanel directory={{ ...DIR, description: null }} />);
    expect(none).toContain(DIRECTORY_DESCRIPTION_COPY.empty);
  });

  it("[GA-SET-2S-8] un solo hogar: contacto en la tarjeta, descripción en Sitio web; los demás lugares solo enlazan", () => {
    const contactHomes = homesOf("contacto");
    expect(contactHomes).toHaveLength(1);
    expect(contactHomes[0]).toMatch(/^components\/configuracion\/panels\/clinic-contact-card\.tsx:\d+$/);
    expect(linksOf("contacto").some((l) => l.startsWith("components/configuracion/panels/site-panel.tsx:"))).toBe(true);
    expect(linksOf("descripcion").some((l) => l.startsWith("components/configuracion/panels/directory-panel.tsx:"))).toBe(true);
    expect(linksOf("logo").some((l) => l.startsWith("components/configuracion/panels/site-panel.tsx:"))).toBe(true);
    expect(homesOf("descripcion")).toHaveLength(1);
    expect(homesOf("descripcion")[0]).toMatch(/^components\/configuracion\/panels\/site-panel\.tsx:\d+$/);
    expect(homesOf("paleta.publica")).toHaveLength(1);
    expect(homesOf("paleta.publica")[0]).toMatch(/^components\/configuracion\/panels\/site-panel\.tsx:\d+$/);
  });
});

describe("[GA-SET-2S] ClinicContactCard («Datos del consultorio» › Contacto)", () => {
  it("[GA-SET-2S-10] render: ancla, marcador, alcance, los tres campos con lo guardado y «Guardar contacto» deshabilitado", () => {
    const html = card();
    expect(html).toContain('id="contacto"');
    expect(html).toContain('data-set-home="contacto"');
    expect(html).toContain("Del consultorio");
    expect(html).toContain(CLINIC_CONTACT_CARD_COPY.lead);
    // GA WA2 · TEL-U-CFG: el teléfono va con `PhoneInput`, que muestra lo guardado en formato nacional (sin el `0`).
    expect(html).toContain('value="341 455-1234"');
    expect(html).toContain('value="341 555-1234"');
    expect(html).toContain("Se guarda como +54 9 341 555-1234");
    expect(html).toContain('value="hola@movare.test"');
    expect(html).toContain(CLINIC_CONTACT_CARD_COPY.emailHint);
    expect(html).toContain(CLINIC_CONTACT_CARD_COPY.clean);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Guardar contacto<\/button>/);
    // Sin `initial`: pide sus datos al montar; el primer render dice que carga.
    const loading = renderToStaticMarkup(<ClinicContactCard />);
    expect(loading).toContain(CLINIC_CONTACT_CARD_COPY.loading);
    expect(loading).toContain('aria-busy="true"');
  });

  it("[GA-SET-2S-11] errores por campo, cambios sin guardar con «Descartar», y el rebote con «Traer lo último»", () => {
    const dirty = card({
      initialForm: { ...contactFormFrom(CONTACT), whatsapp: "4555-1234" },
      initialErrors: { error: SITE_SETTINGS_COPY.whatsapp, fieldErrors: { whatsapp: "E-wa", phone: "E-phone" } },
    });
    expect(dirty).toContain("E-wa");
    expect(dirty).toContain("E-phone");
    expect(dirty).toContain(CLINIC_CONTACT_CARD_COPY.dirty);
    expect(dirty).toContain(">Descartar<");
    expect(dirty).not.toMatch(/<button[^>]*disabled=""[^>]*>Guardar contacto<\/button>/);

    const stale = card({ initialErrors: { error: CLINIC_CONTACT_COPY.stale, fieldErrors: {} }, initialStale: true });
    expect(stale).toContain(CLINIC_CONTACT_CARD_COPY.staleTitle);
    expect(stale).toContain(`>${CLINIC_CONTACT_CARD_COPY.reload}<`);
  });

  it("[GA-SET-2S-12] valida con el zod del server antes de mandar; guardado ok devuelve la base normalizada", async () => {
    const update = vi.fn(async (_i: unknown, _v: string) => ({
      ok: true as const,
      data: { updatedAt: "2026-11-20T12:01:00.000Z", changed: ["whatsapp" as const] },
    }));
    const base = contactFormFrom(CONTACT);
    const bad = await saveClinicContactForm({ ...base, whatsapp: "0341 455-1234", publicEmail: "no-es-mail" }, base, VERSION, update);
    expect(update).not.toHaveBeenCalled();
    expect(bad).toMatchObject({ ok: false, stale: false, fieldErrors: { whatsapp: PHONE_COPY.landlineForWa, publicEmail: SITE_SETTINGS_COPY.email } }); // GA WA2 TEL-S2 (C-TEL-2)

    const ok = await saveClinicContactForm({ ...base, whatsapp: "341 555-9999", publicEmail: " Hola@Movare.TEST " }, base, VERSION, update);
    // GA WA2 · ZF2 (ZB-3, D-TEL-4): el teléfono que no se tocó no viaja; queda en la base tal cual estaba guardado.
    expect(update).toHaveBeenCalledWith({ whatsapp: "341 555-9999", publicEmail: " Hola@Movare.TEST " }, VERSION);
    expect(ok).toEqual({
      ok: true,
      updatedAt: "2026-11-20T12:01:00.000Z",
      saved: { ...base, phone: "0341 455-1234", whatsapp: "+5493415559999", publicEmail: "hola@movare.test" },
    });
    expect(contactFormDirty(base, { ...base, phone: `${base.phone} ` })).toBe(false);
    expect(contactFormDirty(base, { ...base, phone: "" })).toBe(true);
  });

  it("[GA-SET-2S-13] CAS: si otro guardado de la fila no tocó el contacto, reintenta UNA vez con la versión nueva", async () => {
    const base = contactFormFrom(CONTACT);
    const form = { ...base, phone: "0341 411-1111" };
    const NEW = "2026-11-20T12:05:00.000Z";
    const update = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: CLINIC_CONTACT_COPY.stale })
      .mockResolvedValueOnce({ ok: true, data: { updatedAt: "2026-11-20T12:06:00.000Z", changed: ["phone"] } });
    // Guardaron el nombre del consultorio al lado: el contacto del server es el mismo que la base de la tarjeta.
    const load = vi.fn(async () => ({ ok: true as const, data: { ...CONTACT, updatedAt: NEW } }));
    const o = await saveClinicContactForm(form, base, VERSION, update, load);
    expect(update.mock.calls.map((c) => c[1])).toEqual([VERSION, NEW]);
    expect(o).toMatchObject({ ok: true, updatedAt: "2026-11-20T12:06:00.000Z" });
  });

  it("[GA-SET-2S-14] CAS: si el contacto cambió de verdad (o no se puede releer), no se pisa: «stale»; la red caída no rompe", async () => {
    const base = contactFormFrom(CONTACT);
    const form = { ...base, phone: "0341 411-1111" };
    const staleUpdate = vi.fn(async () => ({ ok: false as const, error: CLINIC_CONTACT_COPY.stale }));
    const changed = vi.fn(async () => ({ ok: true as const, data: { ...CONTACT, phone: "0341 499-9999", updatedAt: "2026-11-20T12:05:00.000Z" } }));
    expect(await saveClinicContactForm(form, base, VERSION, staleUpdate, changed)).toEqual({
      ok: false,
      error: CLINIC_CONTACT_COPY.stale,
      fieldErrors: {},
      stale: true,
    });
    expect(staleUpdate).toHaveBeenCalledTimes(1);

    const loadFails = vi.fn(async () => {
      throw new Error("network");
    });
    expect(await saveClinicContactForm(form, base, VERSION, staleUpdate, loadFails)).toMatchObject({ ok: false, stale: true });

    const boom = vi.fn(async () => {
      throw new Error("network");
    });
    expect(await saveClinicContactForm(form, base, VERSION, boom)).toEqual({
      ok: false,
      error: CLINIC_CONTACT_CARD_COPY.network,
      fieldErrors: {},
      stale: false,
    });
  });

  it("[GA-SET-2S-15] los archivos de 2-S quedan en cero en los ratchets de carga (C-SET10.5)", () => {
    const list = loadOffenders(
      loadScanFiles([
        "components/configuracion/panels/clinic-contact-card.tsx",
        "components/configuracion/panels/site-panel.tsx",
        "components/configuracion/panels/directory-panel.tsx",
        "components/configuracion/panels/site-panel/base-layout-field.tsx",
        "components/configuracion/panels/site-panel/showcase-card.tsx",
        "components/configuracion/panels/site-panel/site-content-fields.tsx",
        "components/configuracion/panels/site-panel/site-tier-header.tsx",
        "components/configuracion/panels/site-panel/site-upgrade.tsx",
      ])
    );
    expect(list, formatLoadOffenders(list)).toEqual([]);
  });
});
