/**
 * [CF6D-GRD2] / [CF6D-GRD3] Huérfanos (CF6d, C-QF-GRD punto 2 y 3; lo pidió Martin con el ítem 4 de §37.1: «si pasó con
 * la foto, puede pasar con cualquier spec o con seguridad»).
 *
 * Qué afirma:
 *  - [CF6D-GRD2] todo módulo de `components/**` lo importa algo ALCANZABLE desde `app/**` (más `middleware.ts` e
 *    `instrumentation.ts`, las otras entradas de Next), o está en `ORPHAN_MODULES` con su motivo;
 *  - [CF6D-GRD3] todo export de un archivo `"use server"` de `lib/**` o `app/**` lo importa POR NOMBRE un módulo alcanzable
 *    (distinto del propio archivo), o está en `ORPHAN_ACTIONS` con su motivo.
 * Las dos allowlists son EXACTAS: una entrada que ya no es huérfana (alguien la montó) o que ya no existe (se borró) hace
 * fallar el test, así que no se pudren. Sumar una entrada = escribir por qué; no es para hacer pasar el gate.
 *
 * Por qué además de `server-surface-guard` (PV HD-1): ese guard cuenta CUALQUIER llamador no-test, incluida la auto-llamada
 * desde otro export del mismo archivo y un llamador que a su vez nadie monta. Acá la pregunta es de alcance real: ¿llega
 * desde una página? Así salen las cosas que se perdieron en un cambio de pantalla (un componente que quedó sin entrada, como
 * el formulario de «Mis datos» del portal viejo) y los endpoints que solo existen porque otro export los llama (siguen siendo
 * un POST público: Next expone todo export de un `"use server"` alcanzable).
 *
 * Grafo: estático, por texto (sin type-check), mismo resolvedor que los otros guards (`tests/helpers/import-graph.ts`:
 * alias `@/`, relativos, extensiones e `index`). Sigue `import`/`export … from` (incluidos `import type`, que hacen
 * alcanzable a un módulo de tipos aunque no carguen JS), `import "x"`, `export * from` e `import("x")` literales
 * (`next/dynamic` incluido). Para los nombres:
 *  - `import { a, b as c }` → a, b; `import X` → default; `import * as ns` / `export *` → todos (conservador);
 *  - `const { a } = await import("x")`, `import("x").then((m) => m.A)` y `const [{ a }, { b }] = await Promise.all([import(…),
 *    import(…)])` → esos nombres; otro `import("x")` de valor → todos (conservador: puede esconder un huérfano, nunca
 *    inventarlo);
 *  - `import("x").Tipo` (posición de tipo) no usa nada.
 * Lo conservador nunca da un falso rojo; los casos que el analizador entiende están fijados con fuentes sintéticas en el
 * bloque «analizador», para que un regex roto no dé un verde falso.
 *
 * Auditoría al nacer (18-nov, QF-GRD): 10 módulos y 29 exports, clasificados en `wip-20/cf6d-hallazgos.md` § QF-GRD
 * (QF-GRD-H1..H6). Ningún montaje perdido (clase b): la foto (hallazgo 4) no era un huérfano —seguía montada al final
 * de «Mi agenda»—, y eso lo cubre el mapa por rol (`cf6d-feature-map.test.ts`). Nada se borra en esta tanda.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { abs, rel, resolveLocal, walk } from "@/tests/helpers/import-graph";

// ─── Allowlists (exactas, con motivo) ───────────────────────────────────────────────────────────────────────────────

const DIAG = "dormido por decisión de Martin (CF4-NAV, 09-nov): /diagnostico redirige a Inicio y «quedan en el repo sin borrar para cuando vuelva la guía» (app/(app)/diagnostico/page.tsx). Ver QF-GRD-H1";

const SCENES_I =
  "GA WEB-1 · Escenas I: escena de producto de la landing; la monta WEB-2 en app/(marketing)/. Al montarla, esta entrada queda vieja y se borra";

/** Módulos de `components/**` que nada alcanzable importa. */
const ORPHAN_MODULES: Record<string, string> = {
  "components/analytics/ga-mount.tsx":
    "GA GA4-K (plan «GA» §5.8): el montaje de GA4 queda listo y lo monta GA4-MNT después de WEB-2 en (marketing)/layout, (ayuda)/ayuda/layout, app/page, /signup, app/onboarding/layout y /contacto (nunca en el root); al montarlo, esta entrada queda vieja y se borra",
  "components/diagnostico/assign-plan-modal.tsx": DIAG,
  "components/diagnostico/body-map-panel.tsx": DIAG,
  "components/diagnostico/refinement-panel.tsx": DIAG,
  "components/diagnostico/right-stack.tsx": DIAG,
  "components/layout/read-only-write-guard.tsx":
    "muerto, ver QF-GRD-H3: CF5a (458c87c) montó WriteRejectionNet en el layout en su lugar; lo leen 3 tests (boz-ui, cf5-save-core, cf5-save-ratchets)",
  // GA WEB-0 D (19-nov): la base de movimiento y la primera escena existen antes que las páginas que las montan
  // (la home la arma WEB-2 y los templates de `(marketing)`, WEB-0 B / WEB-1). Al montarlas, estas entradas quedan
  // viejas y se borran. Las custodian `ga-web0d-scenes.test.ts` y `public-surface-imports.test.ts` mientras tanto.
  "components/marketing/motion.ts":
    "GA WEB-0 D: props de movimiento (`rv`, `rise`, `play`) para los server components de la landing; las usa WEB-2 al armar la home",
  "components/marketing/page-enter.tsx":
    "GA WEB-0 D (TRX-W): entrada de página «1 · Entrada»; la montan `app/page.tsx` (WEB-2) y los templates de `(marketing)`",
  "components/marketing/reveal.tsx":
    "GA WEB-0 D: isla de IntersectionObserver de la landing; se monta una vez por página pública (WEB-2 y el shell de WEB-1)",
  "components/portal/portal-tabs.tsx":
    "muerto, ver QF-GRD-H4: PP-W4 (7263315) pasó las pestañas al layout del consultorio (PortalTabBar); ya anotado en AUDIT «ppc copy-y-codigo-muerto»",
  "components/portal/profile-change-form.tsx":
    "muerto, ver QF-GRD-H4: PP-W4 (7263315) lo sacó de /portal/me; lo reemplazan ClinicChangeRequest (perfil del consultorio) y SignOutEverywhere (Ajustes); AUDIT «ppc»",
  // GA WEB-0 D (19-nov), como las tres de `components/marketing/` de arriba.
  "components/scenes/agenda.tsx":
    "GA WEB-0 D: escena de la agenda del hero; la monta WEB-2 en `app/page.tsx` (hero y sección de roles)",
  // GA WEB-1 · Escenas II (19-nov): las escenas existen antes que las páginas que las montan (la home y
  // /funcionalidades, WEB-2). Al montarlas, estas entradas quedan viejas y se borran. Las custodian
  // `ga-web1-scenes-b.test.ts` y `public-surface-imports.test.ts` mientras tanto.
  "components/scenes/caja.data.ts": "GA WEB-1 Escenas II: datos de la escena de la Caja (los lee `caja.tsx`)",
  "components/scenes/caja.tsx":
    "GA WEB-1 Escenas II: Caja del día con reparto; la monta WEB-2 («Un día» · cobro y caja, rol Titular, módulo «Caja y reparto»)",
  "components/scenes/cobro.data.ts": "GA WEB-1 Escenas II: datos de las escenas de cobro (los lee `cobro.tsx`)",
  "components/scenes/cobro.tsx":
    "GA WEB-1 Escenas II: «Registrar cobro» y «Cobros online»; las monta WEB-2 («Un día» · cobro y caja, módulo «Cobros online y cargos»)",
  "components/scenes/ficha.data.ts": "GA WEB-1 Escenas II: datos de la escena de historia clínica (los lee `ficha.tsx`)",
  "components/scenes/ficha.tsx":
    "GA WEB-1 Escenas II: historia clínica; la monta WEB-2 (rol Profesional, módulo «Historia clínica y fichas», /funcionalidades)",
  "components/scenes/importar.data.ts": "GA WEB-1 Escenas II: datos de las escenas de importar (los lee `importar.tsx`)",
  "components/scenes/importar.tsx":
    "GA WEB-1 Escenas II: la planilla y la revisión de «Importá tus pacientes»; las monta WEB-2 en la home",
  "components/scenes/kit-b.tsx":
    "GA WEB-1 Escenas II: raíz y piezas comunes (pastilla, avatar, renglón) de las escenas de esta sesión; llega con la primera que se monte",
  // GA WEB-1 · Escenas I (19-nov): turnero, portal y aviso; las custodian `ga-web1-scenes-a.test.ts` y
  // `public-surface-imports.test.ts` hasta que WEB-2 las monte.
  "components/scenes/notification.data.ts": SCENES_I,
  "components/scenes/notification.tsx": SCENES_I,
  "components/scenes/portal.data.ts": SCENES_I,
  "components/scenes/portal.tsx": SCENES_I,
  "components/scenes/recepcion.data.ts": "GA WEB-1 Escenas II: datos de Recepción y de la pantalla de TV (los lee `recepcion.tsx`)",
  "components/scenes/recepcion.tsx":
    "GA WEB-1 Escenas II: Recepción con «Llegó» y pantalla de TV; las monta WEB-2 («Un día» · llegada y sala)",
  "components/scenes/reportes.data.ts": "GA WEB-1 Escenas II: datos de la escena de Reportes (los lee `reportes.tsx`)",
  "components/scenes/reportes.tsx":
    "GA WEB-1 Escenas II: ingresos por mes con descarga a Excel; la monta WEB-2 (rol Titular, módulo «Reportes»)",
  "components/scenes/turnero.data.ts": SCENES_I,
  "components/scenes/turnero.tsx": SCENES_I,
  "components/screens/diagnostico-screen.tsx": DIAG,
  "components/screens/diagnostico-wizard.tsx": DIAG,
  "components/ui/coming-soon.tsx":
    "muerto, ver QF-GRD-H2: su único montaje era el «Próximamente» de /diagnostico (CF, 476bdf5) y CF4 W2 (efcf3e9) lo sacó; cf-nav-layouts fija que no vuelva",
};

