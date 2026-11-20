/**
 * [GA-WEB2-SEG<n>] WEB-2 «Para y Seguridad» (plan «GA» §5.2 y §5.7): las páginas `/para/<tipo>` y `/seguridad`.
 *
 * Por qué existe: son copy público sobre qué hace el producto y cómo cuida los datos. Los dos riesgos son los de la
 * landing vieja (H-LAND): prometer lo que no existe y repetir el mismo texto en varias URLs. El test fija:
 *   - que los cinco segmentos tienen su contenido propio (intro, plan, bloques que ENLAZAN a los módulos, preguntas)
 *     y que el plan recomendado es el del registro;
 *   - que kinesiología y osteopatía dicen de los planes lo que dice la matriz de módulos (`lib/tenant-modules.ts`);
 *   - que no hay párrafos repetidos entre segmentos ni con `lib/marketing/modulos.ts` (lo escribe la sesión de
 *     Funcionalidades en paralelo: si todavía no está, esa mitad no corre y lo dice);
 *   - que `/seguridad` no afirma nada fuera de la Política de privacidad y los docs: sin certificaciones, sin
 *     adjetivos sobre el cifrado y sin detalles internos del aislamiento;
 *   - los contratos de superficie pública que no cubre otro guard: estáticas, `noindex` todavía, CTA y medición.
 *
 * Cómo se mira: el contenido por sus datos, la página real con `renderToStaticMarkup` (entorno node, como los render
 * tests) y los archivos fuente por texto (los CSS Modules llegan a vitest como un mapa de nombres).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import ParaTipoPage, {
  dynamic as paraDynamic,
  dynamicParams as paraDynamicParams,
  generateMetadata as paraMetadata,
  generateStaticParams as paraStaticParams,
} from "@/app/(marketing)/para/[tipo]/page";
import SeguridadPage, { dynamic as seguridadDynamic, metadata as seguridadMetadata } from "@/app/(marketing)/seguridad/page";
import { SUBPROCESSORS } from "@/components/legal/privacidad-content";
import { patternBody } from "@/components/marketing/kit/patterns";
import { resolveScenes } from "@/components/marketing/segments/scene-slot";
import { SegmentPage } from "@/components/marketing/segments/segment-page";
import {
  SECURITY_GROUPS,
  SECURITY_HERO,
  SECURITY_PROVIDERS,
  securityParagraphs,
} from "@/components/marketing/security/content";
import { SecurityPage } from "@/components/marketing/security/security-page";
import { SIGNUP_CTA } from "@/components/marketing/site-header";
import { GA_CTAS, GA_EVENT_SPEC, GA_TOKEN_RE } from "@/lib/analytics/events";
import { BRAND_NAME } from "@/lib/brand";
import {
  MODULE_SLUGS,
  SEGMENT_SLUGS,
  marketingRoute,
  modulePath,
  segmentPath,
  type SegmentSlug,
} from "@/lib/marketing/routes";
import {
  LADDER_KICKER,
  allSegmentContent,
  recommendedPlanOf,
  segmentContent,
  segmentParagraphs,
} from "@/lib/marketing/segmentos";
import { NO_MODULE_OVERRIDES, SAAS_PLAN_LABEL, VERTICAL_LABEL, modulesFor } from "@/lib/tenant-modules";
import { findClaims, stripComments } from "./public-claims.test";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/** Archivos de esta sesión (código y estilos). */
// INT-5 (WEB-Z): los patrones pasaron de `segments/` al kit común (`components/marketing/kit/`), que también se cuida acá.
const DIRS = ["components/marketing/segments", "components/marketing/security", "components/marketing/kit"];
const OWN_TS = [
  "lib/marketing/segmentos.ts",
  "app/(marketing)/para/[tipo]/page.tsx",
  "app/(marketing)/seguridad/page.tsx",
  ...DIRS.flatMap((d) => readdirSync(join(ROOT, d)).filter((f) => /\.tsx?$/.test(f)).map((f) => `${d}/${f}`)),
];
const OWN_CSS = DIRS.flatMap((d) => readdirSync(join(ROOT, d)).filter((f) => f.endsWith(".css")).map((f) => `${d}/${f}`));

const stripCss = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "");
const decode = (s: string) =>
  s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** El texto que se lee de un HTML, sin las escenas (son ilustración: `aria-hidden` e `inert`) ni los SVG. */
const visibleText = (html: string) =>
  decode(
    html
      .replace(/<svg[\s\S]*?<\/svg>/g, " ")
      .replace(/<script[\s\S]*?<\/script>/g, " ")
      .replace(/<[^>]+>/g, " ")
  ).replace(/\s+/g, " ");
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

const segmentHtml = (slug: SegmentSlug) => renderToStaticMarkup(createElement(SegmentPage, { slug }));
const securityHtml = () => renderToStaticMarkup(createElement(SecurityPage));

