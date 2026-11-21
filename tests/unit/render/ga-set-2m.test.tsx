import { describe, it, expect, vi, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * GA SET-2M (corrida 7, ola 2; D-SET-7, D-SET-8, D-SET-12 y Anexo A «Menús» del diseño `wip-20/ga-set-design.md`) ·
 * menús de cuenta, «Indicadores de Inicio» y el perfil público. Render real sin jsdom; se mockean las server actions
 * (red) y el router. Lo que se fija:
 *  - «Ajustes» del Inicio pasa a «Indicadores de Inicio» y no tiene la paleta (su único hogar es Apariencia);
 *  - en los dos menús de cuenta, «Turnero online · Aparecés / No aparecés» es un ENLACE (`role="menuitem"`, marcador
 *    `data-set-link="turnero.propio"`) a `mi-agenda#turnero`, sin interruptor ni action;
 *  - el mapa de menús del contrato (`tests/helpers/feature-map.ts`) es el del Anexo A;
 *  - `/cuenta/perfil-publico` propone la matrícula de Mi perfil con «Usar la de Mi perfil» y nunca la copia sola.
 */
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("@/lib/public-profile", () => ({
  getMyPublicProfile: async () => ({ ok: false, error: "no" }),
  savePublicProfile: async () => ({ ok: true, data: { status: "draft" } }),
  publishPublicProfile: async () => ({ ok: true, data: { status: "published" } }),
  withdrawPublicProfile: async () => ({ ok: true, data: { status: "withdrawn" } }),
}));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/preferences", () => ({ updateUserPreferences: async () => ({ ok: true, data: undefined }) }));

import type { ReactElement } from "react";
import { SettingsModal } from "@/components/global/settings-modal";
import { HOME_INDICATORS_LABEL, ProfileMenu } from "@/components/global/profile-menu";
import { AccountMenuPanel } from "@/components/layout/topbar-account-menu-panel";
import { loadAccountPanel } from "@/components/layout/topbar-account-menu";
import { OWN_TURNERO_HREF, ownTurneroAppears } from "@/components/layout/own-turnero-item";
import { PublicProfileForm } from "@/components/account/public-profile-form";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { DEFAULT_PREFERENCES } from "@/lib/preferences-constants";
import { modulesFor } from "@/lib/tenant-modules";
import { configTabHref, PATH_HINTS } from "@/lib/path-hints";
import type { MyPublicProfile } from "@/lib/public-profile-types";
import { MENU_ATIENDE, MENU_NO_ATIENDE, SIDEBAR_ATIENDE, SIDEBAR_NO_ATIENDE } from "../../helpers/feature-map";
import { homesOf, linksOf, stripComments } from "../../helpers/single-home";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const src = (p: string) => stripComments(readFileSync(join(process.cwd(), p), "utf8"));

const inTenant = (ui: ReactElement, turnero = true) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider
          modules={[...modulesFor({ vertical: "KINESIOLOGY", plan: "CONSULTORIO", publicBookingEnabled: turnero, moduleGrants: [], moduleRevokes: [] })]}
          vertical="KINESIOLOGY"
        >
          {ui}
        </TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>
  );

const turneroItem = (html: string) => /<a[^>]*data-set-link="turnero.propio"[^>]*>[\s\S]*?<\/a>/.exec(html)?.[0] ?? "";

beforeAll(async () => {
  await loadAccountPanel();
});