const LOADER = (who: string) =>
  `solo tests: ${who} lo lee en su tx única (PF2) y la action queda para los tests de integración (= server-surface-guard)`;

/** Exports de `"use server"` que ningún módulo alcanzable importa por nombre. Clave `<archivo>#<export>`. */
const ORPHAN_ACTIONS: Record<string, string> = {
  "lib/bookings.ts#listBookingsInRange":
    "solo tests: la agenda usa listAgendaBookings desde B4.1; lo usan 8 tests de integración y 3 de perf (= server-surface-guard)",
  "lib/catalog.ts#suggestPayerForInsurer": "muerto, ver QF-GRD-H5: la UI de «Vincular a <Payer>» (M-cat) nunca se construyó",
  "lib/conditions.ts#listCustomConditions": LOADER("configuracion-page-loader"),
  "lib/dashboard.ts#getDashboardData": LOADER("getDashboardPageData (/dashboard)"),
  "lib/diagnosis.ts#loadCatalog":
    "endpoint de más, ver QF-GRD-H6: solo lo llama otro export del mismo archivo (y conditions.ts lo nombra en un comentario); diagnóstico dormido (QF-GRD-H1)",
  "lib/invitations.ts#listPendingInvitations": LOADER("configuracion-page-loader (invitations-read)"),
  "lib/invitations.ts#listTeamMembers": LOADER("configuracion-page-loader (invitations-read)"),
  "lib/leads.ts#submitLead":
    "endpoint de más, ver QF-GRD-H6: el form de contacto postea submitLeadForm, que lo llama adentro; lo usan 4 tests",
  "lib/mp-connect-actions.ts#getMyMpAccount": LOADER("configuracion-page-loader (C-TP4)"),
  "lib/patient-user-profile.ts#setPrimaryAddress":
    "endpoint de más, ver QF-GRD-H6: solo el objeto de contrato K-ACC lo nombra; la UI marca el principal con updateAddress({ isPrimary })",
  "lib/patients.ts#getPatientBillableCount": LOADER("patient-profile-loader"),
  "lib/patients.ts#getPatientCore": LOADER("patient-profile-loader (patientCoreInTx)"),
  "lib/patients.ts#getPatientName": `${DIAG} (deep-link C10, su único llamador)`,
  "lib/plans-adopt.ts#adoptBookingSeries": "muerto, ver QF-GRD-H5: motor de adoptar una serie a un plan, testeado; su UI nunca llegó",
  "lib/platform-support.ts#listSupportSessionsForTenant": LOADER("configuracion-page-loader («Accesos de soporte»)"),
  "lib/portal-profile.ts#submitPortalProfileChange":
    "muerto, ver QF-GRD-H4: su único llamador es profile-change-form.tsx (huérfano desde PP-W4); el portal usa requestPortalProfileChange",
  "lib/portal-vincular.ts#linkPortalByInvite": "solo tests: la página usa submitPortalInvite; contrato §3.4 del portal (= server-surface-guard)",
  "lib/portal.ts#getPortalAuth": "muerto, ver QF-GRD-H5: PP-W4 cambió el Inicio y el hub a loadPortalClinicShell / loadPortalHubContext; PP-Z lo borra con lib/portal.ts",
  "lib/practitioner-schedule.ts#getPractitionerScheduleSummary": LOADER("configuracion-page-loader"),
  "lib/programs.ts#deleteProgram": "muerto, ver QF-GRD-H5: «Eliminar plan» legacy; su UI se fue con el Tab Plan viejo (ES3)",
  "lib/programs.ts#deleteSession": "muerto, ver QF-GRD-H5: legacy de P2-S15, ya no borra nada (devuelve LEGACY_EDIT_COPY)",
  "lib/programs.ts#setProgramStatus": "muerto, ver QF-GRD-H5: estado legacy del Tab Plan viejo (S27a); la UI usa plans-lifecycle",
  "lib/public-booking.ts#listPublicSlots": "solo tests: el wizard usa listPublicSlotWindow / findFirstPublicSlot (TP-1); ~18 tests del motor",
  "lib/services.ts#listServicesWithCounts": LOADER("configuracion-page-loader (services-read)"),
  "lib/sessions.ts#substituteSessionExercise": "muerto, ver QF-GRD-H5: reemplazar un ejercicio de una sesión; nunca tuvo UI (git log -S vacío en app/ y components/)",
  "lib/tenant-settings.ts#getTenantSettings": LOADER("configuracion-page-loader"),
  "lib/time-blocks.ts#deleteTimeBlock": "muerto, ver QF-GRD-H5: borrar un bloqueo nunca tuvo botón (git log -S vacío en app/ y components/); la agenda usa removeDayLock",
  "lib/time-blocks.ts#listTimeBlocks": "solo tests: la agenda lee los bloqueos por availability-loader",
  "lib/user-license.ts#getOwnLicense": LOADER("configuracion-page-loader («Mi perfil»)"),
};

