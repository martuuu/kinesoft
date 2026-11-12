/**
 * [MB-0b] PWA instalable (C-MB5): manifest, íconos, matcher del middleware, headers de `/sw.js` y CSP.
 *
 * Por qué cada bloque:
 *   - Manifest: Chromium no ofrece instalar si `start_url` cae fuera de `scope`, si faltan los PNG de 192/512 o si
 *     `display` no es standalone; el nombre sale de `BRAND_NAME` para que el rename de marca sea una constante.
 *   - Matcher: con el matcher viejo `/sw.js`, el manifest y los íconos pasaban por el refresh de Supabase (con cookie
 *     salían `private, no-store`) y con `MAINTENANCE_MODE=on` se reescribían a la página de mantenimiento con 503 → el
 *     SW no se actualiza y la instalación falla. Se compila con el MISMO `getMiddlewareMatchers` que usa el build de
 *     Next (anti-false-green: no una regex copiada a mano).
 *   - Headers/CSP: `/sw.js` sin caché HTTP (un SW viejo pegado después de un deploy es el riesgo 1 del brief) y
 *     `worker-src`/`manifest-src` explícitos en las dos CSP para que un cambio futuro de `script-src` no rompa el SW.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getMiddlewareMatchers } from "next/dist/build/analysis/get-page-static-info";
import manifest from "@/app/manifest";
import { BRAND_NAME, BRAND_SHORT_NAME } from "@/lib/brand";
import { config as middlewareConfig } from "@/middleware";
import { GET as iconGET, generateStaticParams, dynamic as iconDynamic } from "@/app/icons/[name]/route";
import { GET as hubManifestGET, dynamic as hubManifestDynamic } from "@/app/(portal)/portal/manifest.webmanifest/route";
import {
  PORTAL_PWA_COLORS,
  buildClinicPortalManifest,
  buildHubPortalManifest,
  clinicPwaIconVersion,
  pwaShortName,
  type ClinicPwaBrand,
} from "@/lib/portal-pwa";
import { ALL_PALETTES } from "@/lib/brand-palettes";
import { clinicHome, clinicManifest, clinicPwaScope, hubHome, hubManifest, hubPwaScope } from "@/lib/portal-paths";

vi.mock("@sentry/nextjs/config", () => ({ withSentryConfig: (cfg: object) => cfg }));

type HeaderEntry = { key: string; value: string };
type Rule = { source: string; headers: HeaderEntry[] };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function rules(): Promise<Rule[]> {
  const mod = await import("../../next.config.mjs");
  const cfg = mod.default as { headers: () => Promise<Rule[]> };
  return cfg.headers();
}

function directive(csp: string, name: string): string[] {
  const d = csp.split("; ").find((x) => x.startsWith(`${name} `) || x === name);
  return d ? d.split(" ").slice(1) : [];
}

describe("[MB-0b] app/manifest.ts", () => {
  const m = manifest();

  it("nombre de la marca, standalone, es-AR", () => {
    expect(m.name).toBe(BRAND_NAME);
    expect(m.short_name).toBe(BRAND_SHORT_NAME);
    expect(m.short_name!.length).toBeLessThanOrEqual(12);
    expect(m.display).toBe("standalone");
    expect(m.lang).toBe("es-AR");
    expect(m.id).toBe("/");
  });

  it("start_url y los shortcuts caen dentro de scope", () => {
    const scope = m.scope!;
    expect(m.start_url).toBe("/dashboard");
    expect(m.start_url!.startsWith(scope)).toBe(true);
    for (const s of m.shortcuts ?? []) expect(s.url.startsWith(scope)).toBe(true);
  });

  // [CF-UI1 · H] `?v=2`: el PNG cambió de marca con la misma URL y quedaba el viejo cacheado (navegador y SW). La ruta
  // sirve por pathname, así que se compara sin la query.
  it("íconos 192 y 512 (any) + maskable 512, todos servidos por app/icons/[name] y versionados", async () => {
    const icons = m.icons ?? [];
    expect(icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ src: "/icons/icon-192.png?v=2", sizes: "192x192", purpose: "any" }),
        expect.objectContaining({ src: "/icons/icon-512.png?v=2", sizes: "512x512", purpose: "any" }),
        expect.objectContaining({ src: "/icons/maskable-512.png?v=2", sizes: "512x512", purpose: "maskable" }),
      ]),
    );
    const served = (await generateStaticParams()).map((p) => `/icons/${p.name}`);
    const all = [...icons, ...(m.shortcuts ?? []).flatMap((s) => s.icons ?? [])];
    for (const i of all) {
      expect(i.src).toMatch(/\?v=2$/);
      expect(served).toContain(i.src.split("?")[0]);
    }
  });

  it("colores como hex (un manifest no acepta degradés ni variables CSS)", () => {
    expect(m.background_color).toMatch(/^#[0-9A-F]{6}$/i);
    expect(m.theme_color).toBe("#1F4FBE");
  });
});

describe("[MB-0b] app/icons/[name]/route.tsx", () => {
  it("estático y con los tres nombres del manifest", async () => {
    expect(iconDynamic).toBe("force-static");
    expect((await generateStaticParams()).map((p) => p.name).sort()).toEqual([
      "icon-192.png",
      "icon-512.png",
      "maskable-512.png",
    ]);
  });

  it("nombre desconocido → 404", async () => {
    const res = await iconGET(new Request("http://localhost/icons/x.png"), { params: { name: "x.png" } });
    expect(res.status).toBe(404);
  });

  it("nombre conocido → PNG", async () => {
    const res = await iconGET(new Request("http://localhost/icons/icon-192.png"), { params: { name: "icon-192.png" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
  });
});

describe("[MB-0b] middleware.ts · matcher", () => {
  const [compiled] = getMiddlewareMatchers(middlewareConfig.matcher, {} as never);
  const re = new RegExp(compiled.regexp);

  it.each(["/sw.js", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/maskable-512.png", "/offline.html"])(
    "no pasa por el middleware: %s",
    (p) => {
      expect(re.test(p)).toBe(false);
    },
  );

  it.each(["/dashboard", "/c/x/booking", "/agenda", "/api/health", "/plataforma", "/"])("sí pasa: %s", (p) => {
    expect(re.test(p)).toBe(true);
  });

  // [TV-I] El manifest de la TV (app/(display)/tv/manifest) es estático y sin datos de nadie, igual que el de la PWA:
  // con MAINTENANCE_MODE=on pasaba por el middleware y salía 503 con la página de mantenimiento (el navegador de la TV
  // descarta el manifest). /tv en sí SÍ pasa: el mantenimiento tiene que cortar el feed.
  it("[TV-I] /tv/manifest no pasa por el middleware; /tv sí", () => {
    expect(re.test("/tv/manifest")).toBe(false);
    expect(re.test("/tv")).toBe(true);
  });

  it("los estáticos de Next y los favicons siguen afuera", () => {
    for (const p of ["/_next/static/chunks/a.js", "/_next/image", "/favicon.ico", "/icon.svg", "/apple-icon.png"]) {
      expect(re.test(p)).toBe(false);
    }
  });

  // [ZF1b] PV-Z (ZA B4): desde BR-a el ícono de iOS es `app/apple-icon.tsx`, que Next sirve en `/apple-icon` (el
  // `<link>` lleva `?<hash>`, que no es parte del pathname). El matcher excluía solo `apple-icon.png`: `/apple-icon`
  // pasaba por el middleware y con MAINTENANCE_MODE=on se reescribía a la página de mantenimiento con 503 (el iPhone
  // guardaba el acceso directo sin ícono); con sesión salía `private, no-store`. Variantes con id
  // (`generateImageMetadata` → `/apple-icon/<id>`) también afuera. Una ruta que solo EMPIEZA igual sigue pasando.
  it("[ZF1b] /apple-icon (BR-a, app/apple-icon.tsx) y sus variantes no pasan por el middleware", () => {
    for (const p of ["/apple-icon", "/apple-icon.png", "/apple-icon/0", "/apple-icon/small"]) {
      expect(re.test(p), p).toBe(false);
    }
    expect(re.test("/apple-iconos")).toBe(true);
  });
});

describe("[MB-0b] next.config.mjs · /sw.js y CSP", () => {
  it("/sw.js sin caché HTTP y como JavaScript; la global sigue en el índice 0", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    const r = await rules();
    expect(r[0].source).toBe("/(.*)");
    const sw = r.find((x) => x.source === "/sw.js");
    expect(sw?.headers).toEqual([
      { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
      { key: "Content-Type", value: "application/javascript; charset=utf-8" },
    ]);
  });

  it("worker-src y manifest-src 'self' en la Report-Only global y en la enforced de Plataforma", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    vi.stubEnv("NODE_ENV", "production");
    const r = await rules();
    const reportOnly = r[0].headers.find((h) => h.key === "Content-Security-Policy-Report-Only")!.value;
    const enforced = r.find((x) => x.source === "/plataforma/:path*")!.headers[0].value;
    for (const csp of [reportOnly, enforced]) {
      expect(directive(csp, "worker-src")).toEqual(["'self'"]);
      expect(directive(csp, "manifest-src")).toEqual(["'self'"]);
    }
  });
});

// [CF-UI1 · H] Faltaba `/favicon.ico` (404): algunos navegadores, los marcadores y el buscador lo piden aunque haya
// `app/icon.svg`. Lo genera `scripts/generate-favicon.tsx` desde `app/icon.svg`: ICO con PNG embebidos de 16/32/48 px.
describe("[CF-H1] app/favicon.ico", () => {
  const ico = readFileSync(join(process.cwd(), "app/favicon.ico"));

  it("ICO válido con 16, 32 y 48 px, cada uno un PNG RGBA del tamaño declarado", () => {
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    const n = ico.readUInt16LE(4);
    const sizes: number[] = [];
    for (let i = 0; i < n; i++) {
      const e = 6 + 16 * i;
      const declared = ico.readUInt8(e);
      expect(ico.readUInt8(e + 1)).toBe(declared);
      const len = ico.readUInt32LE(e + 8);
      const off = ico.readUInt32LE(e + 12);
      expect(off + len).toBeLessThanOrEqual(ico.length);
      const png = ico.subarray(off, off + len);
      expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      // IHDR: ancho y alto (big-endian) en 16..23, color type 6 = RGBA (esquinas transparentes).
      expect(png.readUInt32BE(16)).toBe(declared);
      expect(png.readUInt32BE(20)).toBe(declared);
      expect(png.readUInt8(25)).toBe(6);
      sizes.push(declared);
    }
    expect(sizes).toEqual([16, 32, 48]);
  });
});

// PP-PWA (§33 §5.1 «PWA por consultorio», D-PP-16, R2): manifests del portal. Por qué cada caso:
//   - `id` distinto por consultorio y distinto del staff: el SO identifica la app por `id`; si chocaran, instalar el
//     portal pisaría la app del staff (o la de otro consultorio).
//   - `start_url` DENTRO de `scope`: si no, el navegador descarta el scope y cae al directorio del start_url
//     (`/portal/c/` = todos los consultorios; en el hub, `/` = el del staff). Por eso el scope va sin barra final:
//     Next redirige `/portal/c/x/` → `/portal/c/x` y el inicio real es sin barra.
//   - Íconos: 192 y 512 `any` + maskable 512, servidos por la ruta del consultorio con `?v=` (cache de un año).
describe("[PP-PWA] manifest del consultorio (lib/portal-pwa.ts)", () => {
  const brand = (over: Partial<ClinicPwaBrand> = {}): ClinicPwaBrand => ({
    slug: "kine-movare",
    name: "Centro Kinésico Movare",
    palette: "mint",
    logoVersion: null,
    ...over,
  });

  it("[PP-PWA1] id = /portal/c/<slug>/ (clinicPwaScope), start_url = inicio del consultorio y dentro del scope", () => {
    const m = buildClinicPortalManifest(brand());
    expect(m.id).toBe("/portal/c/kine-movare/");
    expect(m.id).toBe(clinicPwaScope("kine-movare"));
    expect(m.start_url).toBe(clinicHome("kine-movare"));
    expect(m.scope).toBe("/portal/c/kine-movare");
    expect(m.start_url.startsWith(m.scope)).toBe(true);
    // Las páginas del consultorio (con barra) caen en el scope.
    expect("/portal/c/kine-movare/turnos".startsWith(m.scope)).toBe(true);
    expect(m.display).toBe("standalone");
    expect(m.lang).toBe("es-AR");
  });

  it("[PP-PWA2] id y scope distintos por consultorio y sin colisión con el staff (`/`) ni con el hub", () => {
    const a = buildClinicPortalManifest(brand({ slug: "uno" }));
    const b = buildClinicPortalManifest(brand({ slug: "dos" }));
    const hub = buildHubPortalManifest();
    const staff = manifest();
    const ids = [a.id, b.id, hub.id, staff.id];
    expect(new Set(ids).size).toBe(ids.length);
    expect(a.scope).not.toBe(b.scope);
    expect(a.scope).not.toBe(staff.scope);
    expect(a.scope.startsWith("/portal/c/")).toBe(true);
    // El manifest del staff no cambió (id/scope/start_url/name): lo fija también el bloque [MB-0b] de arriba.
    expect(staff).toMatchObject({ id: "/", scope: "/", start_url: "/dashboard", name: BRAND_NAME });
  });

  it("[PP-PWA3] nombre del consultorio; short_name ≤ 12 sin cortar si entra", () => {
    const m = buildClinicPortalManifest(brand());
    expect(m.name).toBe("Centro Kinésico Movare");
    expect([...m.short_name].length).toBeLessThanOrEqual(12);
    expect(m.short_name).toBe("Centro");
    expect(pwaShortName("TMP")).toBe("TMP");
    expect(pwaShortName("Osteopatíaintegralpalermo")).toBe("Osteopatíai…");
    expect([...pwaShortName("Osteopatíaintegralpalermo")].length).toBe(12);
  });

  it.each(ALL_PALETTES)("[PP-PWA4] colores hex de la paleta %s (theme = --sky-700)", (palette) => {
    const m = buildClinicPortalManifest(brand({ palette }));
    expect(m.theme_color).toBe(PORTAL_PWA_COLORS[palette].theme);
    expect(m.background_color).toBe(PORTAL_PWA_COLORS[palette].background);
    expect(m.theme_color).toMatch(/^#[0-9A-F]{6}$/);
    expect(m.background_color).toMatch(/^#[0-9A-F]{6}$/);
  });

  it("[PP-PWA4b] los hex de PORTAL_PWA_COLORS son los de app/globals.css (--sky-700 y el tono medio de --bg-app)", () => {
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    for (const p of ALL_PALETTES) {
      const block = p === "sky" ? css.slice(0, css.indexOf("[data-palette=")) : css.slice(css.indexOf(`[data-palette="${p}"]`));
      const end = block.indexOf("}");
      const body = block.slice(0, end).toLowerCase();
      expect(body, p).toContain(`--sky-700: ${PORTAL_PWA_COLORS[p].theme.toLowerCase()};`);
      expect(body, p).toContain(PORTAL_PWA_COLORS[p].background.toLowerCase());
    }
  });

  it("[PP-PWA5] íconos 192/512 any + maskable 512 por la ruta del consultorio, versionados", () => {
    const m = buildClinicPortalManifest(brand());
    const v = clinicPwaIconVersion(brand());
    expect(m.icons).toEqual([
      { src: `/portal/c/kine-movare/icons/icon-192.png?v=${v}`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `/portal/c/kine-movare/icons/icon-512.png?v=${v}`, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: `/portal/c/kine-movare/icons/maskable-512.png?v=${v}`, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ]);
  });

  it("[PP-PWA6] la versión de los íconos cambia con el logo, la paleta y las iniciales; no con el slug", () => {
    const base = clinicPwaIconVersion(brand());
    expect(clinicPwaIconVersion(brand({ logoVersion: "1730000000000" }))).not.toBe(base);
    expect(clinicPwaIconVersion(brand({ palette: "coral" }))).not.toBe(base);
    expect(clinicPwaIconVersion(brand({ name: "Otro Nombre" }))).not.toBe(base);
    expect(clinicPwaIconVersion(brand({ slug: "otro" }))).toBe(base);
    expect(base).toMatch(/^[0-9a-z]+$/);
  });

  it("[PP-PWA7] sin PHI: el manifest solo lleva slug, nombre, paleta y versión", () => {
    const json = JSON.stringify(buildClinicPortalManifest(brand()));
    expect(json).not.toMatch(/@|tenantId|logoKey|practice-assets/);
  });

  it("[PP-PWA8] las URLs del manifest coinciden con los builders de portal-paths (D-PP-16)", () => {
    expect(clinicManifest("kine-movare")).toBe("/portal/c/kine-movare/manifest.webmanifest");
    expect(hubManifest()).toBe("/portal/manifest.webmanifest");
  });
});

describe("[PP-PWA] manifest del hub (/portal/manifest.webmanifest)", () => {
  it("[PP-PWA9] marca de la plataforma, id /portal/, start_url /portal dentro del scope, íconos del staff", async () => {
    expect(hubManifestDynamic).toBe("force-static");
    const res = hubManifestGET();
    expect(res.headers.get("content-type")).toBe("application/manifest+json; charset=utf-8");
    const m = (await res.json()) as ReturnType<typeof buildHubPortalManifest>;
    expect(m).toEqual(buildHubPortalManifest());
    expect(m.id).toBe(hubPwaScope());
    expect(m.start_url).toBe(hubHome());
    expect(m.start_url.startsWith(m.scope)).toBe(true);
    expect(m.name).toContain(BRAND_NAME);
    expect([...m.short_name].length).toBeLessThanOrEqual(12);
    expect(m.theme_color).toBe("#1F4FBE");
    const served = (await generateStaticParams()).map((p) => `/icons/${p.name}`);
    expect(m.icons.map((i) => i.purpose).sort()).toEqual(["any", "any", "maskable"]);
    for (const i of m.icons) expect(served).toContain(i.src.split("?")[0]);
  });
});

describe("[PP-PWA] middleware.ts · matcher del portal", () => {
  const [compiled] = getMiddlewareMatchers(middlewareConfig.matcher, {} as never);
  const re = new RegExp(compiled.regexp);

  it.each([
    "/portal/manifest.webmanifest",
    "/portal/c/kine-movare/manifest.webmanifest",
    "/portal/c/kine-movare/icons/icon-192.png",
    "/portal/c/kine-movare/icons/maskable-512.png",
  ])("[PP-PWA10] no pasa por el middleware: %s", (p) => {
    expect(re.test(p)).toBe(false);
  });

  it.each([
    "/portal",
    "/portal/c/kine-movare",
    "/portal/c/kine-movare/turnos",
    "/portal/c/kine-movare/icons",
    "/portal/c/kine-movare/icons/a/b",
    "/portal/c/a/b/manifest.webmanifest",
    "/portal/manifest.webmanifest/x",
    "/portal/vincular",
  ])("[PP-PWA11] sí pasa (sesión y mantenimiento): %s", (p) => {
    expect(re.test(p)).toBe(true);
  });
});
