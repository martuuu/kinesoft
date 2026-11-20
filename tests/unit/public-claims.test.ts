/**
 * [VX2-c1] Guard de claims prohibidos en las superficies públicas (brief VX §3.4).
 *
 * Por qué: la landing vieja (`components/screens/landing-screen.tsx`, H-LAND) prometía cosas que la app no hace
 * (WhatsApp, Google Calendar, factura electrónica, AES-256, «+500 consultorios», testimonios) y el turnero prometió
 * «te mandamos un email» sin que saliera ninguno (PL-F1c). El copy público solo dice lo que tiene evidencia en el
 * código (§3.1-§3.3); este guard frena que vuelva un claim de la lista negra.
 *
 * Alcance (literal del brief): las entradas de C-F7 + `components/landing/**`, `components/auth/**`,
 * `components/screens/{login,signup,forgot,reset}-screen.tsx`, `components/booking/**`, `lib/portal-copy.ts`; se suma
 * `app/opengraph-image.tsx` (es copy público aunque C-F7 no la liste).
 *
 * Qué se mira: el código **sin comentarios** (los comentarios explican por qué un claim NO está, y nombrarlo ahí no es
 * prometerlo). Excepción: una línea con `// claim-ok: <archivo>:<línea>` (en la misma línea o en la anterior) que
 * apunte a la evidencia.
 *
 * Desvío del literal: `/\d+\s?%/` pelado da falsos positivos con estilos (`width: "100%"`); se busca el porcentaje
 * como claim (seguido de palabra: «30 % menos», «50% más rápido») o en texto JSX, no en valores de estilo.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = process.cwd();
const rel = (abs: string) => relative(ROOT, abs).split(sep).join("/");

const FORBIDDEN: { id: string; re: RegExp }[] = [
  { id: "whatsapp", re: /whatsapp/i },
  { id: "google calendar", re: /google calendar/i },
  { id: "afip / factura electrónica", re: /afip|factura electr/i },
  { id: "aes-256", re: /aes-?256/i },
  { id: "hipaa", re: /hipaa/i },
  { id: "sso", re: /\bsso\b/i },
  { id: "dictado", re: /dictado/i },
  { id: "servidores en argentina", re: /servidores en argentina/i },
  { id: "débito automático", re: /débito automático/i },
  { id: "testimonios", re: /testimoni/i },
  { id: "porcentaje", re: /\d+\s?%(?=\s+[A-Za-zÁÉÍÓÚáéíóúñ])|>[^<{]*\d+\s?%/ },
  { id: "+N consultorios", re: /\+\s?\d+\s+(consultorios|profesionales|pacientes)/i },
  { id: "pantalla de la sala", re: /pantalla de la sala/i },
  { id: "te mandamos un email", re: /te mandamos un (e-?mail|correo)/i },
  { id: "cancelás gratis", re: /cancelás gratis/i },
  { id: "matrícula", re: /matr[ií]cula/i },
  { id: "app móvil", re: /app (móvil|movil)|app store|play store/i },
  { id: "IA", re: /inteligencia artificial|\bIA\b/ },
  { id: "precio de ejemplo", re: /precio de ejemplo/i },
  // [CF-L] Decisión de Martin (30-oct, §28.1 punto 4): la EVA salió de toda la app (perfil, Seguimiento, check-in del
  // portal). La landing prometía «Seguimiento del dolor · La escala EVA de cada sesión, en una curva» y el portal
  // pedía «Dolor ahora». `EVA` va sin /i: con /i agarraría la clase CSS `s.eva` y palabras como «nueva» no (\b), pero
  // «Eva» (nombre propio) sí.
  { id: "EVA", re: /\bEVA\b/ },
  { id: "seguimiento del dolor", re: /(escala|seguimiento|evoluci[oó]n|curva)( de tu| del)? dolor|dolor ahora/i },
  // [ZF3] A2 (CF-ZB): Diagnóstico quedó «Próximamente» en la app y las evaluaciones (EVA) salieron en CF. La landing
  // ofrecía «Diagnóstico específico» y /precios el bullet «Diagnóstico y evaluaciones». Vuelven con su evidencia
  // (`// claim-ok:`) cuando existan.
  { id: "diagnóstico específico", re: /diagn[oó]stico espec[ií]fico/i },
  { id: "evaluaciones", re: /\bevaluaciones\b/i },
];

/**
 * Coincidencias que NO son claims, en archivos que esta sesión no puede tocar (dueño único). Cada una con su
 * evidencia; el dueño puede pasarlas a `// claim-ok:` en el archivo y borrarlas de acá.
 */