/** Atributos `data-ga-*` de cada elemento que dispara un evento por clic. */
function gaClicks(html: string): Record<string, string>[] {
  return [...html.matchAll(/<[a-z]+\b[^>]*\bdata-ga-event="[^"]*"[^>]*>/g)].map((m) =>
    Object.fromEntries([...m[0].matchAll(/\b(data-ga-[a-z-]+|href)="([^"]*)"/g)].map((a) => [a[1], a[2]]))
  );
}

describe("[GA-WEB2-SEG] contenido de /para/<tipo>", () => {
  const all = allSegmentContent();

  it("[GA-WEB2-SEG1] los cinco segmentos del registro tienen intro, plan, cuatro bloques con links a módulos y preguntas propias", () => {
    expect(all.map((c) => c.slug)).toEqual([...SEGMENT_SLUGS]);
    for (const c of all) {
      expect(c.kicker.length, c.slug).toBeGreaterThan(8);
      expect(c.headline, c.slug).toHaveLength(3);
      for (const line of c.headline) expect(line.trim().length, `${c.slug}: ${line}`).toBeGreaterThan(5);
      expect(c.lead.length, c.slug).toBeGreaterThan(90);
      expect(c.planTitle.length, c.slug).toBeGreaterThan(8);
      expect(c.planText.length, c.slug).toBeGreaterThan(60);

      expect(c.blocks, c.slug).toHaveLength(4);
      for (const b of c.blocks) {
        expect(b.title.length, `${c.slug}: ${b.title}`).toBeGreaterThan(8);
        expect(b.text.length, `${c.slug}: ${b.title}`).toBeGreaterThan(50);
        // El bloque resume y enlaza: sin módulo al que mandar, sería una descripción suelta.
        expect(b.modules.length, `${c.slug}: ${b.title}`).toBeGreaterThan(0);
        for (const m of b.modules) expect(MODULE_SLUGS, `${c.slug}: ${m}`).toContain(m);
        expect(new Set(b.modules).size).toBe(b.modules.length);
      }
      // Entre los cuatro bloques la página manda a tres módulos distintos o más.
      expect(new Set(c.blocks.flatMap((b) => b.modules)).size, c.slug).toBeGreaterThanOrEqual(c.slug === "clinicas" ? 4 : 3);

      expect(c.ladder.map((s) => s.plan), c.slug).toEqual(["INDIVIDUAL", "CONSULTORIO", "CLINICA"]);

      expect(c.faqs.length, c.slug).toBeGreaterThanOrEqual(3);
      for (const f of c.faqs) {
        // El id va a GA4 (`faq_open.question`): un token, nunca el texto de la pregunta.
        expect(f.id, `${c.slug}: ${f.q}`).toMatch(GA_TOKEN_RE);
        expect(f.q.startsWith("¿") && f.q.endsWith("?"), f.q).toBe(true);
        expect(f.a.length, f.q).toBeGreaterThan(30);
      }
      expect(new Set(c.faqs.map((f) => f.id)).size).toBe(c.faqs.length);

      expect(c.related.length, c.slug).toBeGreaterThanOrEqual(2);
      expect(c.related, c.slug).not.toContain(c.slug);
      for (const r of c.related) expect(SEGMENT_SLUGS).toContain(r);
    }
    // Lo que identifica a cada página no se comparte: rótulo, titular, bajada, título de cada bloque y cada pregunta.
    const uniq = (list: string[], what: string) => expect(new Set(list.map(norm)).size, what).toBe(list.length);
    uniq(all.map((c) => c.kicker), "kicker");
    uniq(all.map((c) => c.headline.join(" ")), "titular");
    uniq(all.map((c) => c.lead), "bajada");
    uniq(all.flatMap((c) => c.blocks.map((b) => b.title)), "títulos de bloque");
    uniq(all.flatMap((c) => c.faqs.map((f) => f.q)), "preguntas");
    uniq(all.flatMap((c) => c.faqs.map((f) => f.id)), "ids de preguntas");
  });

  it("[GA-WEB2-SEG2] el plan recomendado es el del registro y es el único escalón marcado", () => {
    expect(recommendedPlanOf("profesionales-independientes")).toBe("INDIVIDUAL");
    expect(recommendedPlanOf("consultorios")).toBe("CONSULTORIO");
    expect(recommendedPlanOf("clinicas")).toBe("CLINICA");
    // Disciplinas, no tamaños: el plan depende de cuántos atienden.
    expect(recommendedPlanOf("kinesiologia")).toBeNull();
    expect(recommendedPlanOf("osteopatia")).toBeNull();

    for (const c of all) {
      const plan = recommendedPlanOf(c.slug);
      expect(plan ?? null, c.slug).toBe(marketingRoute(segmentPath(c.slug)).recommendedPlan ?? null);
      const html = segmentHtml(c.slug);
      const marks = html.split(">Recomendado<").length - 1;
      expect(marks, c.slug).toBe(plan ? 1 : 0);
      if (plan) {
        expect(c.planTitle, c.slug).toContain(SAAS_PLAN_LABEL[plan]);
        // «Recomendado» va en el mismo escalón que el rótulo de ese plan.
        const step = html.match(new RegExp(`<li[^>]*>(?:(?!</li>)[\\s\\S])*>Recomendado<(?:(?!</li>)[\\s\\S])*</li>`))?.[0] ?? "";
        expect(decode(step), c.slug).toContain(LADDER_KICKER[plan]);
        expect(visibleText(html)).toContain("Plan recomendado");
      } else {
        expect(visibleText(html)).not.toContain("Plan recomendado");
      }
    }
  });

  it("[GA-WEB2-SEG3] kinesiología y osteopatía dicen de los planes lo que dice la matriz de módulos (D-GA-16)", () => {
    const mods = (vertical: "GENERAL" | "KINESIOLOGY", plan: "INDIVIDUAL" | "CONSULTORIO" | "CLINICA") =>
      modulesFor({ vertical, plan, publicBookingEnabled: false, ...NO_MODULE_OVERRIDES });

    // Lo que el copy afirma, contra la matriz real.
    for (const m of ["planes", "sesiones", "ejercicios"] as const) {
      expect(mods("KINESIOLOGY", "INDIVIDUAL").has(m), m).toBe(true);
      expect(mods("GENERAL", "CLINICA").has(m), m).toBe(false);
    }
    for (const m of ["plantillas", "favoritos", "ejerciciosGlobales"] as const) {
      expect(mods("KINESIOLOGY", "INDIVIDUAL").has(m), m).toBe(false);
      expect(mods("KINESIOLOGY", "CONSULTORIO").has(m), m).toBe(true);
      expect(mods("GENERAL", "CONSULTORIO").has(m), m).toBe(false);
    }
    for (const v of ["GENERAL", "KINESIOLOGY"] as const) {
      expect(mods(v, "INDIVIDUAL").has("salas")).toBe(false);
      expect(mods(v, "CONSULTORIO").has("salas")).toBe(true);
      expect(mods(v, "CONSULTORIO").has("salaEspera")).toBe(false);
      expect(mods(v, "CLINICA").has("salaEspera")).toBe(true);
      for (const m of ["agenda", "pacientes", "facturacion", "obrasSociales", "evoluciones", "reportes"] as const) {
        expect(mods(v, "INDIVIDUAL").has(m), m).toBe(true);
      }
    }

    const kine = segmentContent("kinesiologia");
    const osteo = segmentContent("osteopatia");
    const prose = (c: typeof kine) => norm([c.lead, c.planText, ...c.blocks.map((b) => `${b.title} ${b.text}`), ...c.ladder.map((s) => `${s.title} ${s.text}`), ...c.faqs.map((f) => `${f.q} ${f.a}`)].join(" "));

    // Las dos nombran el tipo de consultorio que comparten, con el rótulo del producto.
    for (const c of [kine, osteo]) expect(prose(c), c.slug).toContain(norm(VERTICAL_LABEL.KINESIOLOGY));

    // Kinesiología cuenta lo que suma Consultorio en esa vertical, y lo ata a ese plan.
    const consultorioStep = kine.ladder[1];
    expect(norm(`${consultorioStep.title} ${consultorioStep.text}`)).toMatch(/plantillas/);
    expect(norm(consultorioStep.text)).toMatch(/favoritos/);
    expect(norm(consultorioStep.text)).toMatch(/catálogo/);
    const upsell = kine.blocks.find((b) => /plantilla/i.test(b.title));
    expect(upsell, "bloque de plantillas, favoritos y catálogo").toBeDefined();
    expect(upsell!.text).toContain(SAAS_PLAN_LABEL.CONSULTORIO);
    // Lo de todos los planes no se presenta como de Consultorio.
    expect(norm(kine.ladder[0].text)).toMatch(/planes de tratamiento/);
    expect(norm(kine.ladder[0].text)).toMatch(/ejercicios/);

    // Osteopatía se apoya en lo suyo: terapia manual y la ficha de la sesión.
    expect(norm(osteo.headline.join(" "))).toMatch(/terapia manual/);
    expect(osteo.blocks.some((b) => /terapia manual/i.test(b.title))).toBe(true);
    expect(osteo.blocks.some((b) => /ficha/i.test(b.title))).toBe(true);
    expect(norm(osteo.ladder[0].text)).toMatch(/terapia manual/);

    // Y no son la misma página con otro título: no comparten titular, bajada, bloques ni preguntas.
    expect(kine.headline).not.toEqual(osteo.headline);
    expect(kine.lead).not.toBe(osteo.lead);
    const titles = (c: typeof kine) => c.blocks.map((b) => norm(b.title));
    expect(titles(kine).filter((t) => titles(osteo).includes(t))).toEqual([]);
    const texts = (c: typeof kine) => c.blocks.map((b) => norm(b.text));
    expect(texts(kine).filter((t) => texts(osteo).includes(t))).toEqual([]);
    // El plan de Clínica es el mismo en las dos verticales: ese escalón sí se comparte, a propósito.
    expect(kine.ladder[2]).toEqual(osteo.ladder[2]);
  });

  it("[GA-WEB2-SEG4] sin párrafos repetidos entre segmentos ni con la descripción de los módulos", () => {
    const paragraphs = all.flatMap((c) => segmentParagraphs(c).map((p) => ({ slug: c.slug, p: norm(p) })));
    expect(paragraphs.length).toBeGreaterThan(40);
    // Entre segmentos: ningún párrafo igual, y ninguna oración larga compartida.
    const seen = new Map<string, string>();
    for (const { slug, p } of paragraphs) {
      expect(seen.get(p), `párrafo repetido en ${slug} y ${seen.get(p)}: ${p}`).toBeUndefined();
      seen.set(p, slug);
    }
    const sentences = paragraphs.flatMap(({ slug, p }) =>
      p.split(/(?<=[.?!])\s+/).filter((s) => s.length >= 70).map((s) => ({ slug, s }))
    );
    const seenSentence = new Map<string, string>();
    for (const { slug, s } of sentences) {
      const other = seenSentence.get(s);
      expect(other === undefined || other === slug, `oración repetida en ${slug} y ${other}: ${s}`).toBe(true);
      seenSentence.set(s, slug);
    }

    // Con el registro: el bloque no copia la meta descripción del módulo al que enlaza ni la del propio segmento.
    const registry = [...MODULE_SLUGS.map((m) => marketingRoute(modulePath(m)).description), ...SEGMENT_SLUGS.map((s) => marketingRoute(segmentPath(s)).description)].map(norm);
    for (const { slug, p } of paragraphs) for (const d of registry) expect(p.includes(d) || d.includes(p), `${slug}: ${p}`).toBe(false);

    // Con `lib/marketing/modulos.ts` (descripción larga de cada módulo, sesión de Funcionalidades). Se lee como texto:
    // así no depende de la forma de sus exports. Si todavía no existe, esta mitad no corre.
    const MODULOS = "lib/marketing/modulos.ts";
    if (!existsSync(join(ROOT, MODULOS))) {
      console.info(`[GA-WEB2-SEG4] ${MODULOS} todavía no existe: se comparó solo entre segmentos y con el registro.`);
      return;
    }
    const modulos = norm(stripComments(read(MODULOS)));
    for (const { slug, p } of paragraphs) expect(modulos.includes(p), `${slug} copia un párrafo de ${MODULOS}: ${p}`).toBe(false);
    for (const { slug, s } of sentences) expect(modulos.includes(s), `${slug} copia una oración de ${MODULOS}: ${s}`).toBe(false);
  });

  it("[GA-WEB2-SEG5] la página: un h1, links a cada módulo, CTA «Creá tu cuenta», preguntas y medición por la lista cerrada", () => {
    expect(SIGNUP_CTA).toMatchObject({ href: "/signup", label: "Creá tu cuenta" });
    for (const c of all) {
      const html = segmentHtml(c.slug);
      const text = visibleText(html);
      expect(html.match(/<h1\b/g) ?? [], c.slug).toHaveLength(1);
      for (const line of c.headline) expect(text, c.slug).toContain(line);
      expect(text, c.slug).toContain(c.lead);
      for (const b of c.blocks) expect(text, c.slug).toContain(b.text);
      c.faqs.forEach((f, i) => {
        expect(text, c.slug).toContain(f.q);
        expect(text, c.slug).toContain(f.a);
        // [GA-5-ZF B1] La primera abre desplegada y no se mide (un `<details open>` dispara `toggle` al montarse).
        if (i === 0) expect(html, c.slug).not.toContain(`data-ga-faq="${f.id}"`);
        else expect(html, c.slug).toContain(`data-ga-faq="${f.id}"`);
      });

      const clicks = gaClicks(html);
      // Cada módulo que un bloque nombra tiene su link, con `feature_view`.
      for (const b of c.blocks) {
        for (const m of b.modules) {
          const link = clicks.find((a) => a["data-ga-event"] === "feature_view" && a["data-ga-feature"] === m && a.href === modulePath(m));
          expect(link, `${c.slug}: link a ${m}`).toBeDefined();
        }
      }
      // Cada segmento relacionado, con `segment_view`.
      for (const r of c.related) {
        const link = clicks.find((a) => a["data-ga-event"] === "segment_view" && a["data-ga-segment"] === r && a.href === segmentPath(r));
        expect(link, `${c.slug}: link a ${r}`).toBeDefined();
      }
      // CTA: arriba y en el cierre, «Creá tu cuenta» → /signup y «Ver precios» → /precios.
      for (const location of ["hero", "cierre"]) {
        expect(clicks.some((a) => a["data-ga-cta"] === "probar_gratis" && a["data-ga-location"] === location && a.href === "/signup"), `${c.slug}: ${location}`).toBe(true);
        expect(clicks.some((a) => a["data-ga-cta"] === "ver_precios" && a["data-ga-location"] === location && a.href === "/precios"), `${c.slug}: ${location}`).toBe(true);
      }
      expect(text.split(SIGNUP_CTA.label).length - 1, c.slug).toBe(2);
      // Sin prometer días de prueba hasta BIL (brief de la corrida 5).
      expect(text, c.slug).not.toMatch(/\d+\s+días|gratis|sin cargo|prueba/i);

      // Todo evento y parámetro sale de la tabla, y cada valor cumple su regla.
      expect(clicks.length, c.slug).toBeGreaterThan(8);
      for (const a of clicks) {
        const event = a["data-ga-event"] as keyof typeof GA_EVENT_SPEC;
        expect(Object.keys(GA_EVENT_SPEC), event).toContain(event);
        const spec = GA_EVENT_SPEC[event] as Record<string, { kind: string; values?: readonly string[] }>;
        for (const [attr, value] of Object.entries(a)) {
          if (attr === "href" || attr === "data-ga-event") continue;
          const param = attr.replace("data-ga-", "").replace(/-/g, "_");
          expect(Object.keys(spec), `${event}.${param}`).toContain(param);
          if (spec[param].kind === "enum") expect(spec[param].values, `${event}.${param}=${value}`).toContain(value);
          else expect(value, `${event}.${param}`).toMatch(GA_TOKEN_RE);
        }
      }
      expect(GA_CTAS).toContain("probar_gratis");

      // Sobre el fondo App la página le avisa al encabezado del sitio que va en tinta oscura; sobre Sky y Navy, no.
      expect(html.includes('data-hd="claro"'), c.slug).toBe(c.tone === "app");
      // Las escenas son ilustración: fuera del árbol accesible, y ninguna se repite en la página.
      const scenes = [...html.matchAll(/<div[^>]*\bdata-scene="([a-z-]+)"[^>]*>/g)];
      expect(scenes, c.slug).toHaveLength(4);
      for (const m of scenes) {
        expect(m[0], c.slug).toContain('aria-hidden="true"');
        expect(m[0], c.slug).toMatch(/\binert=""/);
      }
      expect(new Set(resolveScenes(c.blocks)).size, c.slug).toBe(4);
    }
  });
});

describe("[GA-WEB2-SEG11] la pantalla de TV solo con su flag (`REALTIME_DRIVER=supabase`, INT-5)", () => {
  const TV = /\bTV\b|televisor/i;
  const html = (slug: SegmentSlug, tvDisplay: boolean) =>
    renderToStaticMarkup(createElement(SegmentPage, { slug, flags: { onlinePayments: false, tvDisplay } }));

  it("apagado (default y prod hoy): ningún segmento la nombra, ni en el contenido ni en lo que se lee", () => {
    for (const c of allSegmentContent()) {
      expect(segmentParagraphs(c).filter((p) => TV.test(p)), c.slug).toEqual([]);
      expect(c.ladder.filter((st) => TV.test(`${st.title} ${st.text}`)), c.slug).toEqual([]);
      expect(c.blocks.map((b) => b.scene), c.slug).not.toContain("tv");
      expect(visibleText(html(c.slug, false)).match(TV)?.[0], c.slug).toBeUndefined();
      expect(new Set(resolveScenes(c.blocks)).size, c.slug).toBe(4);
    }
    // El escalón de Clínica sigue diciendo lo que suma, sin la TV.
    expect(segmentContent("clinicas").ladder[2]).toMatchObject({ plan: "CLINICA", title: "Sala de espera" });
  });

  it("prendido: /para/clinicas la nombra con su escena y el escalón de Clínica la suma en los cinco", () => {
    const on = { onlinePayments: false, tvDisplay: true };
    expect(segmentContent("clinicas", on).blocks.map((b) => b.scene)).toContain("tv");
    expect(visibleText(html("clinicas", true))).toContain("pantalla de TV");
    expect(html("clinicas", true)).toMatch(/data-scene="tv"/);
    for (const c of allSegmentContent(on)) expect(c.ladder[2].title, c.slug).toBe("Sala de espera y TV");
  });

  it("la página lee el flag del deploy al generar el estático (mismo criterio que /funcionalidades)", () => {
    const src = stripComments(read("app/(marketing)/para/[tipo]/page.tsx"));
    expect(src).toMatch(/tvDisplay: env\.REALTIME_DRIVER === "supabase"/);
    expect(src).toContain("<SegmentPage slug={slug} flags={flags} />");
    expect(src).toContain("segmentContent(slug, flags)");
  });
});

describe("[GA-WEB2-SEG] /seguridad", () => {
  const html = securityHtml();
  const text = visibleText(html);

  it("[GA-WEB2-SEG6] sin certificaciones, sin adjetivos sobre el cifrado y sin detalles internos del aislamiento", () => {
    // Lo que se lee en la página y lo que está escrito en el contenido (sin comentarios: ahí se explica qué NO va).
    const sources = [text, stripComments(read("components/marketing/security/content.ts")), stripComments(read("components/marketing/security/security-page.tsx"))];
    const NEVER: { id: string; re: RegExp }[] = [
      { id: "certificaciones y normas", re: /certificad|certificaci|\biso\s?\/?\s?(iec\s?)?\d|\bsoc\s?[12]\b|hipaa|\bgdpr\b|\bpci\b|homologad|auditad[oa] por/i },
      { id: "grado del cifrado", re: /grado militar|militar|nivel bancario|bancari[oa]|\baes\b|\b(128|256|2048|4096)\b|extremo a extremo|end.to.end|inquebrantable|inviolable/i },
      { id: "garantías absolutas", re: /100\s?%|totalmente segur|completamente segur|impenetrable|imposible de|nunca (se )?(pierde|filtra|hackea)|a prueba de|garantiza(mos|do)?\b/i },
      // INT-5 (corrida 5): «reglas de acceso por fila» no va hasta que prod deje el rol que saltea RLS (ENT-1).
      { id: "detalles internos", re: /por fila|bypass|\brls\b|row.level|service.?role|kinesoft_app|app_current_tenant|force row|\bpolicy\b|\bpolicies\b|supabase_|postgres|prisma|rate.?limit|hmac|totp|sha-?256|cookie/i },
      { id: "frecuencias inventadas", re: /cada \d+ (hora|minuto|d[ií]a)|diari[ao]s?|en tiempo real|24\s?\/\s?7|99[.,]\d/i },
    ];
    for (const src of sources) for (const n of NEVER) expect(src.match(n.re)?.[0], n.id).toBeUndefined();

    // El guard general de claims, sobre todos los archivos de la sesión y sobre lo que renderizan las páginas.
    for (const f of OWN_TS) expect(findClaims(f, read(f)), f).toEqual([]);
    expect(findClaims("seguridad.html", text)).toEqual([]);
    for (const slug of SEGMENT_SLUGS) expect(findClaims(`${slug}.html`, visibleText(segmentHtml(slug))), slug).toEqual([]);

    // El detector agarra lo que dice (sin falso verde).
    for (const bad of ["Cifrado de grado militar", "Certificación ISO 27001", "Datos 100 % seguros", "La base usa RLS con BYPASSRLS", "Copias diarias"]) {
      expect(NEVER.some((n) => n.re.test(bad)), bad).toBe(true);
    }
  });

  it("[GA-WEB2-SEG7] afirma solo lo que publican la Política de privacidad y los docs, y cubre los siete temas", () => {
    // Los siete temas del brief, cada uno con su punto.
    const titles = norm(SECURITY_GROUPS.flatMap((g) => g.items.map((i) => `${i.title}: ${i.text}`)).join(" | "));
    const TOPICS: Record<string, RegExp> = {
      "aislamiento por consultorio": /cada consultorio, aislado:.*un consultorio no puede ver los datos de otro/,
      "verificación en dos pasos": /verificación en dos pasos/,
      "verificación antes de lo delicado": /vuelve a pedir el código/,
      "registro de auditoría": /registro de auditoría/,
      "copias de seguridad": /copias de seguridad: se hacen de forma periódica/,
      "permisos por rol": /permisos por rol/,
      "legales por versión": /legales con versión y fecha/,
      "supresión a pedido": /supresión a pedido/,
    };
    for (const [topic, re] of Object.entries(TOPICS)) expect(titles, topic).toMatch(re);

    // Cada grupo se renderiza con su título y cada punto con su texto: nada del contenido queda sin mostrar.
    expect(html.match(/<h1\b/g) ?? []).toHaveLength(1);
    for (const line of SECURITY_HERO.headline) expect(text).toContain(line);
    for (const g of SECURITY_GROUPS) {
      expect(text, g.id).toContain(g.title);
      expect(html, g.id).toContain(`id="${g.id}"`);
      // [GA-5-ZF M1] Un ítem con `flag` (las credenciales de Mercado Pago) sale solo con su flag: lo fija `[GA-5-ZF-4]`.
      for (const i of g.items.filter((x) => !x.flag)) {
        expect(text, i.title).toContain(i.title);
        expect(text, i.title).toContain(i.text);
      }
    }
    expect(new Set(SECURITY_GROUPS.map((g) => g.id)).size).toBe(SECURITY_GROUPS.length);
    expect(securityParagraphs().length).toBeGreaterThan(15);

    // Contra la Política (la fuente pública): lo que acá se repite está escrito allá.
    const policy = norm(stripComments(read("components/legal/privacidad-content.tsx")).replace(/\s+/g, " "));
    for (const claim of [
      "conexión cifrada (https) en todo el sitio",
      "cifrado de los datos guardados, provisto por nuestro proveedor de base de datos",
      "aislamiento por consultorio en la base de datos: un consultorio no puede ver los datos de otro",
      "verificación en dos pasos para las cuentas de los consultorios",
      "copias de seguridad periódicas",
      "registro de auditoría de las acciones sensibles",
      "guardadas selladas, nunca en texto",
      "guardada cifrada, nunca en texto",
      "90 días para descargar el export completo",
      "15 días de anticipación",
      "nunca la historia clínica",
      "no usamos los datos para publicidad ni los compartimos con anunciantes",
    ]) {
      expect(policy, claim).toContain(claim);
    }
    // Los únicos números de la página son esos dos plazos y la ley.
    const numbers = [...securityParagraphs().join(" ").matchAll(/\d[\d.]*/g)].map((m) => m[0]).sort();
    expect(numbers).toEqual(["15", "25.326", "90"]);

    // Proveedores: los de la Política, con su región (allá la región lleva además el código del centro de datos).
    const SAO_PAULO = /são paulo|sa-east-1/i;
    for (const p of SECURITY_PROVIDERS) {
      const legal = SUBPROCESSORS.find((x) => x.name === p.name);
      expect(legal, p.name).toBeDefined();
      if (p.region === "São Paulo") expect(legal!.region, p.name).toMatch(SAO_PAULO);
      else expect(legal!.region, p.name).toContain(p.region);
      expect(text, p.name).toContain(p.name);
    }
    // No falta ninguno de los que tratan datos siempre (el que depende de que el consultorio conecte su número queda en
    // la Política).
    const always = SUBPROCESSORS.filter((x) => !/solo si/i.test(x.region)).map((x) => x.name);
    expect(SECURITY_PROVIDERS.map((p) => p.name).sort()).toEqual(always.sort());

    // CTA del cierre y links al detalle legal.
    const clicks = gaClicks(html);
    expect(clicks.some((a) => a["data-ga-cta"] === "probar_gratis" && a.href === "/signup")).toBe(true);
    expect(text).toContain(SIGNUP_CTA.label);
    expect(html).toContain('href="/privacidad"');
    expect(html).toContain('href="/terminos"');
    expect(text).not.toMatch(/\d+\s+días gratis|gratis|prueba/i);
    // Toda la página va sobre Navy: el encabezado del sitio queda en blanco.
    expect(html).not.toContain('data-hd="claro"');
    expect(text).not.toContain(BRAND_NAME.toUpperCase());
  });
});

describe("[GA-WEB2-SEG] contratos de superficie pública", () => {
  it("[GA-WEB2-SEG8] estáticas, con los slugs del registro, indexables (SEO-1) y metadata del registro", () => {
    expect(paraDynamic).toBe("force-static");
    expect(paraDynamicParams).toBe(false);
    expect(seguridadDynamic).toBe("force-static");
    expect(paraStaticParams()).toEqual(SEGMENT_SLUGS.map((tipo) => ({ tipo })));

    for (const slug of SEGMENT_SLUGS) {
      const meta = paraMetadata({ params: { tipo: slug } });
      const route = marketingRoute(segmentPath(slug));
      expect((meta.title as { absolute: string }).absolute, slug).toBe(`${route.title} · ${BRAND_NAME}`);
      expect(meta.description, slug).toBe(route.description);
      expect(String(meta.alternates?.canonical), slug).toMatch(new RegExp(`/para/${slug}$`));
      // SEO-1 (corrida 5) prendió la indexación de los `/para/*` y de `/seguridad` (sin `robots` propio).
      expect(meta.robots, slug).toBeUndefined();
    }
    // Un slug que no existe no publica metadata de nadie.
    expect(paraMetadata({ params: { tipo: "odontologia" } })).toMatchObject({ robots: { index: false } });
    expect(seguridadMetadata.robots).toBeUndefined();
    expect(String(seguridadMetadata.alternates?.canonical)).toMatch(/\/seguridad$/);

    // La página entera (con el JSON-LD): las preguntas marcadas son las que se leen, ni una más.
    for (const slug of SEGMENT_SLUGS) {
      const page = renderToStaticMarkup(ParaTipoPage({ params: { tipo: slug } }));
      const ld = page.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
      expect(ld, slug).toBeDefined();
      const graph = (JSON.parse(ld!) as { "@graph": { "@type": string; mainEntity?: { name: string }[] }[] })["@graph"];
      const faq = graph.find((n) => n["@type"] === "FAQPage");
      expect(faq?.mainEntity?.map((q) => q.name), slug).toEqual(segmentContent(slug).faqs.map((f) => f.q));
      expect(graph.some((n) => n["@type"] === "BreadcrumbList"), slug).toBe(true);
    }
    expect(renderToStaticMarkup(SeguridadPage())).toContain("BreadcrumbList");

    for (const f of ["app/(marketing)/para/[tipo]/page.tsx", "app/(marketing)/seguridad/page.tsx"]) {
      const src = stripComments(read(f));
      expect(src, f).toMatch(/export const dynamic = "force-static"/);
      // SEO-1 (corrida 5): sin `robots` propio; el único `noindex` que queda es el del slug que no existe (el 404).
      const own = src.split("\n").filter((l) => /robots:\s*\{\s*index:\s*false\b/.test(l) && !l.includes("Página no encontrada"));
      expect(own, f).toEqual([]);
      expect(src, f).toContain("marketingPageMetadata(");
    }
    const para = stripComments(read("app/(marketing)/para/[tipo]/page.tsx"));
    expect(para).toContain("segmentStaticParams()");
    expect(para).toMatch(/export const dynamicParams = false/);
  });

  it("[GA-WEB2-SEG9] componentes de servidor y estilos del sistema: sin cliente, sin hex, sin blur y con el corte de tablet", () => {
    expect(OWN_TS.length).toBeGreaterThan(8);
    expect(OWN_CSS.length).toBeGreaterThanOrEqual(4);
    for (const f of OWN_TS) {
      const src = stripComments(read(f));
      expect(src, f).not.toMatch(/["']use client["']/);
      expect(src, f).not.toMatch(/\buse(State|Effect|Ref|Reducer|LayoutEffect)\s*\(/);
      expect(src, f).not.toMatch(/from ["']next\/link["']/);
      // Sin colores sueltos en el JSX ni en el SVG que se arma a mano.
      expect(src.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], f).toEqual([]);
      expect(src, f).not.toMatch(/style=\{\{[^}]*(color|background)\s*:/);
    }
    for (const f of OWN_CSS) {
      const css = stripCss(read(f));
      expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], f).toEqual([]);
      expect(css, f).not.toMatch(/backdrop-filter/);
      expect(css, f).not.toMatch(/filter:\s*blur/);
      // Cortes por ancho: solo el de tablet y celular del sistema (el crudo está en ratchet, [MB2-ZA]).
      expect(css.match(/@media[^{]*\((?:max|min)-width[^{]*/g) ?? [], f).toEqual([]);
      const medias = [...css.matchAll(/@media\s*([^{]+)\{/g)].map((m) => m[1].trim());
      for (const m of medias) expect(["(--k-tablet-down)", "(hover: hover)", "(prefers-reduced-motion: no-preference)"], `${f}: ${m}`).toContain(m);
      // Movimiento solo sin «reducir movimiento»: fuera de ese bloque no hay `animation` (las transiciones de hover sí).
      const outside = css.replace(/@media\s*\(prefers-reduced-motion: no-preference\)\s*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
      expect(outside.match(/^\s*animation[a-z-]*\s*:/gm) ?? [], f).toEqual([]);
    }
  });

  it("[GA-WEB2-SEG10] patrones: mismo dibujo en cada render, sin colores propios y la Trama liviana", () => {
    const specs = [
      { spec: { kind: "trama", cx: 0.8, cy: 0.52, R: 0.36, dens: 20 } as const, w: 1600, h: 700 },
      { spec: { kind: "trama", cx: 0.92, cy: 0.78, R: 0.34, dens: 18 } as const, w: 800, h: 900 },
      { spec: { kind: "ondas", fx: 0.86, fy: 0.56, k: 1.1 } as const, w: 1600, h: 640 },
      { spec: { kind: "cadena", y: 0.86, k: 1.3, ecos: 8, rot: -6 } as const, w: 1600, h: 640 },
      { spec: { kind: "bruma", fx: 0.76, fy: 0.5 } as const, w: 1600, h: 700 },
    ];
    for (const { spec, w, h } of specs) {
      const a = patternBody(spec, w, h, "t");
      expect(patternBody(spec, w, h, "t"), spec.kind).toBe(a);
      expect(a.length, spec.kind).toBeGreaterThan(400);
      // El color lo pone el tono del contenedor: en el dibujo no hay ninguno.
      expect(a, spec.kind).not.toMatch(/#[0-9a-fA-F]{3,8}["; ]|rgb\(|stroke="(?!url)|fill="(?!url|none)/);
      expect(a, spec.kind).not.toMatch(/var\(--/);
      expect(a, spec.kind).not.toMatch(/NaN|undefined|Infinity/);
    }
    // El fondo de la Trama es un `<pattern>`: el prototipo escribía un punto por celda (unos 20 kB por uso).
    const trama = patternBody(specs[0].spec, 1600, 700, "t");
    expect(trama).toContain("<pattern");
    expect(trama.length).toBeLessThan(9000);
    // Los ids internos llevan el sufijo: dos patrones en una página no se pisan.
    expect(patternBody(specs[0].spec, 1600, 700, "a")).toContain('id="tra"');
    expect(patternBody(specs[0].spec, 1600, 700, "b")).toContain('id="trb"');

    // `/seguridad` lleva la Trama en el encabezado, en sus dos formatos (NOTAS.md de LAB-4, «Patrones en uso»).
    const seg = securityHtml();
    expect(seg.match(/<pattern\b/g) ?? []).toHaveLength(2);
    // Todo patrón es decorativo.
    for (const m of [...seg.matchAll(/<svg\b[^>]*viewBox="0 0 (?:1600|800) \d+"[^>]*>/g)]) expect(m[0]).toContain('aria-hidden="true"');
  });
});
