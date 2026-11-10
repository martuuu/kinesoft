/**
 * [CF5-G] (§32, diseño UX §2 «CF5-G» y §5) · Configuración: General y los catálogos.
 *
 * Render real sin jsdom (`renderToStaticMarkup`, sin clics ni efectos), como el resto de `tests/unit/render`. Se
 * mockean las server actions (red), `next/navigation` y `next/cache`. Para pintar un botón «guardando» sin poder
 * clicar, se envuelve `useSaveAction` (el REAL, `importOriginal`) y solo se reemplaza `isBusy` por un set de keys
 * controlado: lo que se prueba es que cada botón de General mira SU key, no el hook (que tiene sus tests en
 * `cf5-save-core.test.ts`).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

const { busyKeys } = vi.hoisted(() => ({ busyKeys: new Set<string>() }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("@/lib/tenant-settings", () => ({
  setSharedPatientView: async () => ({ ok: true, data: undefined }),
  updateTenantBasics: async () => ({ ok: true, data: undefined }),
  setBusinessHours: async () => ({ ok: true, data: undefined }),
  setPublicBookingEnabled: async () => ({ ok: true, data: undefined }),
  setTenantBookingCap: async () => ({ ok: true, data: undefined }),
  setTenantAgendaRules: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/preferences", () => ({ updateUserPreferences: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("@/hooks/use-save-action", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-save-action")>();
  return {
    ...actual,
    useSaveAction: (d?: Parameters<typeof actual.useSaveAction>[0]) => {
      const real = actual.useSaveAction(d);
      return { ...real, isBusy: (key = "save") => busyKeys.has(key) };
    },
  };
});

import { GeneralPanel } from "@/components/configuracion/panels/general-panel";
import { CATALOG_SAVE_COPY, insurerDeleteToast } from "@/components/configuracion/panels/catalog-save-copy";
import { TweaksProvider } from "@/components/layout/tweaks-context";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import type { TenantSettings } from "@/lib/tenant-settings";

const wrap = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TweaksProvider>{el}</TweaksProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
const text = (h: string) => h.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
/** El primer `<button …>…</button>` después de `marker`. */
const buttonAfter = (h: string, marker: string) => {
  const i = h.indexOf(marker);
  if (i < 0) return "";
  return h.slice(i).match(/<button[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
};
const src = (rel: string) => readFileSync(rel, "utf8");

const TENANT = {
  slug: "norte",
  vertical: "KINESIOLOGY",
  plan: "PRO",
  saasPlan: "CLINICA",
  publicBookingEnabled: true,
  name: "Norte",
  legalName: null,
  taxId: null,
  timezone: "America/Argentina/Buenos_Aires",
  currency: "ARS",
  sharedPatientView: false,
  businessHoursStart: 8,
  businessHoursEnd: 19,
  agendaSlotMinutes: 60,
  bookingCapCount: null,
  bookingCapIntervalMin: null,
  agendaSlotStepMin: null,
  publicSlotStepMin: null,
  publicMinLeadMinutes: null,
  updatedAt: "2026-10-18T12:00:00.000Z",
} as unknown as TenantSettings;

const general = () => wrap(<GeneralPanel tenant={TENANT} admin sensitive />);

describe("[CF5-G1] General: cada tarjeta con su propio «Guardando…»", () => {
  beforeEach(() => busyKeys.clear());

  it("guardando los datos del consultorio: «Guardando…» SOLO en ese botón; horario, tope y reglas dicen «Sin cambios»", () => {
    busyKeys.add("basics");
    const h = general();
    const basics = buttonAfter(h, "CUIT / Identificador fiscal");
    expect(basics).toContain("Guardando…");
    expect(basics).toContain('aria-busy="true"');
    // El bug: el `pending` compartido ponía «Guardando…» en TODOS los botones de General.
    expect(h.match(/Guardando…/g)).toHaveLength(1);
    for (const key of ["hours", "cap", "rules"]) {
      const b = buttonAfter(h, `data-save-key="${key}"`);
      expect(b, key).toContain("Sin cambios");
      expect(b, key).not.toContain("aria-busy");
    }
  });

  it("guardando el horario: «Guardando…» solo en el horario; los datos del consultorio siguen con su texto", () => {
    busyKeys.add("hours");
    const h = general();
    expect(buttonAfter(h, 'data-save-key="hours"')).toContain("Guardando…");
    expect(buttonAfter(h, "CUIT / Identificador fiscal")).toContain("Guardar cambios");
    expect(h.match(/Guardando…/g)).toHaveLength(1);
  });

  it("en reposo nada dice «Guardando…» y el horario dice «Sin cambios» (no «Guardar horario» apagado)", () => {
    const h = general();
    expect(h).not.toContain("Guardando…");
    expect(buttonAfter(h, 'data-save-key="hours"')).toContain("Sin cambios");
    expect(buttonAfter(h, "CUIT / Identificador fiscal")).toContain("Guardar cambios");
  });

  it("guardando el radio de la HC: su «Guardando…» va en su tarjeta, no en los botones", () => {
    busyKeys.add("shared");
    const h = general();
    expect(buttonAfter(h, "CUIT / Identificador fiscal")).toContain("Guardar cambios");
    expect(buttonAfter(h, 'data-save-key="hours"')).toContain("Sin cambios");
    expect(h.match(/Guardando…/g)).toHaveLength(1);
  });

  it("[decisión 7] sin `router.refresh()` después de guardar los datos del consultorio; el comentario falso se fue", () => {
    const g = src("components/configuracion/panels/general-panel.tsx");
    expect(g).not.toContain("no re-renderiza el layout `(app)` (mismo caso que el cambio de plan)");
    const basics = g.slice(g.indexOf("const onBasicsSubmit"), g.indexOf("return (", g.indexOf("const onBasicsSubmit")));
    expect(basics).not.toMatch(/router\.refresh\(\)\s*;/);
    expect(basics).toContain("decisión 7");
  });
});

describe("[CF5-G2] toasts de alta, edición y baja de los catálogos", () => {
  it("el copy", () => {
    expect(CATALOG_SAVE_COPY).toMatchObject({
      insurerCreated: "Obra social creada",
      insurerSaved: "Obra social guardada",
      insurerDeleted: "Obra social eliminada",
      serviceCreated: "Servicio creado",
      serviceSaved: "Servicio guardado",
      serviceDeleted: "Servicio eliminado",
      conditionCreated: "Diagnóstico creado",
      conditionSaved: "Diagnóstico guardado",
      conditionDeleted: "Diagnóstico eliminado",
    });
  });

  it("la baja de una obra social con pacientes dice «desactivada» (el server no la borra)", () => {
    expect(insurerDeleteToast(0)).toBe("Obra social eliminada");
    expect(insurerDeleteToast(3)).toEqual({
      title: "Obra social desactivada",
      description: CATALOG_SAVE_COPY.insurerDeactivatedHint,
    });
  });

  // Los Modals/Drawers no pintan nada en el render estático (se abren con un clic): se afirma el cableado en la
  // fuente, que el éxito va por el `success` del hook (no un toast suelto que se pueda saltear con un throw).
  it("cada panel pasa su toast como `success` de `useSaveAction`", () => {
    const ins = src("components/configuracion/panels/insurers-panel.tsx");
    expect(ins).toContain("success: insurer ? CATALOG_SAVE_COPY.insurerSaved : CATALOG_SAVE_COPY.insurerCreated");
    expect(ins).toContain("success: insurerDeleteToast(insurer.patientsCount)");
    const svc = src("components/configuracion/panels/services-panel.tsx");
    expect(svc).toContain("success: service ? CATALOG_SAVE_COPY.serviceSaved : CATALOG_SAVE_COPY.serviceCreated");
    expect(svc).toContain("success: CATALOG_SAVE_COPY.serviceDeleted");
    const dx = src("components/configuracion/panels/diagnosticos-panel.tsx");
    expect(dx).toContain("success: existing ? CATALOG_SAVE_COPY.conditionSaved : CATALOG_SAVE_COPY.conditionCreated");
    expect(dx).toContain("success: CATALOG_SAVE_COPY.conditionDeleted");
  });
});

describe("[CF5-G3] caminos como links", () => {
  it("General: el hint del turnero linkea a Profesionales y la tarjeta de funciones tiene su ancla", () => {
    const h = general();
    expect(h).toContain('href="/configuracion?tab=profesionales"');
    expect(text(h)).toContain("«Aparece en el turnero online» (en Profesionales de Configuración).");
    const anchor = h.match(/<div[^>]*id="funciones"[^>]*>/)?.[0] ?? "";
    expect(anchor).toContain("scroll-margin-top:80px");
  });

  it("servicios, sedes y salas: sin separadores de ruta y con `PathHintLink` a la sub-pestaña", () => {
    for (const rel of [
      "components/configuracion/panels/general-panel.tsx",
      "components/configuracion/panels/services-panel.tsx",
      "components/configuracion/panels/locations-panel.tsx",
      "components/configuracion/panels/rooms-section.tsx",
    ]) {
      const s = src(rel);
      expect(s, rel).not.toMatch(/Profesionales [›→] (Horarios|Excepciones)/);
      expect(s, rel).not.toMatch(/\(Configuración →\s*Profesionales\)/);
      expect(s, rel).toContain("<PathHintLink");
    }
    expect(src("components/configuracion/panels/services-panel.tsx")).toContain('PATH_HINTS["profesionales#horarios"]');
    const loc = src("components/configuracion/panels/locations-panel.tsx");
    expect(loc).toContain('PATH_HINTS["profesionales#horarios"]');
    expect(loc).toContain('PATH_HINTS["profesionales#excepciones"]');
  });
});
