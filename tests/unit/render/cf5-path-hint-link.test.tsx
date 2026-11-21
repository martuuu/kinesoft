import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [CF5-B4] `PathHintLink` (E5, UX §1f): texto con link en vez de «Configuración → Profesionales». Render real sin jsdom
 * (`renderToStaticMarkup`); el click se prueba con el handler real (`pathHintClick`) y un evento falso.
 *
 * Además, que `ConfiguracionClient` provea el contexto: los paneles son `next/dynamic` y acá el mock de `dynamic`
 * devuelve un panel de prueba que monta un `PathHintLink` (no se importa ningún panel real: sin server actions).
 */
const { panelHint } = vi.hoisted(() => ({ panelHint: { current: null as null | (() => JSX.Element) } }));
vi.mock("next/dynamic", () => ({
  default: () =>
    function PanelStub() {
      return panelHint.current ? panelHint.current() : null;
    },
}));
// GA SET-1B: si el cliente lee el panel de Apariencia (`useTweaksOptional`, para la entrada «Apariencia» de la barra),
// `tweaks-context` importa `lib/preferences` → `lib/session` (`cache` de React, que no existe en vitest): solo la red.
vi.mock("@/lib/preferences", () => ({ updateAgendaViewPrefs: vi.fn(), updateUserPreferences: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));

import { PathHintLink, pathHintClick, pathHintOpenable } from "@/components/ui/path-hint-link";
import { ConfigTabNavProvider, type ConfigTabNav } from "@/components/configuracion/config-tab-nav";
import { ConfiguracionClient } from "@/components/configuracion/configuracion-client";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { PATH_HINTS, configTabTarget, pathHintFor, type ConfigTabKey } from "@/lib/path-hints";

const nav = (open: ConfigTabKey[] | null = null): ConfigTabNav & { calls: [ConfigTabKey, string | null | undefined][] } => {
  const calls: [ConfigTabKey, string | null | undefined][] = [];
  return { calls, goTo: (t, h) => void calls.push([t, h]), ...(open ? { canOpen: (t: ConfigTabKey) => open.includes(t) } : {}) };
};

const fakeClick = (over: Partial<{ button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean }> = {}) => {
  const e = { button: 0, defaultPrevented: false, ...over, prevented: false, preventDefault() { e.prevented = true; } };
  return e;
};

describe("[CF5-B4] PathHintLink: render", () => {
  it("con href, afuera de Configuración: link real a la pestaña + « de Configuración»", () => {
    const html = renderToStaticMarkup(<p>Habilitalo en <PathHintLink hint={PATH_HINTS.profesionales} />.</p>);
    expect(html).toContain('href="/configuracion?tab=profesionales"');
    expect(html).toContain('class="k-link"');
    expect(html).toMatch(/<a [^>]*>Profesionales<\/a> de Configuración\./);
    expect(html).not.toMatch(/[→›]/);
  });

  it("sin href (el lector no puede abrirla): el mismo texto, sin link", () => {
    const html = renderToStaticMarkup(<p>Habilitalo en <PathHintLink hint={pathHintFor(PATH_HINTS.profesionales, false)} />.</p>);
    expect(html).toBe("<p>Habilitalo en Profesionales de Configuración.</p>");
  });

  it("showWithin={false} y children: la frase ya nombra el lugar", () => {
    const html = renderToStaticMarkup(
      <PathHintLink hint={PATH_HINTS["mi-agenda#servicios"]} showWithin={false}>
        tus servicios
      </PathHintLink>
    );
    expect(html).toMatch(/<a [^>]*href="\/configuracion\?tab=mi-agenda#servicios"[^>]*>tus servicios<\/a>$/);
  });

  it("fuera de Configuración (Plataforma): link a la ruta + « de Plataforma»", () => {
    const html = renderToStaticMarkup(<PathHintLink hint={PATH_HINTS["plataforma/usuarios"]} />);
    expect(html).toMatch(/<a [^>]*href="\/plataforma\/usuarios"[^>]*>Usuarios<\/a> de Plataforma/);
  });

  it("adentro de Configuración: «en [Profesionales]» (sin « de Configuración»); una pestaña que no ve → texto", () => {
    const inside = renderToStaticMarkup(
      <ConfigTabNavProvider value={nav(["profesionales"])}>
        en <PathHintLink hint={PATH_HINTS.profesionales} />
        {" / "}
        <PathHintLink hint={PATH_HINTS.usuarios} />
        {" / "}
        <PathHintLink hint={PATH_HINTS["sala/pantallas"]} />
      </ConfigTabNavProvider>
    );
    expect(inside).toMatch(/^en <a [^>]*>Profesionales<\/a> \/ Usuarios y permisos \/ <a [^>]*href="\/sala"[^>]*>Pantallas<\/a> de Sala de espera$/);
  });
});

describe("[CF5-B4] PathHintLink: el click", () => {
  const target = configTabTarget(PATH_HINTS["profesionales#horarios"].href);

  it("dentro del contexto llama goTo(tab, hash) y frena la navegación de Next", () => {
    const n = nav();
    const e = fakeClick();
    expect(pathHintClick(e, n, target)).toBe(true);
    expect(e.prevented).toBe(true);
    expect(n.calls).toEqual([["profesionales", "horarios"]]);
  });

  it("con modificadores, botón del medio o ya prevenido: el navegador hace lo suyo", () => {
    const n = nav();
    for (const over of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { defaultPrevented: true }]) {
      const e = fakeClick(over);
      expect(pathHintClick(e, n, target)).toBe(false);
      expect(e.prevented).toBe(false);
    }
    expect(n.calls).toEqual([]);
  });

  it("sin contexto (afuera) o a una ruta que no es Configuración: navega normal", () => {
    expect(pathHintClick(fakeClick(), null, target)).toBe(false);
    expect(pathHintClick(fakeClick(), nav(), configTabTarget("/sala"))).toBe(false);
  });

  it("pathHintOpenable: falla cerrado", () => {
    expect(pathHintOpenable({ label: "X", href: null }, null, null)).toBe(false);
    expect(pathHintOpenable(PATH_HINTS.usuarios, configTabTarget(PATH_HINTS.usuarios.href), nav(["general"]))).toBe(false);
    expect(pathHintOpenable(PATH_HINTS.usuarios, configTabTarget(PATH_HINTS.usuarios.href), nav())).toBe(true);
    expect(pathHintOpenable(PATH_HINTS.usuarios, configTabTarget(PATH_HINTS.usuarios.href), null)).toBe(true);
  });
});

