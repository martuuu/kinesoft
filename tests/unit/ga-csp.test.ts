/**
 * [GA-GA4-01..04] GA4-0 (plan «GA» §5.8): la CSP Report-Only que habilita Google Analytics 4 SOLO en el sitio público y
 * el alta, y la variable `NEXT_PUBLIC_GA_ID` (vacía = apagado). Importa el `next.config.mjs` real (molde de
 * tests/unit/configuracion-csp.test.ts) y resuelve cada path con el MISMO matcher que usa Next 14 para `headers()`
 * (`getPathMatch` con `strict` y `removeUnnamedParams`, `server/lib/router-utils/filesystem.js`): por clave, gana la
 * última entrada que matchea.
 *
 * Por qué: la app tiene un solo documento raíz y §5.8 exige que dentro de la app, el portal, el turnero, los sitios de
 * los consultorios, `/pagar`, `/e` e `/invite` no haya nada de Google. La CSP es una de las barreras: si la variante se
 * filtra a la global o a una ruta de la app, el día que pase a enforcing deja abierta la salida a Google ahí.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { ga4Routes, isGa4Path, MARKETING_ROUTES } from "@/lib/marketing/routes";
import { gaMeasurementId, parseEnv } from "@/lib/env";

vi.mock("@sentry/nextjs/config", () => ({ withSentryConfig: (cfg: object) => cfg }));

type HeaderEntry = { key: string; value: string };
type Rule = { source: string; headers: HeaderEntry[] };
type ConfigModule = {
  default: { headers: () => Promise<Rule[]> };
  GA4_CSP_ROUTES: { path: string; subtree: boolean }[];
  ga4CspPaths: string[];
  ga4CspSources: (r: { path: string; subtree: boolean }[]) => string[];
  platformCspPaths: string[];
  tvCspPaths: string[];
  configuracionCspPaths: string[];
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function load(): Promise<{ mod: ConfigModule; rules: Rule[] }> {
  vi.stubEnv("SENTRY_DSN", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://ref.supabase.co");
  const mod = (await import("../../next.config.mjs")) as unknown as ConfigModule;
  return { mod, rules: await mod.default.headers() };
}

const RO = "Content-Security-Policy-Report-Only";
const ENF = "Content-Security-Policy";

/** Valor efectivo de `key` en `path`, como lo resuelve Next 14. */
function effective(rules: Rule[], path: string, key: string): string | undefined {
  let v: string | undefined;
  for (const r of rules) {
    if (!getPathMatch(r.source, { strict: true, removeUnnamedParams: true })(path)) continue;
    v = r.headers.find((h) => h.key === key)?.value ?? v;
  }
  return v;
}

function directive(csp: string, name: string): string[] {
  const d = csp.split("; ").find((x) => x.startsWith(`${name} `) || x === name);
  return d ? d.split(" ").slice(1) : [];
}

const GOOGLE_ANALYTICS = /googletagmanager\.com|google-analytics\.com|analytics\.google\.com/;
const GA4_SCRIPT = ["https://www.googletagmanager.com"];
const GA4_COLLECT = ["https://*.google-analytics.com", "https://*.analytics.google.com", "https://www.googletagmanager.com"];

/** Fuera de GA4 (§5.8): app, portal, turnero, sitios de consultorios, links públicos, Plataforma, TV, login y legales. */
const OUTSIDE = [
  "/agenda",
  "/agenda/semana",
  "/pacientes",
  "/pacientes/p1",
  "/configuracion",
  "/configuracion/x",
  "/caja",
  "/cobros",
  "/sala",
  "/reportes",
  "/dashboard",
  "/portal",
  "/portal/c/kine",
  "/portal/c/kine/documentos/d1",
  "/c/kine",
  "/c/kine/reservar",
  "/booking/b1/gestionar",
  "/kine-tmp",
  "/kine-tmp/turnos",
  "/pagar/abc",
  "/e/abc123",
  "/invite/tok",
  "/plataforma",
  "/plataforma/consultorios/t1",
  "/plataforma-mfa",
  "/tv",
  "/tv/pantalla",
  "/login",
  "/terminos",
  "/privacidad",
  "/consultorios",
  "/cuenta",
  "/aceptar-terminos",
  "/elegir-consultorio",
  "/api/health",
  // Bordes: el subárbol exige el separador y lo exacto no abre hijos.
  "/ayudas",
  "/onboardingx",
  // [GA-GA4-MNT1] (decisión de Martin, 21-nov): GA4 mide solo el sitio público y el alta; /onboarding salió entero.
  "/onboarding",
  "/onboarding/equipo",
  "/precios/x",
  "/signup/x",
  "/contacto/x",
  "/para",
  "/funcionalidades/inexistente/x",
];

