/**
 * [MB2-PWA] C-MB2-INSTALL · render de la guía (`InstallGuide`) y de la entrada «Instalar la app» (`InstallEntry`).
 *
 * `renderToStaticMarkup` en node (sin jsdom), como el resto de los render tests: se afirma el HTML que sale, con los
 * componentes reales. Lo que depende del navegador (prompt capturado, standalone) entra por props o por el snapshot de
 * server de `useSyncExternalStore`.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { InstallGuide } from "@/components/pwa/install-guide";
import { InstallEntry, InstallEntryView } from "@/components/layout/install-entry";
import { BRAND_NAME } from "@/lib/brand";

const noop = () => {};
const guide = (p: Partial<Parameters<typeof InstallGuide>[0]> = {}) =>
  renderToStaticMarkup(
    <InstallGuide detected="android-chrome" canPrompt={false} onInstall={noop} onLater={noop} onDone={noop} {...p} />
  );
/** Texto plano (sin tags ni espacios dobles) para buscar frases que cruzan íconos inline. */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1");
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => text(m[1]).trim());

describe("[MB2-PWA11] InstallGuide", () => {
  it("con prompt del navegador: el botón primario es «Instalar» (y siguen «Ahora no» / «Ya la instalé»)", () => {
    const html = guide({ canPrompt: true });
    expect(buttons(html)).toContain("Instalar");
    expect(buttons(html)).toContain("Ahora no");
    expect(buttons(html)).toContain("Ya la instalé");
    expect(html).toContain("data-install-action");
  });

  it("sin prompt: no hay «Instalar», hay pasos en una lista numerada", () => {
    const html = guide({ canPrompt: false });
    expect(buttons(html)).not.toContain("Instalar");
    expect(html).not.toContain("data-install-action");
    const ol = html.match(/<ol[^>]*>([\s\S]*?)<\/ol>/);
    expect(ol).not.toBeNull();
    expect(ol![1].match(/<li/g)?.length).toBe(3);
    expect(text(ol![1])).toContain("«Instalar app»");
  });

  it("pestañas por plataforma con la detectada preseleccionada y marcada «Tu equipo»", () => {
    const html = guide({ detected: "ios-safari" });
    const tabs = [...html.matchAll(/<button[^>]*role="tab"[^>]*>([\s\S]*?)<\/button>/g)];
    expect(tabs.length).toBe(7);
    const selected = tabs.filter((t) => /aria-selected="true"/.test(t[0]));
    expect(selected.length).toBe(1);
    expect(text(selected[0][1])).toContain("iPhone y iPad");
    expect(text(selected[0][1])).toContain("Tu equipo");
    expect(html).toContain('role="tabpanel"');
  });

  it("iPhone: los 4 pasos del contrato, el aviso de push y las notas de iOS 26", () => {
    const t = text(guide({ detected: "ios-safari" }));
    expect(t).toContain("Abrí esta página en Safari.");
    expect(t).toContain("Tocá Compartir (el cuadrado con la flecha).");
    expect(t).toContain("Elegí «Agregar a inicio».");
    expect(t).toContain("Tocá «Agregar».");
    expect(t).toContain("En iPhone, los avisos funcionan solo con la app instalada.");
    expect(t).toContain("Si no lo ves, tocá ⋯ primero.");
    expect(t).toContain("Si aparece «Abrir como app web», dejalo prendido.");
  });

  it("Firefox de escritorio: el aviso literal y «Copiar el link» como primario", () => {
    const html = guide({ detected: "desktop-firefox", canPrompt: true });
    expect(text(html)).toContain("Firefox no instala apps web: abrila en Chrome o Edge.");
    expect(buttons(html)).toContain("Copiar el link");
    expect(buttons(html)).not.toContain("Instalar");
  });

  it("encabezado: «Instalá {BRAND_NAME}» con la bajada; sin título cuando lo pone el contenedor", () => {
    const withTitle = guide();
    expect(withTitle).toMatch(new RegExp(`<h2[^>]*>Instalá ${BRAND_NAME}</h2>`));
    expect(text(withTitle)).toContain("Abrila como una app: con ícono propio y sin la barra del navegador.");
    const contained = guide({ showTitle: false });
    expect(contained).not.toContain("<h2");
    expect(text(contained)).toContain("Abrila como una app");
  });

  it("sin «→»/«›» de camino en todo el HTML de cada pestaña (ratchet de separadores en 0)", () => {
    for (const d of ["android-chrome", "ios-safari", "windows-chromium", "mac-chromium", "mac-safari", "desktop-firefox", "in-app"] as const) {
      for (const canPrompt of [false, true]) {
        expect(text(guide({ detected: d, canPrompt })), d).not.toMatch(/[→›]/);
      }
    }
  });
});

describe("[MB2-PWA12] InstallEntry", () => {
  it("en el server (y al hidratar) no pinta nada: recién en el cliente sabe si ya está instalada", () => {
    for (const v of ["more", "account-menu", "settings"] as const) expect(renderToStaticMarkup(<InstallEntry variant={v} />)).toBe("");
  });

  it("la vista: «Instalar la app» en las tres variantes; en el menú de cuenta es un menuitem de 44 px", () => {
    for (const v of ["more", "account-menu", "settings"] as const) {
      const html = renderToStaticMarkup(<InstallEntryView variant={v} onOpen={noop} />);
      expect(text(html), v).toContain("Instalar la app");
      expect(html).toMatch(/<button[^>]*type="button"/);
    }
    const menu = renderToStaticMarkup(<InstallEntryView variant="account-menu" onOpen={noop} />);
    expect(menu).toContain('role="menuitem"');
    expect(menu).toMatch(/min-height:44px/);
    const more = renderToStaticMarkup(<InstallEntryView variant="more" onOpen={noop} />);
    expect(more).toContain("k-sheet-row");
    expect(text(more)).toContain("Con ícono propio y sin la barra del navegador");
  });

  it("el menú de cuenta suma la entrada (y se cierra al abrir la guía)", () => {
    // [MB2-ZF1] (ZA-M1) el panel del menú de cuenta baja aparte: la entrada vive en su chunk.
    const src = readFileSync(join(process.cwd(), "components/layout/topbar-account-menu-panel.tsx"), "utf8");
    expect(src).toMatch(/<InstallEntry variant="account-menu" onOpen=\{\(\) => setOpen\(false\)\} \/>/);
  });
});