describe("[GA-SET-2M-1] «Indicadores de Inicio» sin la paleta", () => {
  it("el modal se llama «Indicadores de Inicio», no tiene botones de paleta y dice dónde está", () => {
    const html = inTenant(<SettingsModal preferences={DEFAULT_PREFERENCES} onClose={() => {}} />);
    expect(html).toMatch(/role="dialog"[^>]*aria-label="Indicadores de Inicio"/);
    expect(html).not.toContain('aria-label="Ajustes"');
    for (const p of ["Celeste", "Verde", "Coral", "Violeta"]) expect(text(html), p).not.toContain(p);
    expect(text(html)).not.toMatch(/\bPaleta\b/);
    expect(html).toContain('data-set-link="paleta.app"');
    expect(text(html)).toContain("Los colores de la app se cambian en Apariencia.");
    const code = src("components/global/settings-modal.tsx");
    expect(code).not.toMatch(/appearance-options|useTweaks|paletteOptionsFor|setPalette/);
  });

  it("el ítem del menú de la barra lateral dice lo mismo que el título del modal", () => {
    expect(HOME_INDICATORS_LABEL).toBe("Indicadores de Inicio");
    const html = inTenant(<ProfileMenu name="Ana" preferences={DEFAULT_PREFERENCES} defaultOpen />);
    expect(text(html)).toContain(HOME_INDICATORS_LABEL);
    expect(text(html)).not.toMatch(/\bAjustes\b/);
  });

  it("el hogar `paleta.app` sigue siendo uno solo (Apariencia) y este modal es un enlace", () => {
    expect(homesOf("paleta.app").length).toBeLessThanOrEqual(1);
    expect(homesOf("paleta.app").some((h) => h.startsWith("components/global/"))).toBe(false);
    expect(linksOf("paleta.app").some((l) => l.startsWith("components/global/settings-modal.tsx:"))).toBe(true);
  });
});

describe("[GA-SET-2M-2] «Turnero online» en los dos menús: estado con enlace", () => {
  const own = { practitionerId: "pr-1", enabled: true, myMp: true };
  const topbar = (o: typeof own | null, turnero = true) =>
    inTenant(
      <AccountMenuPanel
        name="Ana Gómez"
        brandName="Consultorio TMP"
        ownPublicBooking={o}
        canSwitch={false}
        showPublicProfile
        onOpenAppearance={() => {}}
        setOpen={() => {}}
      />,
      turnero
    );
  const sidebar = (o: typeof own | null, turnero = true) =>
    inTenant(<ProfileMenu name="Ana Gómez" preferences={DEFAULT_PREFERENCES} ownPublicBooking={o} defaultOpen />, turnero);

  it("el href es `configTabHref(\"mi-agenda\", \"turnero\")` (literal en el módulo, sin `lib/path-hints`)", () => {
    expect(OWN_TURNERO_HREF).toBe(configTabHref("mi-agenda", "turnero"));
    expect(src("components/layout/own-turnero-item.tsx")).not.toContain("@/lib/path-hints");
  });

  it.each([
    ["topbar", topbar],
    ["barra lateral", sidebar],
  ] as const)("%s: un menuitem con el estado y el link, sin switch ni la action", (_n, render) => {
    const on = render(own);
    const item = turneroItem(on);
    expect(item).toContain('role="menuitem"');
    expect(item).toContain(`href="${OWN_TURNERO_HREF}"`);
    expect(text(item)).toMatch(/Turnero online\s+Aparecés/);
    expect(on).not.toContain('role="switch"');
    expect(on).not.toContain("data-own-public-booking");
    expect(text(turneroItem(render({ ...own, enabled: false })))).toMatch(/Turnero online\s+No aparecés/);
    // Con el turnero del consultorio apagado nadie aparece, aunque lo propio esté en sí.
    expect(text(turneroItem(render(own, false)))).toMatch(/Turnero online\s+No aparecés/);
    expect(render(null)).not.toContain("Turnero online");
  });

  it("ningún menú importa el switch ni su action; el hogar del turnero propio no está en los menús", () => {
    for (const f of ["components/global/profile-menu.tsx", "components/layout/topbar-account-menu-panel.tsx", "components/layout/own-turnero-item.tsx"]) {
      const code = src(f);
      expect(code, f).not.toMatch(/public-booking-switch|PublicBookingSwitch|practitioner-public|<Switch/);
      expect(code, f).not.toContain('data-set-home="turnero.propio"');
    }
    expect(linksOf("turnero.propio")).toEqual(
      expect.arrayContaining([expect.stringMatching(/^components\/layout\/own-turnero-item\.tsx:\d+$/)])
    );
  });

  it("pura: aparece solo con el del consultorio y el propio prendidos", () => {
    expect(ownTurneroAppears(true, true)).toBe(true);
    expect(ownTurneroAppears(false, true)).toBe(false);
    expect(ownTurneroAppears(true, false)).toBe(false);
  });
});