/** Dentro de GA4: cada ruta registrada + ejemplos de subárbol. */
const INSIDE = () => [
  ...ga4Routes().map((r) => r.path),
  "/ayuda/agenda/como-dar-un-turno",
  "/ayuda/rol/secretaria",
];

describe("[GA-GA4-01] la lista blanca de la CSP es la de GA4 del registro", () => {
  it("[GA-GA4-01] GA4_CSP_ROUTES = ga4Routes() (path y subárbol, mismo orden) y los source salen de ahí", async () => {
    const { mod } = await load();
    expect(mod.GA4_CSP_ROUTES).toEqual(ga4Routes().map(({ path, subtree }) => ({ path, subtree })));
    expect(mod.ga4CspPaths).toEqual(mod.ga4CspSources(mod.GA4_CSP_ROUTES));
    expect(mod.ga4CspSources([{ path: "/ayuda", subtree: true }, { path: "/precios", subtree: false }])).toEqual([
      "/ayuda/:path*",
      "/precios",
    ]);
  });

  it("[GA-GA4-01] la variante sale exactamente donde `isGa4Path` dice que sí", async () => {
    const { rules } = await load();
    const all = [...INSIDE(), ...OUTSIDE, ...MARKETING_ROUTES.map((r) => r.path)];
    for (const p of all) {
      const csp = effective(rules, p, RO)!;
      expect(csp, p).toBeDefined();
      expect(GOOGLE_ANALYTICS.test(csp), p).toBe(isGa4Path(p));
    }
    for (const p of INSIDE()) expect(isGa4Path(p), p).toBe(true);
  });

  it("[GA-GA4-01] la variante va después de la global (la reemplaza) y no se cruza con /configuracion, /plataforma ni /tv", async () => {
    const { mod, rules } = await load();
    expect(rules[0].source).toBe("/(.*)");
    const gaIdx = rules.flatMap((r, i) => (r.headers.some((h) => h.key === RO && GOOGLE_ANALYTICS.test(h.value)) ? [i] : []));
    expect(gaIdx.map((i) => rules[i].source)).toEqual(mod.ga4CspPaths);
    expect(Math.min(...gaIdx)).toBeGreaterThan(0);
    for (const own of [...mod.configuracionCspPaths, ...mod.platformCspPaths, ...mod.tvCspPaths]) {
      expect(mod.ga4CspPaths, own).not.toContain(own);
    }
  });
});

describe("[GA-GA4-02] ninguna superficie fuera de la lista blanca habla con Google Analytics", () => {
  it("[GA-GA4-02] app, portal, turnero, sitios, /pagar, /e, /invite, Plataforma y TV: sin Google en ninguna CSP", async () => {
    const { rules } = await load();
    for (const p of OUTSIDE) {
      for (const key of [RO, ENF]) {
        const v = effective(rules, p, key);
        if (v !== undefined) expect(v, `${p} · ${key}`).not.toMatch(GOOGLE_ANALYTICS);
      }
    }
  });

  it("[GA-GA4-02] las enforced de Plataforma y TV no mencionan Google Analytics y siguen siendo las únicas enforced", async () => {
    const { rules } = await load();
    const enforced = rules.filter((r) => r.headers.some((h) => h.key === ENF));
    expect(enforced.map((r) => r.source).sort()).toEqual(["/plataforma-mfa/:path*", "/plataforma/:path*", "/tv/:path*"]);
    for (const r of enforced) expect(r.headers.find((h) => h.key === ENF)!.value).not.toMatch(GOOGLE_ANALYTICS);
    // La enforced de Plataforma/TV convive con la Report-Only efectiva de su path: esa también es la global, sin Google.
    for (const p of ["/plataforma", "/plataforma-mfa/x", "/tv"]) expect(effective(rules, p, RO)).toBe(rules[0].headers.find((h) => h.key === RO)!.value);
  });
});

