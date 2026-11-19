import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { FakeEl, nextLink, setup } from "@/tests/helpers/nav-script-dom";
import { rel, walk } from "@/tests/helpers/import-graph";
import {
  NAV_A4_SELECTOR,
  NAV_BUSY_SELECTOR,
  NAV_LOADING,
  NAV_OWN,
  NAV_OWN_CHECK_MS,
  NAV_OWN_RECHECK_MS,
  NAV_PROGRESS_SCRIPT,
  NAV_STATUS_DELAY_MS,
  NAV_STATUS_TEXT,
} from "@/lib/nav-progress-script";

/**
 * [GA-LOAD-MNT1..7] Montaje de la barra de navegación y ajustes del script (relevamiento LOAD-0 §4.3, fila LOAD-MNT de
 * §6; hallazgos M3 y M4 del revisor de LOAD).
 *
 * - MNT1..3: dónde se monta `<NavProgress />`. M3: React NO ejecuta un `<script>` que inserta en una navegación del
 *   cliente, así que el script solo se instala con una carga en duro de una página que lo trae. Cada página de `app/`
 *   queda debajo de UN layout que lo monta o en `NOT_MOUNTED` con su motivo: una superficie nueva rompe acá hasta que
 *   alguien decida.
 * - MNT4..7: el script real (`NAV_PROGRESS_SCRIPT`) EJECUTADO contra el DOM falso de `tests/helpers/nav-script-dom.ts`.
 * - `[GA-LOAD-ZF4-3..5]` (fixer de la corrida 4a): M1 (selector solo de controles que pintan la A4 y regreso de `own`
 *   a `loading`) y B1 (un `submitter` `.k-btn` es `own`).
 */

const ROOT = process.cwd();
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
/** Código sin comentarios (`{/* … *\/}`, `/* … *\/`, `// …`): un `<NavProgress />` comentado no cuenta como montaje. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const mounts = (f: string) => (code(read(f)).match(/<NavProgress\b/g) ?? []).length;

/** Los layouts que montan la barra (dueño: LOAD-MNT). */
const MOUNTS = [
  "app/(app)/layout.tsx",
  "app/(platform)/layout.tsx",
  "app/(portal)/portal/layout.tsx",
  "app/cuenta/layout.tsx",
  "app/onboarding/layout.tsx",
  "app/plataforma-mfa/layout.tsx",
  // Nuevos en LOAD-MNT: no tenían layout propio (colgaban del root).
  "app/(auth)/layout.tsx",
  "app/(booking)/layout.tsx",
  "app/elegir-consultorio/layout.tsx",
  "app/aceptar-terminos/layout.tsx",
  "app/verificar-acceso/layout.tsx",
  "app/invite/layout.tsx",
  "app/sin-acceso/layout.tsx",
  "app/suspendido/layout.tsx",
  "app/cuenta-desactivada/layout.tsx",
];

/** Superficies con páginas que NO montan la barra, con el motivo. Prefijo de ruta → motivo. */
const NOT_MOUNTED: Record<string, string> = {
  "app/page.tsx":
    "la landing (brief de LOAD-MNT): se entra a la app por /login, cuyo form es un POST nativo (`/api/auth/sign-in`): la app carga en duro y trae el script",
  "app/(marketing)/": "sitio de la marca (WEB): mismo caso que la landing",
  "app/(ayuda)/": "ayuda pública (AYU): mismo caso que la landing",
  "app/(sede)/": "sede del consultorio `/<slug>` (brief de LOAD-MNT): lleva al turnero, no a la app",
  "app/(directory)/": "directorio (brief de LOAD-MNT): lleva al turnero o a /login (POST nativo)",
  "app/(legal)/": "legales: llevan a /login (POST nativo)",
  "app/(display)/": "pantalla de sala `/tv`: no navega",
  "app/contacto/": "contacto público: un form sin salida a la app",
  "app/mantenimiento/": "su único botón recarga en duro (`reload-button.tsx`)",
  "app/auth/": "`/auth/confirm/continuar` canjea el link con un POST nativo (`continue-form.tsx`): la app carga en duro",
};