describe("[CF5-B4] ConfiguracionClient provee el contexto con la visibilidad de la barra", () => {
  const base = {
    role: "PRACTITIONER" as const,
    // Un Profesional sin delegaciones: ve Soporte (y nada del consultorio).
    access: { tenantAdmin: false, billing: false, team: false },
    modules: [],
    tenant: null,
    insurers: [],
    services: [],
    team: [],
    pending: [],
    practitioners: [],
    customConditions: [],
    locations: [],
    rooms: [],
    scheduleSummary: [],
    planUsage: null,
    supportSessions: null,
    initialTab: "soporte",
  };

  it("en el panel, una pestaña visible es link y una que no ve es texto (sin « de Configuración»)", () => {
    panelHint.current = () => (
      <span data-probe>
        <PathHintLink hint={PATH_HINTS.soporte} />|<PathHintLink hint={PATH_HINTS.profesionales} />
      </span>
    );
    try {
      const html = renderToStaticMarkup(
        <ConfirmProvider>
          <ConfiguracionClient {...base} />
        </ConfirmProvider>
      );
      // GA SET-1 (Anexo C): «Soporte» pasó a «Mensajes con soporte»; el link sigue siendo `?tab=soporte`.
      expect(html).toMatch(/<span data-probe="true"><a [^>]*href="\/configuracion\?tab=soporte"[^>]*>Mensajes con soporte<\/a>\|Profesionales<\/span>/);
    } finally {
      panelHint.current = null;
    }
  });
});