describe("[GA-GA4-03] la variante = la global + Google Analytics; la global no cambió", () => {
  it("[GA-GA4-03] la global no habilita Google Analytics", async () => {
    const { rules } = await load();
    const global = rules[0].headers.find((h) => h.key === RO)!.value;
    expect(global).not.toMatch(GOOGLE_ANALYTICS);
  });

  it("[GA-GA4-03] suma gtag a script-src y los colectores a connect-src e img-src; el resto idéntico a la global", async () => {
    const { rules } = await load();
    const global = rules[0].headers.find((h) => h.key === RO)!.value;
    const ga = effective(rules, "/precios", RO)!;
    expect(directive(ga, "script-src")).toEqual([...directive(global, "script-src"), ...GA4_SCRIPT]);
    for (const d of ["connect-src", "img-src"]) expect(directive(ga, d), d).toEqual([...directive(global, d), ...GA4_COLLECT]);
    const others = (csp: string) => csp.split("; ").filter((x) => !/^(script|connect|img)-src /.test(x));
    expect(others(ga)).toEqual(others(global));
    // Sin frames de Google (gtag no los necesita) ni orígenes repetidos.
    expect(directive(ga, "frame-src").join(" ")).not.toMatch(/google/);
    for (const d of ga.split("; ")) {
      const tokens = d.split(" ").slice(1);
      expect(new Set(tokens).size, d).toBe(tokens.length);
    }
    // El resto de los headers de seguridad de la global (Referrer, Permissions, X-Frame…) sigue llegando: la variante
    // solo pisa la Report-Only.
    const gaRule = rules.find((r) => r.source === "/precios")!;
    expect(gaRule.headers.map((h) => h.key)).toEqual([RO]);
  });
});

describe("[GA-GA4-04] NEXT_PUBLIC_GA_ID: vacía = apagado; un valor mal pegado frena el boot", () => {
  it("[GA-GA4-04] ausente o vacía → undefined; un id válido pasa (recortado)", () => {
    expect(parseEnv({}).NEXT_PUBLIC_GA_ID).toBeUndefined();
    expect(parseEnv({ NEXT_PUBLIC_GA_ID: "" }).NEXT_PUBLIC_GA_ID).toBeUndefined();
    expect(parseEnv({ NEXT_PUBLIC_GA_ID: "   " }).NEXT_PUBLIC_GA_ID).toBeUndefined();
    expect(parseEnv({ NEXT_PUBLIC_GA_ID: "G-AB12CD34EF" }).NEXT_PUBLIC_GA_ID).toBe("G-AB12CD34EF");
    expect(parseEnv({ NEXT_PUBLIC_GA_ID: " G-AB12CD34EF\n" }).NEXT_PUBLIC_GA_ID).toBe("G-AB12CD34EF");
  });

  it("[GA-GA4-04] formas inválidas (Universal Analytics, minúsculas, GTM, espacios, HTML) frenan el boot", () => {
    for (const bad of ["UA-12345-1", "g-ab12cd34ef", "GTM-ABC123", "G-", "G-AB 12", "G-AB12<script>", "AW-123456789"]) {
      expect(() => parseEnv({ NEXT_PUBLIC_GA_ID: bad }), bad).toThrow(/NEXT_PUBLIC_GA_ID/);
    }
  });

  it("[GA-GA4-04] gaMeasurementId(): null si está apagada o inválida, el id si es válida", () => {
    vi.stubEnv("NEXT_PUBLIC_GA_ID", undefined);
    expect(gaMeasurementId()).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_GA_ID", "");
    expect(gaMeasurementId()).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_GA_ID", "UA-12345-1");
    expect(gaMeasurementId()).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_GA_ID", " G-AB12CD34EF ");
    expect(gaMeasurementId()).toBe("G-AB12CD34EF");
  });
});