const LEGIT: { file: string; id: string; why: string }[] = [
  // VX2-d2: el WhatsApp DEL CONSULTORIO de `booking-unavailable.tsx` pasó a `// claim-ok: prisma/schema.prisma:58`.
  // PV INT-c: las dos filas de los legales (WhatsApp como encargado, cookie y cláusula de WA, M15) pasaron a
  // `// claim-ok:` en `components/legal/privacidad-content.tsx` y `terminos-content.tsx`.
];

/**
 * Claims reales que quedan para la sesión dueña (ratchet: el test exige que sigan ahí, así cuando se arreglan hay que
 * sacarlos de la lista y nadie suma uno nuevo).
 */
const PENDING: { file: string; id: string; owner: string }[] = [
  // VX2-d1 sacó «100% seguro» + «Tu información clínica está cifrada» del turnero (handoff 12): no queda ninguno.
];

const EXTS = [".ts", ".tsx"];

function walk(dir: string, out: string[] = []): string[] {
  const abs = join(ROOT, dir);
  if (!existsSync(abs)) return out;
  if (statSync(abs).isFile()) {
    out.push(abs);
    return out;
  }
  for (const name of readdirSync(abs)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(abs, name);
    if (statSync(p).isDirectory()) walk(rel(p), out);
    else if (EXTS.some((e) => name.endsWith(e)) && !name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

const C_F7_DIRS = [
  "app/(auth)/",
  "app/(booking)/",
  "app/(portal)/",
  "app/invite/",
  "app/sin-acceso/",
  "app/suspendido/",
  "app/cuenta-desactivada/",
  "app/mantenimiento/",
  "app/verificar-acceso/",
  "app/elegir-consultorio/",
  "app/(directory)/",
  // PV (§27): LG-P (`/terminos`, `/privacidad`) y TK-U2 (`/contacto`) son copy público.
  "app/(legal)/",
  "app/contacto/",
  // CF3 (SD-R, §30 D-CF3-9/10): sede digital `/<slug>` (la crea SD-U en W4). Muestra la matrícula de los
  // profesionales (D-CF3-9): esa línea va con `// claim-ok: <evidencia>`, como el WhatsApp del consultorio.
  "app/(sede)/",
  // GA (WEB-0 A, plan «GA» §5.2): el sitio de la marca y la ayuda (los crean WEB-0 B y el bloque AYU). «Sin cifras ni
  // testimonios inventados»: lo que prometan va con su `// claim-ok: <evidencia>`.
  "app/(marketing)/",
  "app/(ayuda)/",
];

/** ¿Es copy público este archivo de `app/`? (C-F7 + `opengraph-image`). Exportado para el test de sanidad de la sede. */
export function isPublicAppCopy(f: string): boolean {
  return (
    C_F7_DIRS.some((d) => f.startsWith(d)) ||
    (f.startsWith("app/auth/") && /\/page\.tsx$/.test(f)) ||
    ["app/page.tsx", "app/not-found.tsx", "app/global-error.tsx", "app/opengraph-image.tsx"].includes(f)
  );
}

/** C-F7 (literal) + los extras de §3.4. */
export function publicCopyFiles(): string[] {
  const appAll = walk("app").map(rel);
  const fromApp = appAll.filter(isPublicAppCopy);
  const extras = [
    ...walk("components/landing"),
    ...walk("components/auth"),
    ...walk("components/booking"),
    ...walk("components/directory"),
    ...walk("components/legal"),
    ...walk("components/contact"),
    // CF3 (SD-R): componentes de la sede digital (SD-U, W4).
    ...walk("components/sede"),
    // GA (WEB-0 A): base de la landing, escenas de producto (llevan copy del producto con datos ficticios) y ayuda.
    ...walk("components/marketing"),
    ...walk("components/scenes"),
    ...walk("components/ayuda"),
    ...["login", "signup", "forgot", "reset"].flatMap((n) => walk(`components/screens/${n}-screen.tsx`)),
    ...walk("lib/portal-copy.ts"),
    // GA SEO-K: el registro de rutas públicas y las palabras clave son copy público (títulos, descripciones, búsquedas).
    ...walk("lib/marketing"),
    ...walk("lib/seo"),
    // [ZF3] A2: los bullets de las tarjetas de precio (landing y /precios) salen de acá, no de components/landing.
    ...walk("lib/saas-plans-public.ts"),
    // PP (H-KMAIL-3): los mails al PACIENTE son copy público (lo lee alguien que no es cliente del SaaS).
    ...walk("lib/email/templates-bookings.ts"),
  ].map(rel);
  return [...new Set([...fromApp, ...extras])].sort();
}

/**
 * Saca comentarios conservando las líneas (para reportar archivo:línea). `//` solo cuenta como comentario si no viene
 * después de `:` (así `https://…` dentro de un string queda).
 */
export function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .split("\n")
    .map((l) => l.replace(/(^|[^:])\/\/.*$/, "$1"))
    .join("\n");
}

const CLAIM_OK = /\/\/\s*claim-ok:\s*\S+:\d+/;

export function findClaims(file: string, src: string): string[] {
  const raw = src.split("\n");
  const code = stripComments(src).split("\n");
  const hits: string[] = [];
  code.forEach((line, i) => {
    for (const f of FORBIDDEN) {
      if (!f.re.test(line)) continue;
      if (CLAIM_OK.test(raw[i]) || (i > 0 && CLAIM_OK.test(raw[i - 1]))) continue;
      hits.push(`${file}:${i + 1} [${f.id}] ${raw[i].trim().slice(0, 140)}`);
    }
  });
  return hits;
}

describe("[VX2-c1] claims prohibidos en superficies públicas (§3.4)", () => {
  const files = publicCopyFiles();

  it("el alcance no está vacío y cubre la landing (sin falso verde)", () => {
    expect(files).toContain("app/page.tsx");
    expect(files.some((f) => f.startsWith("components/landing/"))).toBe(true);
    // INT-5 (GA corrida 5): la home y las páginas del sitio de la marca viven en `components/marketing/**`.
    for (const d of ["home", "pricing", "features", "segments", "security"])
      expect(files.some((f) => f.startsWith(`components/marketing/${d}/`)), d).toBe(true);
    expect(files.some((f) => f.startsWith("app/(auth)/"))).toBe(true);
    expect(files.some((f) => f.startsWith("components/booking/"))).toBe(true);
    expect(files.length).toBeGreaterThan(20);
  });

  // [CF3-SDR] `app/(sede)/` y `components/sede/` los crea SD-U (W4): `walk` tolera que no existan, pero el guard no
  // puede pasar en vacío cuando existan.
  it("[CF3-SDR] la sede entra al alcance, exista o no todavía", () => {
    for (const f of ["app/(sede)/[slug]/page.tsx", "app/(sede)/[slug]/opengraph-image.tsx"]) expect(isPublicAppCopy(f), f).toBe(true);
    expect(isPublicAppCopy("app/(app)/sala/page.tsx")).toBe(false);
    for (const d of ["app/(sede)", "components/sede"])
      for (const f of walk(d).map(rel)) expect(files, f).toContain(f);
  });

  // [GA-WEB-0A-4] Plan «GA» §5.2: el sitio de la marca (`app/(marketing)/`), la ayuda (`app/(ayuda)/`) y sus componentes
  // (`components/marketing`, `components/scenes`, `components/ayuda`) son copy público. Los crean WEB-0 B/D y las olas
  // siguientes: `walk` tolera que no existan, pero el guard no puede pasar en vacío cuando existan.
  it("[GA-WEB-0A-4] el sitio de la marca y la ayuda entran al alcance, existan o no todavía", () => {
    for (const f of [
      "app/(marketing)/precios/page.tsx",
      "app/(marketing)/opengraph-image.tsx",
      "app/(ayuda)/ayuda/[area]/[slug]/page.tsx",
    ])
      expect(isPublicAppCopy(f), f).toBe(true);
    expect(isPublicAppCopy("app/(marketing-x)/a.tsx")).toBe(false);
    for (const d of ["app/(marketing)", "app/(ayuda)", "components/marketing", "components/scenes", "components/ayuda"])
      for (const f of walk(d).map(rel)) expect(files, f).toContain(f);
  });

  const allHits = () => files.flatMap((f) => findClaims(f, readFileSync(join(ROOT, f), "utf8")));
  const matches = (h: string, e: { file: string; id: string }) => h.startsWith(`${e.file}:`) && h.includes(`[${e.id}]`);

  it("ningún archivo público promete lo que no existe", () => {
    const hits = allHits().filter((h) => !LEGIT.some((e) => matches(h, e)) && !PENDING.some((e) => matches(h, e)));
    expect(hits, hits.join("\n")).toEqual([]);
  });

  it("los pendientes con dueño siguen ahí (si se arreglaron, sacalos de PENDING)", () => {
    const hits = allHits();
    for (const p of PENDING) expect(hits.some((h) => matches(h, p)), `${p.file} [${p.id}] (${p.owner})`).toBe(true);
  });

  it("[VX-Z] la landing no promete cobrar turnos con Mercado Pago (el cobro entra a la cuenta de la plataforma)", () => {
    // Solo landing: el turnero (`components/booking/**`) sí muestra MP al paciente, que es quien paga.
    // INT-5 (GA corrida 5): la landing ya no es solo `components/landing/**` (quedan el contacto y la FAQ); la home,
    // /precios, /funcionalidades, /para/* y /seguridad salen de `components/marketing/**` (home, pricing, features,
    // segments, security, el shell). Ahí los cobros online se nombran SOLO con el flag (`onlinePayments`, de
    // `mpConnectMode()`), y cada «Mercado Pago» lleva su `claim-ok` con la evidencia.
    const MARKETING_DIRS = ["home", "pricing", "features", "segments", "security"].map((d) => `components/marketing/${d}/`);
    const landing = files.filter(
      (f) => f.startsWith("components/landing/") || f.startsWith("components/marketing/") || f === "app/page.tsx",
    );
    for (const d of MARKETING_DIRS) expect(landing.some((f) => f.startsWith(d)), d).toBe(true);
    expect(landing.length).toBeGreaterThan(30);
    // INT (T6): con `SAAS_BILLING_MODE=mp` la FAQ «¿Cómo pago?» nombra Mercado Pago para la SUSCRIPCIÓN del consultorio
    // (no el turnero). Se acepta solo con `// claim-ok: <archivo>:<línea>` en esa línea o la anterior, como el guard de
    // arriba: otro «Mercado Pago» en la landing sigue en rojo.
    const hits = landing.flatMap((f) => {
      const raw = readFileSync(join(ROOT, f), "utf8");
      const rawLines = raw.split("\n");
      return stripComments(raw)
        .split("\n")
        .flatMap((l, i) =>
          /mercado\s*pago/i.test(l) && !CLAIM_OK.test(rawLines[i]) && !(i > 0 && CLAIM_OK.test(rawLines[i - 1]))
            ? [`${f}:${i + 1} ${l.trim()}`]
            : [],
        );
    });
    expect(hits, hits.join("\n")).toEqual([]);
  });

  it("el detector agarra lo que dice (sin falso verde)", () => {
    const bad = [
      `<p>Recordatorios por WhatsApp</p>`,
      `const t = "Más de +500 consultorios";`,
      `<li>Sincroniza con Google Calendar</li>`,
      `<p>Ahorrá 30% de tiempo</p>`,
      `<span>30 % menos ausencias</span>`,
      `<p>Te mandamos un email con el turno</p>`,
      `<label>Matrícula</label>`,
      `<p>Diagnóstico con IA</p>`,
      `<p>Débito automático de Mercado Pago</p>`,
      `<strong>Escala EVA</strong>`,
      `title: "Seguimiento del dolor",`,
      `<p>Tu profesional ve la evolución de tu dolor</p>`,
      `painLabel: "Dolor ahora",`,
      `title: "Diagnóstico específico",`,
      `{ modules: ["diagnostico", "evaluaciones"], text: "Diagnóstico y evaluaciones" },`,
      `<li>Evaluaciones de cada sesión</li>`,
    ];
    for (const b of bad) expect(findClaims("x.tsx", b), b).not.toEqual([]);
  });

  it("no cuenta comentarios, estilos ni URLs, y respeta claim-ok con evidencia", () => {
    const ok = [
      `// Sin «pantalla de la sala»: realtime off (D-VX26)`,
      `/* la landing vieja prometía WhatsApp */`,
      `{/* sin testimonios */}`,
      `<div style={{ width: "100%" }} />`,
      `const u = "https://example.com"; // sin débito automático`,
      `<p>Hablá por WhatsApp</p> // claim-ok: lib/whatsapp.ts:12`,
    ];
    for (const o of ok) expect(findClaims("x.tsx", o), o).toEqual([]);
    // claim-ok sin archivo:línea no alcanza
    expect(findClaims("x.tsx", `<p>WhatsApp</p> // claim-ok: confiá`)).not.toEqual([]);
  });
});