// ─── Analizador (puro) ──────────────────────────────────────────────────────────────────────────────────────────────

const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

export type Use = { spec: string; names: readonly string[] | "*"; typeOnly: boolean };
export type Parsed = { useServer: boolean; uses: Use[]; exports: string[] };

function namedList(inner: string): { names: string[]; allTypes: boolean } {
  const items = inner
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const values = items.filter((s) => !s.startsWith("type "));
  return { names: values.map((s) => s.split(/\s+as\s+|\s*:\s*/)[0].trim()), allTypes: items.length > 0 && values.length === 0 };
}

const DYN = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

export function parseModule(src: string): Parsed {
  const code = stripComments(src);
  const uses: Use[] = [];

  for (const m of code.matchAll(/^\s*import\s+(type\s+)?([\w$\s{},*]*?)\s*from\s*["']([^"']+)["']/gm)) {
    const [, typeKw, clause, spec] = m;
    if (typeKw) {
      uses.push({ spec, names: [], typeOnly: true });
      continue;
    }
    if (/\*\s+as\s+/.test(clause)) {
      uses.push({ spec, names: "*", typeOnly: false });
      continue;
    }
    const brace = /\{([\s\S]*)\}/.exec(clause);
    const n = brace ? namedList(brace[1]) : { names: [], allTypes: false };
    const hasDefault = clause.replace(/\{[\s\S]*\}/, "").replace(/,/g, "").trim() !== "";
    uses.push({ spec, names: hasDefault ? [...n.names, "default"] : n.names, typeOnly: !hasDefault && n.allTypes });
  }
  for (const m of code.matchAll(/^\s*export\s+(type\s+)?([\w$\s{},*]*?)\s*from\s*["']([^"']+)["']/gm)) {
    const [, typeKw, clause, spec] = m;
    if (typeKw) uses.push({ spec, names: [], typeOnly: true });
    else if (clause.trim().startsWith("*")) uses.push({ spec, names: "*", typeOnly: false });
    else {
      const brace = /\{([\s\S]*)\}/.exec(clause);
      const n = brace ? namedList(brace[1]) : { names: [], allTypes: false };
      uses.push({ spec, names: n.names, typeOnly: n.allTypes });
    }
  }
  for (const m of code.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) uses.push({ spec: m[1], names: [], typeOnly: false });

  // `const [{ a }, { b }] = await Promise.all([import("x"), import("y")])`: cada patrón con su import, en orden.
  const handled = new Set<number>();
  const allRe =
    /\[\s*((?:\{[^{}]*\}\s*,?\s*)+)\]\s*=\s*await\s+Promise\.all\(\s*\[\s*((?:import\(\s*["'][^"']+["']\s*\)\s*,?\s*)+)\]/g;
  for (const m of code.matchAll(allRe)) {
    const patterns = [...m[1].matchAll(/\{([^{}]*)\}/g)].map((p) => namedList(p[1]).names);
    const inner = m[2];
    const innerAt = m.index! + m[0].lastIndexOf(inner);
    [...inner.matchAll(DYN)].forEach((d, i) => {
      handled.add(innerAt + d.index!);
      uses.push({ spec: d[1], names: patterns[i] ?? "*", typeOnly: false });
    });
  }
  for (const d of code.matchAll(DYN)) {
    if (handled.has(d.index!)) continue;
    const after = code.slice(d.index! + d[0].length, d.index! + d[0].length + 300);
    const before = code.slice(Math.max(0, d.index! - 160), d.index!);
    const then = /^\s*\.\s*(then|catch|finally)\b/.exec(after);
    if (then) {
      const param = /^\s*\.\s*then\(\s*\(?\s*([A-Za-z_$][\w$]*)\s*\)?\s*=>/.exec(after);
      const destr = /^\s*\.\s*then\(\s*\(\s*\{([^}]*)\}\s*\)\s*=>/.exec(after);
      let names: string[] | "*" = "*";
      if (destr) names = namedList(destr[1]).names;
      else if (param) {
        const found = [...after.matchAll(new RegExp(`\\b${param[1].replace("$", "\\$")}\\.([A-Za-z_$][\\w$]*)`, "g"))].map((x) => x[1]);
        if (found.length) names = [...new Set(found)];
      }
      uses.push({ spec: d[1], names, typeOnly: false });
    } else if (/^\s*\.\s*[A-Za-z_$]/.test(after)) {
      uses.push({ spec: d[1], names: [], typeOnly: true }); // `import("x").Tipo`: posición de tipo
    } else {
      const destr = /\{([^{}]*)\}\s*=\s*await\s*$/.exec(before);
      uses.push({ spec: d[1], names: destr ? namedList(destr[1]).names : "*", typeOnly: false });
    }
  }

  const useServer = /^["']use server["'];?/.test(code.trimStart());
  const exports = new Set<string>();
  if (useServer) {
    for (const m of code.matchAll(/^\s*export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z0-9_$]+)/gm)) exports.add(m[1]);
    if (/^\s*export\s+default\b/m.test(code)) exports.add("default");
    for (const m of code.matchAll(/^\s*export\s+\{([^}]*)\}(?!\s*from)/gm)) {
      for (const s of m[1].split(",")) {
        const t = s.trim();
        if (!t || t.startsWith("type ")) continue;
        const parts = t.split(/\s+as\s+/);
        exports.add((parts[1] ?? parts[0]).trim());
      }
    }
  }
  return { useServer, uses, exports: [...exports].sort() };
}