describe("[GA-LOAD-MNT1] cada layout de entrada monta la barra una vez", () => {
  it.each(MOUNTS)("[GA-LOAD-MNT1] %s importa NavProgress y lo monta una sola vez", (f) => {
    expect(existsSync(join(ROOT, f)), f).toBe(true);
    expect(read(f)).toMatch(/import \{ NavProgress \} from "@\/components\/layout\/nav-progress";/);
    expect(mounts(f)).toBe(1);
  });

  it("[GA-LOAD-MNT1] nadie más la monta (ni una página, ni un layout anidado: dos barras en una ruta)", () => {
    const all = walk(join(ROOT, "app"))
      .map(rel)
      .filter((f) => /\.(tsx|ts)$/.test(f));
    const mounted = all.filter((f) => mounts(f) > 0).sort();
    expect(mounted).toEqual([...MOUNTS].sort());
    // Ningún layout de la lista cuelga de otro de la lista.
    const dirs = MOUNTS.map((f) => dirname(f) + "/");
    for (const d of dirs) expect(dirs.filter((o) => o !== d && d.startsWith(o)), d).toEqual([]);
  });

  it("[GA-LOAD-MNT1] toda página de app/ queda debajo de un layout que la monta o en NOT_MOUNTED con su motivo", () => {
    const pages = walk(join(ROOT, "app"))
      .map(rel)
      .filter((f) => /\/page\.tsx$/.test(f));
    // Sin falso verde: el escáner ve las páginas de las superficies de los dos lados.
    expect(pages).toContain("app/(auth)/login/page.tsx");
    expect(pages).toContain("app/page.tsx");
    const dirs = MOUNTS.map((f) => dirname(f) + "/");
    const orphans = pages.filter(
      (p) => !dirs.some((d) => p.startsWith(d)) && !Object.keys(NOT_MOUNTED).some((k) => p === k || p.startsWith(k))
    );
    expect(orphans).toEqual([]);
    // Y la lista de excluidas no se pudre: cada entrada todavía tiene páginas.
    for (const k of Object.keys(NOT_MOUNTED)) expect(pages.some((p) => p === k || p.startsWith(k)), k).toBe(true);
  });
});

describe("[GA-LOAD-MNT2] el root no la monta (C-F3.1)", () => {
  it("[GA-LOAD-MNT2] app/layout.tsx no importa la barra ni el script", () => {
    const src = read("app/layout.tsx");
    expect(src).not.toMatch(/nav-progress/);
    expect(mounts("app/layout.tsx")).toBe(0);
  });
});