describe("[GA-SET-2M-3] mapa de menús (Anexo A, literal)", () => {
  it("las cuatro listas del contrato", () => {
    expect(MENU_ATIENDE).toEqual([
      "Apariencia",
      "Mi agenda",
      "Ayuda y soporte",
      "Turnero online",
      "Mi perfil",
      "Mi perfil público",
      "Mi Mercado Pago",
      "Seguridad de la cuenta",
      "Cerrar sesión",
    ]);
    expect(MENU_NO_ATIENDE).toEqual(["Apariencia", "Ayuda y soporte", "Mi perfil", "Seguridad de la cuenta", "Cerrar sesión"]);
    expect(SIDEBAR_ATIENDE).toEqual([
      "Indicadores de Inicio",
      "Mi perfil",
      "Seguridad de la cuenta",
      "Mi agenda",
      "Ayuda y soporte",
      "Mi Mercado Pago",
      "Turnero online",
      "Cerrar sesión",
    ]);
    expect(SIDEBAR_NO_ATIENDE).toEqual(["Indicadores de Inicio", "Mi perfil", "Seguridad de la cuenta", "Ayuda y soporte", "Cerrar sesión"]);
  });
});

describe("[GA-SET-2M-4] el perfil público propone la matrícula de Mi perfil", () => {
  const NONE: MyPublicProfile = { defaultPublicName: "Ana Pérez", status: "none", profile: null };
  const WITH = (kind: string, number: string, jur: string | null): MyPublicProfile => ({
    defaultPublicName: "Ana Pérez",
    status: "draft",
    profile: {
      publicName: "Ana Pérez",
      honorific: null,
      licenseKind: kind,
      licenseNumber: number,
      licenseJurisdiction: jur,
      bio: "",
      consentVersion: null,
      consentAt: null,
      hiddenReason: null,
      licenseVerified: false,
    },
  } as MyPublicProfile);
  const render = (data: MyPublicProfile, ownLicense: Parameters<typeof PublicProfileForm>[0]["ownLicense"]) =>
    inTenant(<PublicProfileForm data={data} backHref="/dashboard" directoryOpen ownLicense={ownLicense} />);

  it("con matrícula en Mi perfil y otra (o ninguna) en el formulario: la nombra y ofrece «Usar la de Mi perfil», sin copiarla", () => {
    const html = render(NONE, { kind: "MP", number: "4567", jurisdiction: "X" });
    expect(html).toContain('data-own-license-proposal=""');
    expect(html).toContain('data-set-link="matricula.persona"');
    expect(text(html)).toContain("En Mi perfil tenés cargada la matrícula MP 4567 · Córdoba.");
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>Usar la de Mi perfil<\/button>/);
    // No se copió sola: el select sigue en «Sin matrícula» y no hay número.
    expect(html).not.toMatch(/value="4567"/);
  });

  it("si el formulario ya tiene la misma, no la propone; sin matrícula en Mi perfil, tampoco", () => {
    expect(render(WITH("MN", "12345", null), { kind: "MN", number: "12345", jurisdiction: null })).not.toContain("data-own-license-proposal");
    expect(render(WITH("MN", "12345", null), null)).not.toContain("data-own-license-proposal");
    expect(render(WITH("MN", "999", null), { kind: "MN", number: "12345", jurisdiction: null })).toContain("data-own-license-proposal");
  });

  it("el «Título» del directorio enlaza al de las fichas (hogar `firma`, Mi perfil)", () => {
    const html = render(NONE, null);
    expect(html).toContain('data-set-link="firma"');
    expect(html).toContain(`href="${PATH_HINTS["mi-perfil#firma"].href}"`);
  });

  it("la página lee la matrícula de la sesión (nunca un id) y se la pasa al formulario", () => {
    const page = src("app/cuenta/perfil-publico/page.tsx");
    expect(page).toMatch(/ownLicenseInTx\(prismaService, snapshot\.userId\)/);
    expect(page).toMatch(/ownLicense=\{own\?\.license \?\? null\}/);
  });
});