// ─── Auditoría sobre el árbol (una sola pasada, cacheada para los dos tests) ────────────────────────────────────────

type Audit = { orphanModules: string[]; orphanActions: string[]; ms: number };
let cached: Audit | null = null;

/**
 * El recorrido desde las raíces: qué se alcanza (`seen`) y qué nombres de valor usa cada módulo (`used`). Puro (recibe
 * cómo leer y resolver) para que el caso sintético de `[CF6D-GRD2]` corra el MISMO código que la auditoría.
 *
 * CF6d Z (ZA-7, = W3-REV-4): un `import type` hacia un `.tsx` no lo monta (se borra al compilar): antes se encolaba
 * igual y un componente vivo SOLO por sus tipos contaba como alcanzado (falso verde). Hacia un `.ts` se sigue: los
 * módulos de tipos (`*-types.ts`) no son componentes y `components/**` no tiene `.ts` que se monten.
 */
function reach(roots: readonly string[], parse: (file: string) => Parsed, resolve: (spec: string, from: string) => string | null) {
  const seen = new Set<string>(roots);
  const queue = [...roots];
  const used = new Map<string, Set<string> | "*">();
  while (queue.length) {
    const file = queue.shift()!;
    for (const u of parse(file).uses) {
      const target = resolve(u.spec, file);
      if (!target) continue;
      if (target !== file && !u.typeOnly) {
        const prev = used.get(target);
        if (prev !== "*") used.set(target, u.names === "*" ? "*" : new Set([...(prev ?? []), ...u.names]));
      }
      if (u.typeOnly && /\.tsx$/.test(target)) continue;
      if (!seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
  }
  return { seen, used };
}

function audit(): Audit {
  if (cached) return cached;
  const t0 = Date.now();
  const parsed = new Map<string, Parsed>();
  const get = (file: string) => {
    let p = parsed.get(file);
    if (!p) {
      p = parseModule(readFileSync(file, "utf8"));
      parsed.set(file, p);
    }
    return p;
  };
  const roots = [...walk(abs("app")), abs("middleware.ts"), abs("instrumentation.ts")].filter((f) => existsSync(f));
  const { seen, used } = reach(roots, get, resolveLocal);
  const orphanModules = walk(abs("components"))
    .filter((f) => !seen.has(f))
    .map(rel)
    .sort();
  const orphanActions: string[] = [];
  for (const file of [...walk(abs("lib")), ...walk(abs("app"))]) {
    const p = get(file);
    if (!p.useServer) continue;
    const u = used.get(file);
    if (u === "*") continue;
    for (const e of p.exports) if (!u?.has(e)) orphanActions.push(`${rel(file)}#${e}`);
  }
  orphanActions.sort();
  cached = { orphanModules, orphanActions, ms: Date.now() - t0 };
  return cached;
}

function diff(found: readonly string[], allow: Record<string, string>) {
  const keys = Object.keys(allow);
  return {
    missing: found.filter((k) => !(k in allow)), // huérfano nuevo, sin motivo
    stale: keys.filter((k) => !found.includes(k)), // ya no es huérfano (o ya no existe): sacar la entrada
  };
}

// ─── Tests ──────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[CF6D-GRD2] analizador: entiende lo que tiene que entender (sin esto, un regex roto daría verde)", () => {
  it("imports estáticos, de tipos, re-exports y `export *`", () => {
    const p = parseModule(`
      // import { comentado } from "@/x/comentado";
      import { a, b as c, type T } from "@/x/uno";
      import D, { e } from "./dos";
      import type { Solo } from "@/x/tipos";
      import { type OtroTipo } from "@/x/tipos2";
      import * as ns from "@/x/ns";
      import "@/x/efecto";
      export { f, g as h } from "@/x/re";
      export * from "@/x/todo";
      export type { Tt } from "@/x/retipo";
      export function sinPuntoYComa() {
        return 1
      }
      export { k } from "@/x/despues";
    `);
    const by = (s: string) => p.uses.find((u) => u.spec === s);
    expect(by("@/x/comentado")).toBeUndefined();
    expect(by("@/x/uno")).toEqual({ spec: "@/x/uno", names: ["a", "b"], typeOnly: false });
    expect(by("./dos")).toEqual({ spec: "./dos", names: ["e", "default"], typeOnly: false });
    expect(by("@/x/tipos")?.typeOnly).toBe(true);
    expect(by("@/x/tipos2")?.typeOnly).toBe(true);
    expect(by("@/x/ns")?.names).toBe("*");
    expect(by("@/x/efecto")).toEqual({ spec: "@/x/efecto", names: [], typeOnly: false });
    expect(by("@/x/re")?.names).toEqual(["f", "g"]);
    expect(by("@/x/todo")?.names).toBe("*");
    expect(by("@/x/retipo")?.typeOnly).toBe(true);
    // Un statement no se come al siguiente: `import "efecto"` + `export { f } from "re"` no le suman `default` a «re».
    expect(by("@/x/despues")?.names).toEqual(["k"]);
  });

  it("ZA-7: un `import type` hacia un `.tsx` no lo monta (no cuenta como alcanzado); hacia un `.ts` y un import de valor, sí", () => {
    const SRC: Record<string, string> = {
      "/r/page.tsx": `import type { Props } from "./solo-tipos";\nimport { Vivo } from "./vivo";\nimport type { T } from "./tipos";\n`,
      "/r/solo-tipos.tsx": `export type Props = { a: 1 };\nexport function Fantasma() { return null; }\n`,
      "/r/vivo.tsx": `import type { Props } from "./solo-tipos";\nexport function Vivo() { return null; }\n`,
      "/r/tipos.ts": `export type T = 1;`,
    };
    const { seen } = reach(
      ["/r/page.tsx"],
      (f) => parseModule(SRC[f]),
      (spec, from) => {
        const base = from.slice(0, from.lastIndexOf("/") + 1) + spec.replace(/^\.\//, "");
        return [`${base}.tsx`, `${base}.ts`].find((c) => c in SRC) ?? null;
      }
    );
    expect(seen.has("/r/vivo.tsx")).toBe(true);
    expect(seen.has("/r/tipos.ts")).toBe(true);
    // Vivo solo por sus tipos (desde la página y desde otro componente): huérfano.
    expect(seen.has("/r/solo-tipos.tsx")).toBe(false);
  });

  it("`import()` literales: next/dynamic, desestructurado, Promise.all, posición de tipo y el resto conservador", () => {
    const p = parseModule(`
      const A = dynamic(() => import("@/x/panel").then((m) => m.Panel), { ssr: false });
      const B = dynamic(() => import("@/x/otro").then(({ Otro }) => ({ default: Otro })));
      const { listX } = await import("@/x/lista");
      const [{ p1 }, { p2, p3 }] = await Promise.all([import("@/x/p"), import("@/x/q")]);
      type R = typeof import("@/x/tipo").fn;
      const rows: import("@/x/fila").Fila[] = [];
      load(() => import("@/x/suelto"));
    `);
    const by = (s: string) => p.uses.find((u) => u.spec === s);
    expect(by("@/x/panel")?.names).toEqual(["Panel"]);
    expect(by("@/x/otro")?.names).toEqual(["Otro"]);
    expect(by("@/x/lista")?.names).toEqual(["listX"]);
    expect(by("@/x/p")?.names).toEqual(["p1"]);
    expect(by("@/x/q")?.names).toEqual(["p2", "p3"]);
    expect(by("@/x/tipo")?.typeOnly).toBe(true);
    expect(by("@/x/fila")?.typeOnly).toBe(true);
    expect(by("@/x/suelto")?.names).toBe("*");
  });

  it("exports de un `\"use server\"`: funciones, const, `export { }` y default; los tipos no", () => {
    const p = parseModule(`"use server";
      import { z } from "zod";
      export async function uno() {}
      export const dos = async () => {};
      async function tres() {}
      export { tres, tres as cuatro };
      export type Cinco = string;
      export default async function seis() {}
    `);
    expect(p.useServer).toBe(true);
    expect(p.exports).toEqual(["cuatro", "default", "dos", "tres", "uno"]);
    expect(parseModule(`export async function x() {}`).useServer).toBe(false);
    expect(parseModule(`/* doc */\n'use server'\nexport async function y() {}`).exports).toEqual(["y"]);
  });
});

describe("[CF6D-GRD2] todo módulo de components/** es alcanzable desde app/** (o tiene motivo)", () => {
  it("sin huérfanos nuevos y sin entradas viejas en la allowlist", () => {
    const { orphanModules } = audit();
    const d = diff(orphanModules, ORPHAN_MODULES);
    expect(d.missing, "módulo de components/ que nada alcanzable importa: montalo, o sumalo a ORPHAN_MODULES con su motivo").toEqual([]);
    expect(d.stale, "entrada de ORPHAN_MODULES que ya no es huérfana o ya no existe: sacala").toEqual([]);
  });

  it("cada motivo dice algo (≥ 20 caracteres) y la allowlist está ordenada", () => {
    for (const [k, v] of Object.entries(ORPHAN_MODULES)) expect(v.length, k).toBeGreaterThanOrEqual(20);
    expect(Object.keys(ORPHAN_MODULES)).toEqual([...Object.keys(ORPHAN_MODULES)].sort());
  });

  it("el recorrido es rápido (< 10 s) y alcanza el árbol (no un verde por un grafo vacío)", () => {
    const { ms, orphanModules } = audit();
    expect(ms).toBeLessThan(10_000);
    const total = walk(abs("components")).length;
    expect(total).toBeGreaterThan(500);
    // Si el resolvedor se rompiera, casi todo quedaría huérfano.
    expect(orphanModules.length).toBeLessThan(total / 20);
  });
});

describe("[CF6D-GRD3] todo export de un \"use server\" lo importa algo alcanzable (o tiene motivo)", () => {
  it("sin exports huérfanos nuevos y sin entradas viejas en la allowlist", () => {
    const { orphanActions } = audit();
    const d = diff(orphanActions, ORPHAN_ACTIONS);
    expect(d.missing, "export de un \"use server\" que ningún módulo alcanzable importa: es un POST público sin llamador. Montalo, borralo o sumalo a ORPHAN_ACTIONS con su motivo").toEqual([]);
    expect(d.stale, "entrada de ORPHAN_ACTIONS que ya tiene llamador alcanzable o ya no existe: sacala").toEqual([]);
  });

  it("cada motivo dice algo (≥ 20 caracteres) y la allowlist está ordenada", () => {
    for (const [k, v] of Object.entries(ORPHAN_ACTIONS)) expect(v.length, k).toBeGreaterThanOrEqual(20);
    expect(Object.keys(ORPHAN_ACTIONS)).toEqual([...Object.keys(ORPHAN_ACTIONS)].sort());
  });
});
