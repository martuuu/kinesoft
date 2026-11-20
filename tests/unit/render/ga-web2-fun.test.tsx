/**
 * [GA-WEB2-FUN1..10] `/funcionalidades` y `/funcionalidades/<modulo>` (plan «GA» §5.2 y §5.7, sesión WEB-2 «Funcionalidades»).
 *
 * Por qué existe: son nueve páginas de copy público que dicen qué hace el producto. Lo que puede salir mal, y que este
 * archivo fija:
 *  - un módulo sin contenido, o con un titular que no entra en su columna ([FUN1], [FUN2]);
 *  - **párrafos repetidos entre URLs** (§5.7: la descripción larga de un módulo vive en una sola página) ([FUN3]);
 *  - un claim que el producto no cumple: cifras, días de prueba, o una función que depende de un flag del deploy
 *    (cobros online, pantalla de TV) anunciada con el flag apagado ([FUN4]);
 *  - un alcance por plan escrito a mano que se desincroniza de la matriz real ([FUN5]);
 *  - rótulos que no son los del producto: el mock de la landing anterior decía «Atendido» donde la agenda dice
 *    «Hecho» ([FUN6]);
 *  - una escena con un link adentro, o un id de escena sin componente ([FUN7]);
 *  - una página que deja de ser estática, se indexa antes de tiempo o pierde sus atributos de GA4 ([FUN8], [FUN9]);
 *  - el CSS fuera de contrato: hex, `backdrop-filter`, breakpoints crudos ([FUN10]).
 *
 * Se afirma sobre el contenido real (`lib/marketing/modulos.ts`) y sobre el HTML que rinden los componentes reales
 * dentro del shell (`renderToStaticMarkup`, entorno node), con las dos combinaciones extremas de flags. Los claims del
 * código fuente los recorre además `public-claims.test.ts`; los imports prohibidos, `public-surface-imports.test.ts`.
 * La comparación visual contra el diseño aprobado (LAB-4) se hizo aparte con Playwright a 390 y 1366 px.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { ReactElement } from "react";
import { FICHA_VISIBILITY_COPY } from "@/components/fichas/ficha-visibility-logic";
import { FICHA_CARD_COPY, SHARE_FICHA_COPY } from "@/components/fichas/fichas-copy";
import { FeaturesIndex } from "@/components/marketing/features/features-index";
import { LEGEND_EN_SALA, legendLabel } from "@/components/marketing/features/legend";
import { ModulePage } from "@/components/marketing/features/module-page";
import { SceneSlot } from "@/components/marketing/features/scene-slot";
import { MarketingShell } from "@/components/marketing/shell";
import { SIGNUP_CTA } from "@/components/marketing/site-header";
import { REPORTS_COPY } from "@/components/reportes/report-view-logic";
import { TURNERO_COPIED } from "@/components/scenes/turnero.data";
import { BOOKING_STATUS_LABEL } from "@/components/ui/status-tag";
import { PAYMENT_HOLD_LABEL } from "@/lib/agenda-filters";
import { GA_CTAS, GA_TOKEN_RE } from "@/lib/analytics/events";
import { BRAND_NAME } from "@/lib/brand";
import {
  AGENDA_LEGEND,
  ALL_FEATURE_FLAGS,
  FEATURES_CLOSING_COPY,
  FEATURES_INDEX_COPY,
  FEATURE_GROUPS,
  KINE_ONLY_LABEL,
  MODULE_SECTION_TITLES,
  NO_FEATURE_FLAGS,
  TIER_LABEL,
  featureGroups,
  moduloContent,
  moduloView,
  moduloViews,
  planScope,
  type FeatureFlags,
  type ModuloView,
  type SceneId,
} from "@/lib/marketing/modulos";
import {
  MODULE_SLUGS,
  findMarketingRoute,
  marketingRoute,
  modulePath,
  moduleStaticParams,
  type ModuleSlug,
} from "@/lib/marketing/routes";
import { PAYMENT_METHOD_LABEL } from "@/lib/payment-method";
import { RECEPTION_ACTION_LABEL } from "@/lib/reception-state";
import { REPORT_BLOCK_TITLES } from "@/lib/reports/report-types";
import { searchIntentFor } from "@/lib/seo/keywords";
import { SAAS_PLAN_LABEL, VERTICAL_LABEL } from "@/lib/tenant-modules";
import * as indexPage from "@/app/(marketing)/funcionalidades/page";
import * as moduloPage from "@/app/(marketing)/funcionalidades/[modulo]/page";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const noComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const FLAG_SETS: { name: string; flags: FeatureFlags }[] = [
  { name: "flags apagados", flags: NO_FEATURE_FLAGS },
  { name: "flags prendidos", flags: ALL_FEATURE_FLAGS },
  { name: "solo cobros online", flags: { onlinePayments: true, tvDisplay: false } },
  { name: "solo TV", flags: { onlinePayments: false, tvDisplay: true } },
];

const inShell = (el: ReactElement) => renderToStaticMarkup(<MarketingShell surface="marketing">{el}</MarketingShell>);
const indexHtml = (flags: FeatureFlags) => inShell(<FeaturesIndex flags={flags} />);
const moduleHtml = (slug: ModuleSlug, flags: FeatureFlags) => inShell(<ModulePage m={moduloView(slug, flags)} flags={flags} />);

/** Los `<a>` de un HTML como mapas de atributos (el orden de los atributos lo decide React: no se afirma sobre él). */
const anchors = (html: string): Record<string, string>[] =>
  [...html.matchAll(/<a\s([^>]*)>/g)].map((m) => Object.fromEntries([...m[1].matchAll(/([a-zA-Z:-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])));

/** Sin tildes ni mayúsculas, para comparar texto como lo normaliza un buscador. */
const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

/** Todo el copy propio de un módulo (lo que escribe `modulos.ts`, sin el texto de las escenas). */
function moduleTexts(m: ModuloView): string[] {
  return [
    m.headline.join(" "),
    m.lead,
    ...m.about,
    ...m.points,
    m.card.text,
    ...m.blocks.flatMap((b) => [b.title, b.text, ...(b.checks ?? [])]),
    ...m.plans.flatMap((p) => [p.title, p.text]),
    ...m.related.map((r) => r.text),
    ...m.faqs.flatMap((q) => [q.q, q.a]),
    ...Object.values(MODULE_SECTION_TITLES[m.slug]),
  ];
}

/** El copy propio del índice. */
function indexTexts(flags: FeatureFlags): string[] {
  const c = FEATURES_INDEX_COPY;
  return [
    c.headline.join(" "),
    c.lead,
    c.modulesTitle.join(" "),
    c.modulesLead,
    c.groupsTitle.join(" "),
    ...featureGroups(flags).flatMap((g) => [g.title, g.sub, ...g.rows.flatMap((r) => [r.name, r.text])]),
    FEATURES_CLOSING_COPY.headline.join(" "),
    FEATURES_CLOSING_COPY.lead,
  ];
}

describe("[GA-WEB2-FUN1] los ocho módulos tienen contenido completo", () => {
  it("cada slug del registro tiene su módulo, con las palabras clave de su página", () => {
    expect(moduloViews().map((m) => m.slug)).toEqual([...MODULE_SLUGS]);
    for (const slug of MODULE_SLUGS) {
      const m = moduloView(slug, ALL_FEATURE_FLAGS);
      const route = marketingRoute(modulePath(slug));
      expect(m.name, slug).toBe(route.label);
      expect(m.path, slug).toBe(route.path);
      expect(m.lead.length, slug).toBeGreaterThan(60);
      expect(m.about.length, slug).toBeGreaterThanOrEqual(2);
      for (const p of m.about) expect(p.length, `${slug}: párrafo corto`).toBeGreaterThan(160);
      expect(m.points.length, slug).toBeGreaterThanOrEqual(3);
      expect(m.card.text.length, slug).toBeGreaterThan(30);
      expect(m.related, slug).toHaveLength(3);
      // La búsqueda principal de la página (`searchIntentFor`) está en la descripción larga, tal cual se busca.
      const intent = searchIntentFor(m.path);
      expect(norm(m.about.join(" ")), `${slug}: falta «${intent.primary}»`).toContain(norm(intent.primary));
      // Y al menos dos de las búsquedas vecinas aparecen en el copy del módulo (no como lista: dentro del texto).
      const all = norm(moduleTexts(m).join(" "));
      const hits = intent.related.filter((k) => all.includes(norm(k)));
      expect(hits.length, `${slug}: vecinas presentes = ${hits.join(" | ")}`).toBeGreaterThanOrEqual(2);
    }
  });

  it("el titular entra en su columna: dos o tres renglones de hasta 19 caracteres, sin punto final escrito", () => {
    // 19 = lo que entra a 71 px en la columna de 605 px (1366) y a 38 px en 358 px (390); más largo, el renglón se parte.
    for (const slug of MODULE_SLUGS) {
      const { headline } = moduloContent(slug);
      expect(headline.length, slug).toBeGreaterThanOrEqual(2);
      expect(headline.length, slug).toBeLessThanOrEqual(3);
      for (const line of headline) expect(line.length, `${slug}: «${line}»`).toBeLessThanOrEqual(19);
      expect(headline.at(-1), slug).not.toMatch(/[.!?]$/);
    }
  });

  it("los relacionados son otros módulos, sin repetir", () => {
    for (const slug of MODULE_SLUGS) {
      const rel = moduloContent(slug).related.map((r) => r.slug);
      expect(new Set(rel).size, slug).toBe(rel.length);
      expect(rel, slug).not.toContain(slug);
      for (const r of rel) expect(MODULE_SLUGS, `${slug} → ${r}`).toContain(r);
    }
  });

  it("las preguntas llevan un id de GA4 válido y único en todo el sitio", () => {
    const ids = MODULE_SLUGS.flatMap((s) => moduloContent(s).faqs.map((q) => q.id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id, id).toMatch(GA_TOKEN_RE);
  });
});

describe("[GA-WEB2-FUN2] con cualquier combinación de flags la página queda completa", () => {
  for (const { name, flags } of FLAG_SETS) {
    it(`${name}: tres columnas de plan, tres preguntas y al menos dos bloques por módulo`, () => {
      for (const slug of MODULE_SLUGS) {
        const m = moduloView(slug, flags);
        expect(m.plans, `${slug}: planes`).toHaveLength(3);
        expect(m.faqs, `${slug}: preguntas`).toHaveLength(3);
        expect(m.blocks.length, `${slug}: bloques`).toBeGreaterThanOrEqual(2);
        expect(new Set(m.plans.map((p) => p.title)).size, `${slug}: títulos de plan repetidos`).toBe(3);
        expect(new Set(m.blocks.map((b) => b.title)).size, `${slug}: bloques repetidos`).toBe(m.blocks.length);
      }
      // Y el índice no repite una fila (las variantes por flag se excluyen entre sí).
      for (const g of featureGroups(flags)) {
        expect(new Set(g.rows.map((r) => r.name)).size, g.id).toBe(g.rows.length);
        expect(g.rows.length, g.id).toBeGreaterThanOrEqual(2);
      }
    });
  }
});

describe("[GA-WEB2-FUN3] sin párrafos largos repetidos entre URLs (§5.7)", () => {
  const LONG = 70;
  const views = moduloViews(ALL_FEATURE_FLAGS);

  it("ningún texto largo aparece en dos módulos, ni en un módulo y el índice", () => {
    const seen = new Map<string, string>();
    const clash: string[] = [];
    const add = (owner: string, texts: string[]) => {
      for (const t of new Set(texts)) {
        if (t.length < LONG) continue;
        const prev = seen.get(norm(t));
        if (prev && prev !== owner) clash.push(`${prev} = ${owner}: ${t.slice(0, 80)}`);
        seen.set(norm(t), owner);
      }
    };
    for (const m of views) add(m.slug, moduleTexts(m));
    add("/funcionalidades", indexTexts(ALL_FEATURE_FLAGS));
    expect(clash, clash.join("\n")).toEqual([]);
    // Anti verde falso: el barrido ve textos largos de los ocho módulos y del índice.
    expect(new Set(seen.values()).size).toBe(MODULE_SLUGS.length + 1);
  });

  it("ninguna tirada de diez palabras se repite entre dos módulos, ni entre un módulo y el índice", () => {
    const shingles = (texts: string[]) => {
      const out = new Set<string>();
      for (const t of texts) {
        const w = norm(t).match(/[a-z0-9ñ]+/g) ?? [];
        for (let i = 0; i + 10 <= w.length; i++) out.add(w.slice(i, i + 10).join(" "));
      }
      return out;
    };
    const sets: [string, Set<string>][] = [
      ...views.map((m): [string, Set<string>] => [m.slug, shingles(moduleTexts(m))]),
      ["/funcionalidades", shingles(indexTexts(ALL_FEATURE_FLAGS))],
    ];
    const clash: string[] = [];
    for (let a = 0; a < sets.length; a++)
      for (let b = a + 1; b < sets.length; b++)
        for (const sh of sets[a][1]) if (sets[b][1].has(sh)) clash.push(`${sets[a][0]} ∩ ${sets[b][0]}: ${sh}`);
    expect(clash, clash.slice(0, 5).join("\n")).toEqual([]);
    for (const [name, set] of sets) expect(set.size, name).toBeGreaterThan(20);
  });

  it("la descripción larga no es la meta descripción del registro ni la bajada del hero", () => {
    for (const m of views) {
      const meta = norm(marketingRoute(m.path).description);
      for (const p of [...m.about, m.card.text]) {
        expect(norm(p), m.slug).not.toBe(meta);
        expect(norm(p), m.slug).not.toBe(norm(m.lead));
      }
    }
  });

  it("la página de un módulo no rinde la descripción larga de otro, y el índice no rinde ninguna", () => {
    const index = indexHtml(ALL_FEATURE_FLAGS);
    for (const m of views) {
      const own = moduleHtml(m.slug, ALL_FEATURE_FLAGS);
      for (const p of m.about) {
        // El HTML escapa las comillas: se compara por un tramo sin ellas.
        const probe = p.slice(0, 60);
        expect(own, m.slug).toContain(probe);
        expect(index, `índice trae la descripción de ${m.slug}`).not.toContain(probe);
        for (const other of views) if (other.slug !== m.slug) expect(moduleHtml(other.slug, ALL_FEATURE_FLAGS), `${other.slug} ← ${m.slug}`).not.toContain(probe);
      }
    }
  });
});

describe("[GA-WEB2-FUN4] sin claims prohibidos", () => {
  // Brief de la corrida 5: sin cifras de mejora, testimonios, «+N consultorios», «el más usado», «líder», ni días de
  // prueba hasta BIL; y la lista negra del guard de claims (`public-claims.test.ts`).
  const NEVER: [string, RegExp][] = [
    ["porcentaje", /\d\s?%/],
    ["+N", /\+\s?\d+\s+(consultorios|profesionales|pacientes)/i],
    ["superlativo", /el m[aá]s usado|l[ií]der|n[uú]mero uno|el mejor/i],
    ["testimonio", /testimoni/i],
    ["días de prueba", /\d+\s+d[ií]as|gratis|sin tarjeta|prueba gratuita/i],
    ["whatsapp", /whatsapp/i],
    ["calendario externo", /google calendar/i],
    ["fiscal", /afip|factura electr/i],
    ["siglas de seguridad", /aes-?256|hipaa|\bsso\b/i],
    ["app de tienda", /app (m[oó]vil)|app store|play store/i],
    ["IA", /inteligencia artificial|\bIA\b/],
    ["dictado", /dictado/i],
    ["dolor / EVA", /\bEVA\b|dolor/i],
    ["evaluaciones", /\bevaluaciones\b/i],
    ["pantalla de la sala", /pantalla de la sala/i],
    ["mail prometido", /te mandamos un (e-?mail|correo)/i],
    ["persona por disciplina", /kinesi[oó]log(o|a|os|as)\b/i],
    ["documento viejo", /evoluci[oó]n/i],
  ];

  const allCopy = (flags: FeatureFlags) => [...moduloViews(flags).flatMap(moduleTexts), ...indexTexts(flags)];

  it("el copy propio no promete nada de la lista negra, con ningún flag", () => {
    for (const { name, flags } of FLAG_SETS)
      for (const text of allCopy(flags)) for (const [id, re] of NEVER) expect(text, `${name} [${id}]`).not.toMatch(re);
    // Anti verde falso: el detector agarra lo que dice.
    for (const bad of ["Bajá un 30 % las ausencias", "+500 consultorios", "Probalo 14 días gratis", "El más usado"])
      expect(NEVER.some(([, re]) => re.test(bad)), bad).toBe(true);
  });

  it("con los cobros online apagados no se promete seña ni cobro con Mercado Pago (solo queda como medio de pago a mano)", () => {
    const methods = PAYMENT_METHOD_LABEL.MERCADO_PAGO;
    for (const flags of [NO_FEATURE_FLAGS, { onlinePayments: false, tvDisplay: true }]) {
      for (const text of allCopy(flags)) {
        expect(text, text).not.toMatch(/\bseñas?\b/i);
        // «…billetera virtual o Mercado Pago» es la lista de medios con que se REGISTRA un cobro (existe sin el flag).
        expect(text.replace(new RegExp(`\\bo ${methods}\\b`, "g"), ""), text).not.toMatch(/mercado\s*pago/i);
      }
      const html = MODULE_SLUGS.map((s) => moduleHtml(s, flags)).join("") + indexHtml(flags);
      expect(html).not.toContain('data-scene="cobros-online"');
      // La leyenda de la agenda no explica la reserva online impaga (la escena de la agenda sí puede mostrar una: es
      // la historia fija de la demo, no copy de la página).
      const agenda = moduleHtml("agenda", flags);
      const legend = agenda.slice(agenda.indexOf('data-legend="agenda"'), agenda.indexOf("</dl>"));
      expect(legend.length).toBeGreaterThan(200);
      expect(legend).not.toContain(PAYMENT_HOLD_LABEL.pendiente);
    }
    // Con el flag prendido sí aparecen (el gate filtra, no borra).
    expect(allCopy(ALL_FEATURE_FLAGS).some((t) => /\bseña\b/i.test(t))).toBe(true);
    expect(moduleHtml("cobros", ALL_FEATURE_FLAGS)).toContain('data-scene="cobros-online"');
  });

  it("con la TV apagada no se nombra la pantalla ni el televisor", () => {
    for (const flags of [NO_FEATURE_FLAGS, { onlinePayments: true, tvDisplay: false }])
      for (const text of allCopy(flags)) expect(text, text).not.toMatch(/pantalla de tv|televisor|\bTV\b/i);
    expect(allCopy(ALL_FEATURE_FLAGS).some((t) => /pantalla de TV/.test(t))).toBe(true);
  });

  it("el cierre invita a crear la cuenta, sin días de prueba", () => {
    const html = moduleHtml("agenda", ALL_FEATURE_FLAGS);
    expect(html).toContain(SIGNUP_CTA.label);
    expect(html).not.toMatch(/14 d[ií]as|d[ií]as gratis/i);
  });
});

describe("[GA-WEB2-FUN5] el alcance por plan sale de la matriz real (lib/tenant-modules.ts)", () => {
  it("salas desde Consultorio; sala de espera en Clínica; lo de Kinesiología, marcado", () => {
    expect(planScope("salas")).toMatchObject({ tier: "consultorio", kineOnly: false, label: `Desde ${SAAS_PLAN_LABEL.CONSULTORIO}` });
    expect(planScope("salaEspera")).toMatchObject({ tier: "clinica", kineOnly: false, label: `Plan ${SAAS_PLAN_LABEL.CLINICA}` });
    for (const m of ["agenda", "pacientes", "facturacion", "obrasSociales", "reportes", "turneroPublico"] as const)
      expect(planScope(m), m).toMatchObject({ tier: "todos", kineOnly: false, label: TIER_LABEL.todos });
    expect(planScope(null).label).toBe(TIER_LABEL.todos);
    expect(planScope("planes")).toMatchObject({ tier: "todos", kineOnly: true, label: VERTICAL_LABEL.KINESIOLOGY });
    expect(planScope("ejercicios")).toMatchObject({ tier: "todos", kineOnly: true });
    expect(planScope("plantillas")).toMatchObject({ tier: "consultorio", kineOnly: true });
    expect(planScope("plantillas").label).toContain(VERTICAL_LABEL.KINESIOLOGY);
    expect(planScope("plantillas").label.toLowerCase()).toContain(SAAS_PLAN_LABEL.CONSULTORIO.toLowerCase());
  });

  it("la página de Agenda lo dice en «¿Qué plan lo incluye?»", () => {
    const plans = moduloView("agenda", ALL_FEATURE_FLAGS).plans;
    expect(plans.map((p) => [p.title, p.scope.label])).toEqual([
      ["Agenda completa", TIER_LABEL.todos],
      ["Salas", TIER_LABEL.consultorio],
      ["Sala de espera y TV", TIER_LABEL.clinica],
    ]);
    // Sin la TV, la sala de espera sigue siendo del plan Clínica (llamado y vista Recepción).
    expect(moduloView("agenda", NO_FEATURE_FLAGS).plans.at(-1)).toMatchObject({ title: "Sala de espera", scope: { tier: "clinica" } });
    const html = moduleHtml("agenda", ALL_FEATURE_FLAGS);
    expect(html).toMatch(new RegExp(`${TIER_LABEL.consultorio}</p><h3[^>]*>Salas</h3>`));
    expect(html).toMatch(new RegExp(`${TIER_LABEL.clinica}</p><h3[^>]*>Sala de espera y TV</h3>`));
  });

  it("el índice marca Salas, la sala de espera y las plantillas con su plan; lo de todos los planes no lleva distintivo", () => {
    const rows = featureGroups(ALL_FEATURE_FLAGS).flatMap((g) => g.rows);
    const badge = (name: string) => rows.find((r) => r.name === name)?.badge;
    expect(badge("Salas")).toBe(TIER_LABEL.consultorio);
    expect(badge("Sala de espera y pantalla de TV")).toBe(TIER_LABEL.clinica);
    expect(badge("Plantillas y catálogo")).toBe(TIER_LABEL.consultorio);
    expect(badge("Agenda")).toBeNull();
    expect(featureGroups(NO_FEATURE_FLAGS).flatMap((g) => g.rows).find((r) => r.name === "Sala de espera")?.badge).toBe(TIER_LABEL.clinica);
    expect(rows.filter((r) => r.badge).map((r) => r.name).sort()).toEqual(
      ["Plantillas y catálogo", "Sala de espera y pantalla de TV", "Salas"].sort(),
    );
  });

  it("el módulo de una sola vertical lo avisa en el índice y en su hero; los demás no", () => {
    for (const m of moduloViews()) expect(m.kineOnly, m.slug).toBe(findMarketingRoute(m.path)?.vertical === "KINESIOLOGY");
    expect(moduloViews().filter((m) => m.kineOnly).map((m) => m.slug)).toEqual(["planes-y-ejercicios"]);
    expect(moduleHtml("planes-y-ejercicios", NO_FEATURE_FLAGS)).toContain(KINE_ONLY_LABEL);
    expect(moduleHtml("agenda", NO_FEATURE_FLAGS)).not.toContain(KINE_ONLY_LABEL);
    expect(indexHtml(NO_FEATURE_FLAGS).split(KINE_ONLY_LABEL)).toHaveLength(2);
  });
});

describe("[GA-WEB2-FUN6] los rótulos que el copy cita son los del producto", () => {
  it("la leyenda de la agenda usa los rótulos del StatusTag y de la tarjeta del turno", () => {
    expect(AGENDA_LEGEND.map((r) => legendLabel(r.key))).toEqual([
      BOOKING_STATUS_LABEL.PENDING,
      BOOKING_STATUS_LABEL.CONFIRMED,
      LEGEND_EN_SALA,
      RECEPTION_ACTION_LABEL["en-atencion"],
      BOOKING_STATUS_LABEL.COMPLETED,
      BOOKING_STATUS_LABEL.NO_SHOW,
      PAYMENT_HOLD_LABEL.pendiente,
    ]);
    // «En sala» y «En atención» son los literales de `receptionCardBadge`, que no los exporta sueltos.
    const badge = read("lib/agenda-client-state.ts");
    expect(badge).toContain(`"${LEGEND_EN_SALA}"`);
    expect(badge).toContain(`label: "${RECEPTION_ACTION_LABEL["en-atencion"]}"`);
    // Y se rinden: «Hecho», nunca «Atendido» (el desliz de la landing anterior).
    const html = moduleHtml("agenda", ALL_FEATURE_FLAGS);
    const legend = html.slice(html.indexOf('data-legend="agenda"'), html.indexOf("</dl>"));
    for (const r of AGENDA_LEGEND) expect(legend, r.key).toContain(`${legendLabel(r.key)}</span>`);
    expect(legend).not.toContain("Atendido");
    expect(legend.match(/<dt>/g)).toHaveLength(AGENDA_LEGEND.length);
  });

  it("agenda: «Llegó», «En atención», las cuatro vistas y «Por sala»", () => {
    const m = moduloView("agenda", ALL_FEATURE_FLAGS);
    const text = moduleTexts(m).join(" ");
    expect(text).toContain(`«${RECEPTION_ACTION_LABEL.llego}»`);
    expect(text).toContain(`«${RECEPTION_ACTION_LABEL["en-atencion"]}»`);
    const toolbar = read("components/agenda/agenda-toolbar.tsx");
    for (const view of ["Día", "Semana", "Mes", "Lista"]) {
      expect(toolbar, view).toContain(`"${view}"`);
      expect(text, view).toContain(view);
    }
    expect(toolbar).toContain("Por sala");
    expect(text).toContain("«Por sala»");
  });

  it("turnos online: los cuatro pasos y «Primer turno disponible» son los del turnero", () => {
    expect(TURNERO_COPIED.steps).toHaveLength(4);
    const text = moduleTexts(moduloView("turnos-online", ALL_FEATURE_FLAGS)).join(" ");
    expect(text).toContain("Cuatro pasos");
    expect(text).toContain(`«${TURNERO_COPIED.anyTitle}»`);
    expect(norm(text)).toContain(norm(TURNERO_COPIED.steps.slice(0, 3).join(", ")));
  });

  it("historia clínica: «Solo yo», «Documentos», exportación en PDF o Word e importar fichas de Word", () => {
    const text = moduleTexts(moduloView("historia-clinica", ALL_FEATURE_FLAGS)).join(" ");
    expect(text).toContain(`«${FICHA_VISIBILITY_COPY.onlyMe}»`);
    expect(SHARE_FICHA_COPY.body).toContain("«Documentos»");
    expect(text).toContain("«Documentos»");
    expect(text).toContain(FICHA_CARD_COPY.pdf);
    // El producto exporta cada ficha y la historia completa también en Word (`lib/hc-docx-internal.ts`).
    expect(text).toContain(FICHA_CARD_COPY.word);
    expect(text).toContain("Importás las fichas que ya tenías escritas en Word.");
  });

  it("cobros: los medios de pago son los de PAYMENT_METHOD_LABEL", () => {
    const text = moduleTexts(moduloView("cobros", NO_FEATURE_FLAGS)).join(" ");
    for (const k of ["CASH", "TRANSFER", "CARD", "WALLET"] as const) expect(norm(text), k).toContain(norm(PAYMENT_METHOD_LABEL[k]));
    expect(text).toContain(PAYMENT_METHOD_LABEL.MERCADO_PAGO);
    expect(text).toContain("«Por cobrar»");
    expect(read("lib/copago-owed.ts")).toContain("«Por cobrar»");
  });

  it("reportes: los cuatro bloques y «Descargar Excel»", () => {
    const text = moduleTexts(moduloView("reportes", NO_FEATURE_FLAGS)).join(" ");
    for (const title of Object.values(REPORT_BLOCK_TITLES)) expect(text, title).toContain(`«${title}»`);
    expect(text).toContain(`«${REPORTS_COPY.download}»`);
  });

  it("la marca sale de BRAND_NAME y los archivos no la escriben a mano", () => {
    expect(FEATURES_INDEX_COPY.headline).toContain(BRAND_NAME);
    for (const f of [
      "lib/marketing/modulos.ts",
      ...readdirSync(join(ROOT, "components/marketing/features")).map((n) => `components/marketing/features/${n}`),
    ])
      expect(read(f), f).not.toContain(BRAND_NAME);
  });
});

describe("[GA-WEB2-FUN7] escenas: todas resuelven, son decorativas y no llevan links", () => {
  const usedScenes = (): SceneId[] => [
    ...new Set(
      MODULE_SLUGS.flatMap((s) => {
        const m = moduloContent(s);
        return [m.hero, m.card.scene, ...m.blocks.map((b) => b.scene)];
      }),
    ),
  ];

  it("cada escena que pide el contenido se dibuja (directa o por reemplazo) y no trae `href` ni nada enfocable", () => {
    const ids = usedScenes();
    expect(ids.length).toBeGreaterThanOrEqual(12);
    for (const id of ids)
      for (const where of ["hero", "block", "card"] as const) {
        const html = renderToStaticMarkup(<SceneSlot id={id} flags={ALL_FEATURE_FLAGS} where={where} />);
        expect(html.length, `${id}/${where}: vacía`).toBeGreaterThan(200);
        expect(html, `${id}/${where}`).not.toMatch(/href=|<a[\s>]|<button|<input|tabindex/i);
        if (id === "estados") {
          // La leyenda es contenido, no una escena: una lista de definiciones que se lee.
          expect(html).toMatch(/^<dl /);
          expect(html).not.toContain("aria-hidden");
        } else {
          expect(html, `${id}/${where}: raíz decorativa`).toMatch(/^<div[^>]*aria-hidden="true"[^>]*>/);
          expect(html, `${id}/${where}: inert`).toMatch(/^<div[^>]*\sinert=""/);
          // `data-scene` es el id que pide el contenido (el CSS de la página da el tamaño por ese nombre); la versión
          // corta de la caja es la misma escena.
          expect(html, `${id}/${where}`).toMatch(new RegExp(`^<div[^>]*data-scene="${id === "caja-corta" ? "caja" : id}"`));
        }
      }
  });

  it("en las páginas, ningún link ni pregunta queda adentro de una escena", () => {
    for (const html of [indexHtml(ALL_FEATURE_FLAGS), ...MODULE_SLUGS.map((s) => moduleHtml(s, ALL_FEATURE_FLAGS))]) {
      // Cada raíz de escena hasta el cierre de su marco: sin anclas. (Las escenas no anidan marcos de la página.)
      const starts = [...html.matchAll(/<div[^>]*aria-hidden="true"[^>]*data-scene="[^"]+"[^>]*>|<div[^>]*data-scene="[^"]+"[^>]*aria-hidden="true"[^>]*>/g)];
      expect(starts.length).toBeGreaterThan(0);
      for (const m of starts) {
        const from = m.index!;
        const next = html.indexOf("<a ", from);
        const nextHeading = html.slice(from).search(/<h[23][\s>]|<p class="[^"]*(?:ixText|lead|cap)|<span class="[^"]*ixN|<\/section>/);
        // El primer link después de la escena está después del primer texto de la página que la sigue.
        if (next !== -1 && nextHeading !== -1) expect(next - from, m[0].slice(0, 80)).toBeGreaterThan(nextHeading);
      }
    }
  });

  it("cada id del contenido tiene su propio componente: ninguna escena cubre a otra", () => {
    // WEB-1c «Escenas III» entregó `semana`, `strip-agenda`, `plan`, `ejercicios` y `sesion` durante la corrida:
    // quedaron montadas. Si alguna vuelve a faltar, `SceneSlot` no compila (el `switch` es exhaustivo).
    const roots = usedScenes()
      .filter((id) => id !== "estados")
      .map((id) => renderToStaticMarkup(<SceneSlot id={id} flags={ALL_FEATURE_FLAGS} where="block" />).slice(0, 4000));
    // Dos ids distintos no dibujan lo mismo (salvo que uno sea la versión corta del otro, que acá no se usa de a dos).
    expect(new Set(roots).size).toBe(roots.length);
    for (const f of ["semana", "strip-agenda", "plan", "ejercicios", "sesion"])
      expect(existsSync(join(ROOT, `components/scenes/${f}.tsx`)), f).toBe(true);
    // El hero de un módulo no repite la escena de uno de sus bloques.
    for (const slug of MODULE_SLUGS) {
      const m = moduloContent(slug);
      const same = m.blocks.filter((b) => b.scene === m.hero).map((b) => b.title);
      // Excepciones a propósito: módulos con una sola escena propia (historia clínica, cobros, reportes, portal),
      // donde el primer bloque explica lo que el hero muestra.
      if (!["historia-clinica", "cobros", "reportes", "portal-del-paciente"].includes(slug)) expect(same, slug).toEqual([]);
      else expect(same.length, slug).toBeLessThanOrEqual(1);
    }
  });
});

describe("[GA-WEB2-FUN8] las dos rutas: estáticas, indexables (SEO-1) y con su metadata", () => {
  it("force-static; los ocho módulos salen del registro y otro slug no se renderiza", () => {
    expect(indexPage.dynamic).toBe("force-static");
    expect(moduloPage.dynamic).toBe("force-static");
    expect(moduloPage.dynamicParams).toBe(false);
    expect(moduloPage.generateStaticParams()).toEqual(moduleStaticParams());
    const digest = (fn: () => unknown) => {
      try {
        fn();
        return null;
      } catch (e) {
        return (e as { digest?: string }).digest ?? String(e);
      }
    };
    expect(digest(() => moduloPage.default({ params: { modulo: "facturacion" } }))).toBe("NEXT_NOT_FOUND");
    expect(digest(() => moduloPage.default({ params: { modulo: "agenda" } }))).toBeNull();
  });

  it("no leen el request: ni cookies, ni headers, ni searchParams, ni son async", () => {
    for (const f of ["app/(marketing)/funcionalidades/page.tsx", "app/(marketing)/funcionalidades/[modulo]/page.tsx"])
      expect(noComments(read(f)), f).not.toMatch(/next\/headers|cookies\(|headers\(|searchParams|getSessionUser|getActor|async function|revalidate\s*=/);
  });

  it("indexables desde SEO-1 (sin robots propio), con título, canónica y OG desde el registro", () => {
    const check = (path: string, meta: unknown) => {
      const m = meta as { robots?: { index?: boolean; follow?: boolean }; title?: { absolute?: string }; alternates?: { canonical?: string }; description?: string; openGraph?: { url?: string } };
      const route = marketingRoute(path as `/${string}`);
      expect(m.robots, path).toBeUndefined();
      expect(route.indexable, path).toBe(true);
      expect(m.title?.absolute, path).toBe(`${route.title} · ${BRAND_NAME}`);
      expect(m.description, path).toBe(route.description);
      expect(new URL(String(m.alternates?.canonical)).pathname, path).toBe(path);
      expect(new URL(String(m.openGraph?.url)).pathname, path).toBe(path);
    };
    check("/funcionalidades", indexPage.metadata);
    for (const slug of MODULE_SLUGS) check(modulePath(slug), moduloPage.generateMetadata({ params: { modulo: slug } }));
    // SEO-1 (corrida 5): sin `robots` propio (lo cruza `[GA-LOAD-ZF4-6]`); solo el 404 del slug que no existe.
    for (const f of ["app/(marketing)/funcionalidades/page.tsx", "app/(marketing)/funcionalidades/[modulo]/page.tsx"]) {
      const own = read(f).split("\n").filter((l) => /robots:\s*\{\s*index:\s*false\b/.test(l) && !l.includes("Página no encontrada"));
      expect(own, f).toEqual([]);
    }
  });

  it("la página de módulo emite migas y preguntas como datos estructurados, iguales a lo que se ve", () => {
    for (const slug of MODULE_SLUGS) {
      const html = renderToStaticMarkup(moduloPage.default({ params: { modulo: slug } }));
      const json = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)?.[1];
      expect(json, slug).toBeTruthy();
      const graph = (JSON.parse(json!) as { "@graph": { "@type": string; itemListElement?: { name: string }[]; mainEntity?: { name: string }[] }[] })["@graph"];
      const crumbs = graph.find((n) => n["@type"] === "BreadcrumbList");
      expect(crumbs?.itemListElement?.map((i) => i.name), slug).toEqual(["Inicio", "Funcionalidades", marketingRoute(modulePath(slug)).label]);
      const faq = graph.find((n) => n["@type"] === "FAQPage");
      const visible = [...html.matchAll(/<summary>([^<]+)</g)].map((m) => m[1]);
      expect(faq?.mainEntity?.map((q) => q.name), slug).toEqual(visible);
      expect(visible, slug).toHaveLength(3);
      // Un solo `<script>`: el de datos (las páginas no suman JS en línea).
      expect(html.match(/<script/g), slug).toHaveLength(1);
    }
  });
});

describe("[GA-WEB2-FUN9] marcado: un h1, CTA del alta, preguntas sin JS y atributos de GA4", () => {
  const pages: [string, () => string][] = [
    ["/funcionalidades", () => indexHtml(ALL_FEATURE_FLAGS)],
    ...MODULE_SLUGS.map((s): [string, () => string] => [modulePath(s), () => moduleHtml(s, ALL_FEATURE_FLAGS)]),
  ];

  it("cada página tiene un solo h1, el salto al contenido y el cierre con «Creá tu cuenta» → /signup y «Ver precios»", () => {
    for (const [path, render] of pages) {
      const html = render();
      expect(html.match(/<h1/g), path).toHaveLength(1);
      expect(html, path).toContain('<main id="main"');
      const links = anchors(html);
      const cta = links.find((a) => a.href === "/signup" && a["data-ga-location"] === "cierre");
      expect(cta, `${path}: CTA del cierre`).toMatchObject({ "data-ga-event": "cta_click", "data-ga-cta": "probar_gratis" });
      expect(links.find((a) => a.href === "/precios" && a["data-ga-location"] === "cierre"), path).toMatchObject({
        "data-ga-event": "cta_click",
        "data-ga-cta": "ver_precios",
      });
      expect(html, path).toContain(`${SIGNUP_CTA.label}<span`);
      expect(SIGNUP_CTA.label).toBe("Creá tu cuenta");
    }
  });

  it("los valores de GA4 son de la taxonomía cerrada: CTA del enum, módulo del registro y ubicaciones como token", () => {
    for (const [path, render] of pages) {
      const html = render();
      for (const m of html.matchAll(/data-ga-cta="([^"]*)"/g)) expect(GA_CTAS as readonly string[], path).toContain(m[1]);
      for (const m of html.matchAll(/data-ga-feature="([^"]*)"/g)) expect(MODULE_SLUGS as readonly string[], path).toContain(m[1]);
      for (const m of html.matchAll(/data-ga-location="([^"]*)"/g)) expect(m[1], path).toMatch(GA_TOKEN_RE);
      for (const m of html.matchAll(/data-ga-event="([^"]*)"/g)) expect(["cta_click", "feature_view"], path).toContain(m[1]);
    }
  });

  it("el hero de un módulo abre sobre fondo claro, con migas y los dos CTA", () => {
    for (const slug of MODULE_SLUGS) {
      const html = moduleHtml(slug, NO_FEATURE_FLAGS);
      const hero = html.slice(html.indexOf("<section"), html.indexOf("</section>"));
      expect(hero, slug).toContain('data-hd="claro"');
      expect(hero, slug).toMatch(/<a href="\/funcionalidades">Funcionalidades<\/a>/);
      expect(hero, slug).toContain(`<li aria-current="page">${marketingRoute(modulePath(slug)).label}</li>`);
      const links = anchors(hero);
      expect(links.find((a) => a.href === "/signup"), slug).toMatchObject({
        "data-ga-event": "cta_click",
        "data-ga-cta": "probar_gratis",
        "data-ga-location": "hero",
      });
      expect(links.find((a) => a.href === "/precios"), slug).toMatchObject({ "data-ga-cta": "ver_precios", "data-ga-location": "hero" });
      expect(hero.match(/<h1/g), slug).toHaveLength(1);
      // La escena protagonista está en el hero.
      expect(hero, slug).toMatch(/aria-hidden="true"[^>]*data-scene=|data-scene="[^"]+"[^>]*aria-hidden="true"/);
    }
  });

  it("las preguntas son <details> nativos con `data-ga-faq` (faq_open) y arrancan cerradas", () => {
    for (const slug of MODULE_SLUGS) {
      const m = moduloView(slug, ALL_FEATURE_FLAGS);
      const html = moduleHtml(slug, ALL_FEATURE_FLAGS);
      const details = [...html.matchAll(/<details[^>]*>/g)].map((d) => d[0]);
      expect(details, slug).toHaveLength(m.faqs.length);
      m.faqs.forEach((q, i) => {
        expect(details[i], q.id).toContain(`data-ga-faq="${q.id}"`);
        expect(details[i], q.id).toContain('data-ga-location="modulo"');
        expect(details[i], q.id).not.toMatch(/\sopen/);
      });
    }
  });

  it("el índice enlaza los ocho módulos con su escena, y cada link a un módulo lleva feature_view", () => {
    const html = indexHtml(ALL_FEATURE_FLAGS);
    const links = anchors(html);
    for (const slug of MODULE_SLUGS)
      expect(
        links.find((a) => a.href === modulePath(slug) && a["data-ga-location"] === "modulos"),
        slug,
      ).toMatchObject({ "data-ga-event": "feature_view", "data-ga-feature": slug });
    // Una escena por módulo en la grilla, más ninguna otra en el índice.
    expect(html.match(/aria-hidden="true"[^>]*data-scene="|data-scene="[^"]+"[^>]*aria-hidden="true"/g)).toHaveLength(MODULE_SLUGS.length);
    // Los links del índice por grupos a un módulo también miden; los que van a /precios o /seguridad, no.
    const toModule = links.filter((a) => /^\/funcionalidades\/[a-z-]+$/.test(a.href ?? ""));
    expect(toModule.length).toBeGreaterThan(MODULE_SLUGS.length);
    for (const a of toModule) expect(a, a.href).toMatchObject({ "data-ga-event": "feature_view", "data-ga-feature": a.href.split("/").pop() });
    const rowsElsewhere = links.filter((a) => /ixRow/.test(a.class ?? "") && ["/seguridad", "/precios"].includes(a.href));
    expect(rowsElsewhere.length).toBeGreaterThanOrEqual(4);
    for (const a of rowsElsewhere) expect(a["data-ga-event"], a.href).toBeUndefined();
    // Una función sin página propia no es un link.
    const importar = FEATURE_GROUPS.flatMap((g) => g.rows).find((r) => r.href === null);
    expect(importar?.name).toBe("Importar pacientes");
    expect(html).toMatch(new RegExp(`<div class="[^"]*ixRow[^"]*">.*?${importar!.name}`, "s"));
  });

  it("los relacionados de cada módulo enlazan a su página con feature_view", () => {
    for (const slug of MODULE_SLUGS) {
      const html = moduleHtml(slug, NO_FEATURE_FLAGS);
      const links = anchors(html);
      for (const r of moduloContent(slug).related)
        expect(
          links.find((a) => a.href === modulePath(r.slug) && a["data-ga-location"] === "relacionados"),
          `${slug} → ${r.slug}`,
        ).toMatchObject({ "data-ga-event": "feature_view", "data-ga-feature": r.slug });
    }
  });
});

describe("[GA-WEB2-FUN10] contrato de superficie pública (C-F7) en los archivos de la sesión", () => {
  const DIR = "components/marketing/features";
  const files = readdirSync(join(ROOT, DIR)).map((n) => `${DIR}/${n}`);

  it("componentes de servidor: sin \"use client\", sin estado ni eventos, sin APIs del navegador", () => {
    const tsx = files.filter((f) => f.endsWith(".tsx"));
    expect(tsx.length).toBeGreaterThanOrEqual(6);
    for (const f of tsx) {
      const src = noComments(read(f));
      expect(src, f).not.toMatch(/["']use client["']/);
      expect(src, f).not.toMatch(/\buse(State|Effect|Ref|Reducer|LayoutEffect)\b|\bon[A-Z][a-zA-Z]+=\{|\bwindow\.|\bdocument\.|matchMedia/);
      expect(src, f).not.toMatch(/framer-motion|lib\/motion|components\/ui\/(toast|modal|drawer|confirm)|ui-providers/);
    }
  });

  it("CSS: sin hex, sin backdrop-filter, sin Google Fonts, sin breakpoints crudos de tablet y sin variables propias", () => {
    const css = files.filter((f) => f.endsWith(".css"));
    expect(css).toEqual([`${DIR}/features.module.css`]);
    const src = read(css[0]).replace(/\/\*[\s\S]*?\*\//g, "");
    // Un hex de color: `#` seguido de 3 a 8 dígitos hex, fuera de un `url(…)` (el grano lleva `%23a` como id, no `#`).
    expect(src.replace(/url\("[^"]*"\)/g, "")).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).not.toMatch(/backdrop-filter/);
    expect(src).not.toMatch(/fonts\.googleapis|@import/);
    expect(src).not.toMatch(/\((?:max|min)-width:\s*10(?:23|24)(?:\.\d+)?px\)/);
    expect(src).toMatch(/@media \(--k-tablet-down\)/);
    // Solo se ASIGNAN `--sc-u` (la unidad de las escenas) y `--a` (la pluma del Sello C, en el `@keyframes` del cierre;
    // INT-5), las dos registradas en globals.css; ninguna variable nueva.
    const assigned = new Set([...src.matchAll(/(?:^|[;{\s])(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
    expect([...assigned].sort()).toEqual(["--a", "--sc-u"]);
    // Todo lo que se mueve en loop vive bajo `prefers-reduced-motion: no-preference`.
    const outside = src.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}\n/g, "");
    expect(outside).not.toMatch(/animation:/);
  });

  it("el contenido es un módulo puro: sin next/*, sin env y sin Prisma en runtime", () => {
    const src = noComments(read("lib/marketing/modulos.ts"));
    expect(src).not.toMatch(/from "next\/|@\/lib\/env|server-only|process\.env/);
    for (const m of src.matchAll(/import (type )?[^;]*from "@prisma\/client"/g)) expect(m[1], m[0]).toBe("type ");
  });
});
