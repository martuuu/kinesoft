/**
 * [MB2-PWA13] C-MB2-INSTALL · la guía de instalación es apta para superficies públicas.
 *
 * Por qué: el portal del paciente (PP, tanda 33b) reusa `InstallGuide` y la captura del prompt, y el portal es
 * superficie pública (C-F7: sin framer-motion ni Drawer/Modal/Toast/providers de UI, ver
 * `tests/unit/public-surface-imports.test.ts`). En el workspace la guía va adentro de un `Drawer side="bottom"` o un
 * `Modal`, pero ESE contenedor vive en `install-guide-sheet.tsx` (diferido, solo staff): si alguien lo mete en
 * `install-guide.tsx` por comodidad, el portal arrastra ~35 kB de framer. Este guard lo frena con el grafo de imports
 * REAL (`tests/helpers/import-graph.ts`), con la cadena completa en el mensaje.
 *
 * También: que el contenedor del workspace siga existiendo y use las primitivas (anti-false-green: si alguien borra el
 * sheet y deja la guía sin contenedor, el guard de arriba seguiría verde).
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, forbiddenReach, fmtViolations, importClosure, type SpecCache } from "@/tests/helpers/import-graph";

/** Entradas que reusa PP (lo público de C-MB2-INSTALL). */
const PUBLIC_ENTRIES = [
  "components/pwa/install-guide.tsx",
  "components/pwa/install-prompt.ts",
  "lib/pwa-install.ts",
  "lib/pwa-install-core.ts",
];

/**
 * Lo que está en el first load del shell del staff (todas las rutas): solo puede llegar a `lib/pwa-install-core`.
 * Medido en el build de W2: si uno de estos importa `lib/pwa-install`, webpack mete el módulo entero (UA, pestañas,
 * copy de los avisos, ~1,5 kB gz) en `shell-app`, porque la guía diferida usa el resto.
 */
const SHELL_ENTRIES = [
  "components/pwa/install-guide-launcher.tsx",
  "components/pwa/sw-register.tsx",
  "components/layout/install-entry.tsx",
];

/** Mismo contrato que C-F3.5 (public-surface-imports) + el chrome del staff. */
const FORBIDDEN_PACKAGES = ["framer-motion"];
const FORBIDDEN_FILES = new Set([
  "lib/motion.ts",
  "lib/motion-features.ts",
  "components/providers/ui-providers.tsx",
  "components/ui/toast.tsx",
  "components/ui/confirm-dialog.tsx",
  "components/ui/confirm-dialog-panel.tsx",
  "components/ui/drawer.tsx",
  "components/ui/modal.tsx",
  "components/pwa/install-guide-sheet.tsx",
]);
const FORBIDDEN_PREFIXES = ["components/layout/", "components/providers/", "app/"];
const isForbidden = (rel: string) => FORBIDDEN_FILES.has(rel) || FORBIDDEN_PREFIXES.some((p) => rel.startsWith(p));

describe("[MB2-PWA13] guía de instalación: imports aptos para el portal", () => {
  it("existen las entradas públicas", () => {
    for (const e of PUBLIC_ENTRIES) expect(existsSync(join(ROOT, e)), e).toBe(true);
  });

  it("ninguna entrada alcanza framer, Drawer, Modal, Toast, providers ni el shell (directo ni transitivo)", () => {
    const cache: SpecCache = new Map();
    const violations = PUBLIC_ENTRIES.flatMap((e) =>
      forbiddenReach(e, { isForbiddenFile: isForbidden, forbiddenPackages: FORBIDDEN_PACKAGES }, cache)
    );
    expect(violations, fmtViolations(violations)).toEqual([]);
  });

  it("el shell (launcher, sw-register, entrada) no alcanza lib/pwa-install ni la guía: solo el core", () => {
    const cache: SpecCache = new Map();
    const heavy = new Set([
      "lib/pwa-install.ts",
      "components/pwa/install-guide.tsx",
      "components/pwa/install-illustrations.tsx",
      "components/pwa/install-icons.tsx",
    ]);
    // El recorrido también sigue el `import()` del launcher: lo que cuelga del sheet diferido no está en el first load.
    const violations = SHELL_ENTRIES.flatMap((e) =>
      forbiddenReach(e, { isForbiddenFile: (r) => heavy.has(r) }, cache)
    ).filter((v) => !v.chain.includes("components/pwa/install-guide-sheet.tsx"));
    expect(violations, fmtViolations(violations)).toEqual([]);
    const closure = importClosure(SHELL_ENTRIES, new Map());
    expect([...closure.keys()]).toContain("lib/pwa-install-core.ts");
  });

  it("anti-false-green: la clausura incluye las ilustraciones y los íconos (el recorrido ve los imports)", () => {
    const closure = importClosure(["components/pwa/install-guide.tsx"], new Map());
    expect([...closure.keys()]).toEqual(
      expect.arrayContaining(["lib/pwa-install.ts", "components/pwa/install-illustrations.tsx", "components/pwa/install-icons.tsx"])
    );
  });

  it("el contenedor del workspace (diferido) es hoja < 768 y Modal ≥ 768, con la guía adentro", () => {
    const sheet = readFileSync(join(ROOT, "components/pwa/install-guide-sheet.tsx"), "utf8");
    expect(sheet).toMatch(/<Drawer[\s\S]*?side="bottom"/);
    expect(sheet).toMatch(/<Modal\b/);
    expect(sheet).toMatch(/<InstallGuide\b/);
    // El launcher (first load de todas las rutas) lo baja recién al abrir: nunca un import estático.
    const launcher = readFileSync(join(ROOT, "components/pwa/install-guide-launcher.tsx"), "utf8");
    expect(launcher).toMatch(/import\(["']\.\/install-guide-sheet["']\)/);
    // El reloj de la apertura automática también es diferido (idle), nunca estático.
    expect(launcher).toMatch(/import\(["']\.\/install-auto-show["']\)/);
    expect(launcher).not.toMatch(/^import[^;]*from ["']\.\/install-auto-show["']/m);
    expect(launcher).not.toMatch(/^import[^;]*from ["']\.\/install-guide-sheet["']/m);
    expect(launcher).not.toMatch(/^import[^;]*from ["']\.\/install-guide["']/m);
  });
});