describe("[GA-LOAD-MNT3] la barra no arrastra nada a las públicas (C-F7)", () => {
  it("[GA-LOAD-MNT3] NavProgress es server y solo importa el módulo puro del script, que no importa nada", () => {
    const comp = read("components/layout/nav-progress.tsx");
    expect(comp).not.toMatch(/^\s*["']use client["']/m);
    const imports = [...code(comp).matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    expect(imports).toEqual(["@/lib/nav-progress-script"]);
    expect(code(read("lib/nav-progress-script.ts"))).not.toMatch(/^\s*import\b/m);
    // Las públicas nuevas (y `public-surface-imports`, que las recorre) no suman providers: los layouts solo la importan.
    for (const f of MOUNTS.filter((m) => !/\((app|platform)\)|cuenta\/|onboarding\/|plataforma-mfa\//.test(m))) {
      const local = [...code(read(f)).matchAll(/from\s+["'](@\/[^"']+)["']/g)].map((m) => m[1]);
      expect(local.filter((s) => s !== "@/components/layout/nav-progress"), f).toEqual(
        f === "app/(portal)/portal/layout.tsx" ? ["@/lib/brand-palettes", "@/lib/portal-paths", "@/lib/portal-pwa"] : []
      );
    }
  });
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("[GA-LOAD-MNT4] el script se puede ejecutar dos veces (dos layouts, o un layout que se re-renderiza)", () => {
  it("[GA-LOAD-MNT4] la segunda ejecución no duplica listeners, no re-envuelve history y no cambia __kNav", () => {
    const t = setup();
    const push = vi.fn(t.history.pushState);
    t.history.pushState = push;
    t.run();
    const kNav = t.kNav();
    const wrapped = t.history.pushState;
    t.run();
    expect(t.kNav()).toBe(kNav);
    expect(t.history.pushState).toBe(wrapped);
    expect(t.winC.click).toHaveLength(1);
    expect(t.winL.click).toHaveLength(1);
    expect(t.winL.submit).toHaveLength(1);
    // Y sigue andando una sola vez: un clic, un push, un apagado.
    const a = t.link({ href: "/caja" });
    t.fire("click", { target: a }, nextLink());
    expect(t.nav()).toBe(NAV_LOADING);
    t.history.pushState(null, "", "/caja");
    expect(push).toHaveBeenCalledTimes(1);
    expect(t.nav()).toBeNull();
    expect(a.getAttribute("aria-busy")).toBeNull();
  });
});

describe("[GA-LOAD-MNT5] un solo indicador a la vista", () => {
  it("[GA-LOAD-MNT5] un link .k-btn que ya muestra su A4 (aria-busy de React) no prende la barra: data-nav = own, su aria-busy no se toca", () => {
    const t = setup();
    t.run();
    const a = t.link({ href: "/planes", class: "k-btn k-btn-secondary" });
    // React pinta el busy en el render síncrono del clic (microtarea), antes de la burbuja en window.
    t.fire("click", { target: a }, nextLink(() => a.setAttribute("aria-busy", "true")));
    expect(t.nav()).toBe(NAV_OWN);
    expect(t.nav()).not.toBe(NAV_LOADING); // la barra solo se prende con "loading" (globals.css)
    t.history.pushState(null, "", "/planes");
    expect(t.nav()).toBeNull();
    expect(a.getAttribute("aria-busy")).toBe("true"); // es de React: el script no lo saca
  });

  it("[GA-LOAD-MNT5] control: un link sin A4 propia prende la barra y la marca el script", () => {
    const t = setup();
    t.run();
    const a = t.link({ href: "/planes" });
    t.fire("click", { target: a }, nextLink());
    expect(t.nav()).toBe(NAV_LOADING);
    expect(a.getAttribute("aria-busy")).toBe("true");
  });

  it("[GA-LOAD-MNT5] un submit cuyo botón ya está ocupado tampoco", () => {
    const t = setup();
    t.run();
    const form = new FakeEl("form", { method: "get", action: "/caja" }, t.body);
    const btn = new FakeEl("button", { type: "submit", class: "k-btn", "aria-busy": "true" }, form);
    t.fire("submit", { target: form, submitter: btn });
    expect(t.nav()).toBe(NAV_OWN);
  });

  it("[GA-LOAD-MNT5] __kNav.start con un «Guardando…» en pantalla (useSaveAction + navigateTo): own al iniciar", () => {
    const t = setup();
    t.run();
    new FakeEl("button", { class: "k-btn k-btn-primary", "aria-busy": "true" }, t.body);
    expect(t.kNav().start("/pacientes/p1")).toBe(true);
    expect(t.nav()).toBe(NAV_OWN);
    vi.advanceTimersByTime(NAV_STATUS_DELAY_MS);
    expect(t.status()).toBe(NAV_STATUS_TEXT); // el lector de pantalla se entera igual
  });

  it(`[GA-LOAD-MNT5] __kNav.start y el botón se pinta ocupado después (pending de useNavigate): own a los ${NAV_OWN_CHECK_MS} ms`, () => {
    expect(NAV_OWN_CHECK_MS).toBeLessThan(100); // antes de que la barra entre (animation-delay de 100 ms)
    const t = setup();
    t.run();
    const btn = new FakeEl("button", { class: "k-btn" }, t.body);
    t.kNav().start("/agenda?d=2026-11-26");
    expect(t.nav()).toBe(NAV_LOADING);
    vi.advanceTimersByTime(5);
    btn.setAttribute("aria-busy", "true");
    vi.advanceTimersByTime(NAV_OWN_CHECK_MS - 5);
    expect(t.nav()).toBe(NAV_OWN);
  });

  it("[GA-LOAD-MNT5] un botón que se ocupa recién después de la segunda mirada no apaga una barra ya visible", () => {
    const t = setup();
    t.run();
    const btn = new FakeEl("button", { class: "k-btn" }, t.body);
    t.kNav().start("/agenda?d=2026-11-26");
    vi.advanceTimersByTime(NAV_OWN_CHECK_MS + 50);
    btn.setAttribute("aria-busy", "true");
    vi.advanceTimersByTime(1_000);
    expect(t.nav()).toBe(NAV_LOADING);
  });

  it("[GA-LOAD-MNT5] el selector de A4 es el mismo que pinta globals.css, y NO más ancho (revisor 4a, M1)", () => {
    // Exactamente los dos que dibujan la A4: un `button`/`a`/`[role=button]` pelado con aria-busy no muestra nada.
    expect(NAV_BUSY_SELECTOR.split(",")).toEqual(['.k-btn[aria-busy="true"]', '.k-busy[aria-busy="true"]']);
    expect(NAV_A4_SELECTOR.split(",")).toEqual([".k-btn", ".k-busy"]);
    expect(NAV_BUSY_SELECTOR).not.toMatch(/(^|,)\s*(button|a|\[role="button"\])\[aria-busy/);
    const css = read("app/globals.css");
    for (const s of NAV_BUSY_SELECTOR.split(",")) expect(css).toContain(`${s}::before`);
    // `own` no tiene CSS: la barra no aparece porque ninguna regla la prende con ese valor ni con `data-nav` pelado.
    expect(css).not.toMatch(/data-nav="own"/);
    expect(css).not.toMatch(/html\[data-nav\]\s+\.k-navprog/);
  });
});

describe("[GA-LOAD-MNT6] defaultPrevented en el clic (hallazgo M4)", () => {
  it("[GA-LOAD-MNT6] un <a> con onClick que hace preventDefault y no navega (pestaña de «Mi agenda») no prende", () => {
    const t = setup();
    t.run();
    const a = t.link({ href: "/configuracion?tab=mi-agenda" });
    t.fire("click", { target: a }, (e) => e.preventDefault());
    expect(t.nav()).toBeNull();
    expect(a.getAttribute("aria-busy")).toBeNull();
  });

  it("[GA-LOAD-MNT6] un <Link> cuyo onClick propio previene (clinical-note-row) no prende; el mismo <Link> sin eso sí", () => {
    const t = setup();
    t.run();
    const a = t.link({ href: "/pacientes/p1?tab=hc" });
    t.fire("click", { target: a }, nextLink((e) => e.preventDefault()));
    expect(t.nav()).toBeNull();
    t.fire("click", { target: a }, nextLink());
    expect(t.nav()).toBe(NAV_LOADING);
  });

  it("[GA-LOAD-MNT6] un botón adentro de una fila-link que previene antes que el <Link> no prende", () => {
    const t = setup();
    t.run();
    const row = t.link({ href: "/pacientes/p1" });
    const more = new FakeEl("button", {}, row);
    t.fire("click", { target: more }, (e) => {
      e.preventDefault(); // el handler del botón (hijo) corre primero
      nextLink()(e); // el <Link> ve defaultPrevented y no navega
    });
    expect(t.nav()).toBeNull();
  });

  it("[GA-LOAD-MNT6] la marca del <Link> no pasa de un clic al siguiente; un <a> sin preventDefault sigue prendiendo", () => {
    const t = setup();
    t.run();
    t.fire("click", { target: t.link({ href: "/caja" }) }, nextLink());
    t.kNav().stop();
    t.fire("click", { target: t.link({ href: "/reportes" }) }, (e) => e.preventDefault());
    expect(t.nav()).toBeNull();
    t.fire("click", { target: t.link({ href: "/reportes" }) }); // navegación del navegador (sin React)
    expect(t.nav()).toBe(NAV_LOADING);
  });

  it("[GA-LOAD-MNT6] tripwire: el <Link> de Next sigue leyendo nativeEvent.which antes de su preventDefault, y solo si nadie previno", () => {
    const req = createRequire(join(ROOT, "package.json"));
    expect(req("next/package.json").version).toMatch(/^14\./);
    const src = readFileSync(req.resolve("next/dist/client/link.js"), "utf8");
    const isMod = src.slice(src.indexOf("function isModifiedEvent("), src.indexOf("function linkClicked("));
    expect(isMod).toMatch(/event\.nativeEvent\s*&&\s*event\.nativeEvent\.which\s*===\s*2/);
    const lc = src.slice(src.indexOf("function linkClicked("));
    const modAt = lc.indexOf("isModifiedEvent(e)");
    const pdAt = lc.indexOf("e.preventDefault()");
    expect(modAt).toBeGreaterThan(-1);
    expect(pdAt).toBeGreaterThan(modAt);
    // En el onClick del <Link>: si ya estaba prevenido, vuelve ANTES de linkClicked (no lee which).
    expect(src).toMatch(/if \(e\.defaultPrevented\) \{\s*return;\s*\}\s*linkClicked\(e,/);
  });
});

describe("[GA-LOAD-MNT7] la barra se ve mientras haya un esqueleto aunque la URL ya cambió", () => {
  it("[GA-LOAD-MNT7] el script se apaga con el commit y nunca toca la barra: la sigue el CSS mientras esté el esqueleto", () => {
    const t = setup();
    t.run();
    t.fire("click", { target: t.link({ href: "/reportes" }) }, nextLink());
    t.history.pushState(null, "", "/reportes"); // commit de loading.tsx: URL nueva + esqueleto montado
    expect(t.nav()).toBeNull();
    // El script solo mueve `data-nav` y la región viva: nada de la barra (estilos, clases) que pise la regla del esqueleto.
    expect(NAV_PROGRESS_SCRIPT.match(/k-navprog[\w-]*/g)).toEqual(["k-navprog-status"]);
    const css = code(read("app/globals.css"));
    const rule = /html:has\(\[data-skeleton\]\) \.k-navprog\s*\{([^}]*)\}/.exec(css);
    expect(rule, "regla del esqueleto (TRX-A)").not.toBeNull();
    expect(rule![1]).toMatch(/display:\s*block/);
    // No depende de `data-nav`: cubre el apagado del script y el modo `own`.
    expect(rule![0]).not.toMatch(/data-nav/);
  });
});

describe("[GA-LOAD-ZF4-3] solo cuenta un control que dibuja la A4 (revisor 4a, M1)", () => {
  it("[GA-LOAD-ZF4-3] un <button> crudo con aria-busy (sin .k-btn ni .k-busy) no apaga la barra, ni al iniciar ni a los 50 ms", () => {
    const t = setup();
    t.run();
    new FakeEl("button", { "aria-busy": "true" }, t.body); // p. ej. delete-account.tsx, locations-panel.tsx
    new FakeEl("a", { href: "/x", "aria-busy": "true" }, t.body);
    new FakeEl("div", { role: "button", "aria-busy": "true" }, t.body);
    t.kNav().start("/pacientes/p1");
    expect(t.nav()).toBe(NAV_LOADING);
    vi.advanceTimersByTime(NAV_OWN_CHECK_MS + NAV_OWN_RECHECK_MS);
    expect(t.nav()).toBe(NAV_LOADING);
  });

  it("[GA-LOAD-ZF4-3] un link crudo que React ya marcó ocupado: barra (no pinta A4) y su aria-busy no se toca", () => {
    const t = setup();
    t.run();
    const a = t.link({ href: "/planes", "aria-busy": "true" });
    t.fire("click", { target: a }, nextLink());
    expect(t.nav()).toBe(NAV_LOADING);
    t.history.pushState(null, "", "/planes");
    expect(t.nav()).toBeNull();
    expect(a.getAttribute("aria-busy")).toBe("true");
  });

  it("[GA-LOAD-ZF4-3] un «Guardando…» dentro de algo oculto (sin caja) no cuenta", () => {
    const t = setup();
    t.run();
    const hidden = new FakeEl("div", {}, t.body);
    hidden.boxless = true;
    new FakeEl("button", { class: "k-btn", "aria-busy": "true" }, hidden);
    t.kNav().start("/caja");
    expect(t.nav()).toBe(NAV_LOADING);
  });
});

describe("[GA-LOAD-ZF4-4] de own se vuelve a loading si ya no queda ninguna A4 a la vista (revisor 4a, M1)", () => {
  it("[GA-LOAD-ZF4-4] el botón «Guardando…» se desmonta (drawer que cierra en el .then(ok)) mientras la navegación sigue: vuelve la barra", () => {
    const t = setup();
    t.run();
    const btn = new FakeEl("button", { class: "k-btn k-btn-primary", "aria-busy": "true" }, t.body);
    t.kNav().start("/pacientes/p1");
    expect(t.nav()).toBe(NAV_OWN);
    // Mientras el botón sigue, se queda en own (varias miradas).
    vi.advanceTimersByTime(NAV_OWN_RECHECK_MS * 3);
    expect(t.nav()).toBe(NAV_OWN);
    btn.remove();
    vi.advanceTimersByTime(NAV_OWN_RECHECK_MS);
    expect(t.nav()).toBe(NAV_LOADING);
    // Y no vuelve a own aunque otro botón se ocupe después (una barra visible no se apaga).
    new FakeEl("button", { class: "k-btn", "aria-busy": "true" }, t.body);
    vi.advanceTimersByTime(NAV_OWN_RECHECK_MS * 3);
    expect(t.nav()).toBe(NAV_LOADING);
    // La URL cambia: se apaga como siempre.
    t.history.pushState(null, "", "/pacientes/p1");
    expect(t.nav()).toBeNull();
  });

  it("[GA-LOAD-ZF4-4] también desde own por la segunda mirada (pending de useNavigate) y con el link .k-btn que marcó el script", () => {
    const t = setup();
    t.run();
    const btn = new FakeEl("button", { class: "k-btn" }, t.body);
    t.kNav().start("/agenda?d=2026-11-26");
    btn.setAttribute("aria-busy", "true");
    vi.advanceTimersByTime(NAV_OWN_CHECK_MS);
    expect(t.nav()).toBe(NAV_OWN);
    btn.setAttribute("aria-busy", "false"); // React lo soltó (el pending terminó) pero la URL todavía no cambió
    vi.advanceTimersByTime(NAV_OWN_RECHECK_MS);
    expect(t.nav()).toBe(NAV_LOADING);

    t.kNav().stop();
    const a = t.link({ href: "/caja", class: "k-btn k-btn-ghost" }); // ButtonLink sin busy propio
    t.fire("click", { target: a }, nextLink());
    expect(t.nav()).toBe(NAV_OWN); // lo marca el script y el CSS le dibuja la A4: sin barra
    expect(a.getAttribute("aria-busy")).toBe("true");
    vi.advanceTimersByTime(NAV_OWN_RECHECK_MS * 2);
    expect(t.nav()).toBe(NAV_OWN);
    a.remove();
    vi.advanceTimersByTime(NAV_OWN_RECHECK_MS);
    expect(t.nav()).toBe(NAV_LOADING);
  });

  it("[GA-LOAD-ZF4-4] apagado el script, las miradas se cortan (no queda un setTimeout encadenado tocando data-nav)", () => {
    const t = setup();
    t.run();
    const btn = new FakeEl("button", { class: "k-btn", "aria-busy": "true" }, t.body);
    t.kNav().start("/caja");
    t.kNav().stop();
    btn.remove();
    vi.advanceTimersByTime(NAV_OWN_RECHECK_MS * 5);
    expect(t.nav()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("[GA-LOAD-ZF4-5] un submitter .k-btn es own aunque todavía no esté ocupado (login; revisor 4a, B1)", () => {
  it("[GA-LOAD-ZF4-5] submit nativo con el SubmitButton del login: own (sin barra) y queda marcado hasta que lo pinte watchNativeSubmit", () => {
    const t = setup("https://app.test/login");
    t.run();
    const form = new FakeEl("form", { method: "post", action: "/api/auth/sign-in" }, t.body);
    const btn = new FakeEl("button", { type: "submit", class: "k-btn k-btn-primary k-btn-block" }, form);
    t.fire("submit", { target: form, submitter: btn });
    expect(t.nav()).toBe(NAV_OWN);
    expect(btn.getAttribute("aria-busy")).toBe("true"); // la A4 ya se dibuja en este cuadro
    vi.advanceTimersByTime(NAV_OWN_RECHECK_MS * 2);
    expect(t.nav()).toBe(NAV_OWN);
    t.fire("pageshow", { persisted: true });
    expect(t.nav()).toBeNull();
    expect(btn.getAttribute("aria-busy")).toBeNull();
  });

  it("[GA-LOAD-ZF4-5] control: un submitter crudo (sin .k-btn/.k-busy) sigue prendiendo la barra; uno .k-busy es own", () => {
    const t = setup();
    t.run();
    const form = new FakeEl("form", { method: "get", action: "/caja" }, t.body);
    t.fire("submit", { target: form, submitter: new FakeEl("button", { type: "submit" }, form) });
    expect(t.nav()).toBe(NAV_LOADING);
    t.kNav().stop();
    t.fire("submit", { target: form, submitter: new FakeEl("button", { type: "submit", class: "pp-btn k-busy" }, form) });
    expect(t.nav()).toBe(NAV_OWN);
  });
});
