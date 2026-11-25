/**
 * [GA SEO-K · plan «GA» §5.7] Registro ÚNICO de las rutas públicas del sitio de la marca.
 *
 * Por qué existe: hoy cada lista de rutas públicas vive en su archivo (`app/sitemap.ts` a mano, el header y el pie de
 * la landing con sus `href`, y GA4 va a necesitar una lista blanca). Con las páginas nuevas de GA (funcionalidades,
 * módulos, segmentos, precios, seguridad, ayuda, consultorios) eso son cuatro listas que se desincronizan: una página
 * que entra al menú y no al sitemap, o una que GA4 mide sin querer. Acá se declara cada ruta una vez y de acá leen:
 *   • el sitemap (SEO-1, `sitemapEntries()`), que lista solo lo indexable y con `sitemap` ≠ null;
 *   • la navegación y el pie (WEB-1 Shell), por `label`, `kind` y `parent`;
 *   • las migas y el `BreadcrumbList` (`breadcrumbTrail()`);
 *   • la lista blanca de rutas de GA4 (GA4-K, `ga4Routes()`); fuera de ella el script se apaga (§5.8 barrera 1);
 *   • el `<title>` y la descripción de cada página (`routeMetadataInput()` → `pageMetadata` de `lib/seo/metadata.ts`).
 *
 * Reglas:
 *   • Solo datos y funciones puras: sin `next/*`, sin env, sin Prisma (lo importan el sitemap, layouts de servidor, el
 *     script de GA4 y los tests).
 *   • `title` va SIN la marca: la agrega `pageMetadata` (`<title> · <marca>`); `label` es el rótulo corto de menú y migas.
 *   • `description` es el borrador de la meta descripción (≤ 160 caracteres, única por ruta). La escriben/ajustan las
 *     sesiones de WEB-2 con las palabras clave de `lib/seo/keywords.ts`; es copy público: sin cifras, testimonios ni
 *     funciones que no existen (guard `public-claims`, que `[GA-SEO-K5]` corre sobre este archivo).
 *   • **`indexable` manda sobre el `robots` de la página.** Las páginas del registro sacan su metadata de acá
 *     (`marketingPageMetadata`): `indexable: false` → `robots: { index: false, follow: true }`; ninguna página lo
 *     pisa con su propio `robots` (`[GA-LOAD-ZF4-6]` cruza las dos cosas en `app/(marketing)` y `app/(ayuda)`).
 *     SEO-1 (corrida 5, 21-nov) prendió `/precios`, `/funcionalidades` y sus ocho módulos, los cinco `/para/*` y
 *     `/seguridad`, que ya tienen el contenido de WEB-2. Siguen `NOINDEX_UNTIL_BLOCK` (sin indexar ni sitemap) las
 *     de bloques que todavía no existen: `/ayuda` (AYU; hoy es un esqueleto «Estamos armando…»). La prende su bloque, con el `sitemap` anotado al lado.
 *   • El sitemap (`app/sitemap.ts`) sale de `sitemapEntries()` tal cual; `[GA-SEO-1-1]` exige que cada entrada tenga su
 *     `page.tsx` en el árbol de `app/` (una ruta indexable sin página sería un 404 en el sitemap).
 *   • `block` = qué bloque construye la página (SIT, AYU, WEB o `existente`).
 *   • Slugs de los módulos y segmentos: literales del §5.7 (los fija `[GA-SEO-K1]`). Kinesiología y osteopatía comparten
 *     la vertical KINESIOLOGY del producto; van separadas porque su búsqueda es distinta (§5.7: solo si el contenido
 *     también lo es, lo vigila el test de párrafos repetidos de SEO-1).
 */
import type { SaasPlan, TenantVertical } from "@prisma/client";
import type { TenantModule } from "@/lib/tenant-modules";
import { BRAND_NAME } from "@/lib/brand";
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";

export type MarketingPath = `/${string}`;

/** Tipo de página: arma el JSON-LD que corresponde y el `page_type` de GA4. */
export type MarketingPageKind =
  | "home"
  | "funcionalidades"
  | "modulo"
  | "segmento"
  | "precios"
  | "seguridad"
  | "ayuda"
  | "consultorios"
  | "contacto"
  | "legal"
  | "acceso"
  | "alta";

/** Bloque del plan GA que es dueño de la página (o `existente`: ya está en prod). */
export type MarketingBlock = "WEB" | "AYU" | "SIT" | "existente";

export type ChangeFrequency = "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never";

export type MarketingRoute = {
  path: MarketingPath;
  kind: MarketingPageKind;
  /** Rótulo corto: menú, pie y migas. */
  label: string;
  /** `<title>` sin la marca (≤ 44 caracteres: con « · <marca>» queda en ~65). */
  title: string;
  /** Meta descripción, borrador (50-160 caracteres, única). */
  description: string;
  indexable: boolean;
  /** `null` = fuera del sitemap (no indexable, o se lista por otro lado). */
  sitemap: { priority: number; changeFrequency: ChangeFrequency } | null;
  /** Padre para las migas (`null` = cuelga de la home o es la home). */
  parent: MarketingPath | null;
  block: MarketingBlock;
  /** GA4 (§5.8): la ruta entra a la lista blanca. `subtree` = también sus subrutas (`/ayuda/<area>/<slug>`). */
  ga4: false | "exact" | "subtree";
  /** Solo módulos y segmentos: el último segmento del path. */
  slug?: string;
  /** Solo módulos: los módulos del producto que la página cuenta (`[]` = de todos los planes, sin módulo propio). */
  modules?: readonly TenantModule[];
  /** Solo módulos: vertical en la que existe (`null` = las dos). */
  vertical?: TenantVertical | null;
  /** Solo segmentos: plan que la página recomienda (`null` = depende del tamaño: la página muestra la escalera). */
  recommendedPlan?: SaasPlan | null;
};

/** Slugs del §5.7, en el orden del menú. */
export const MODULE_SLUGS = [
  "agenda",
  "turnos-online",
  "historia-clinica",
  "planes-y-ejercicios",
  "cobros",
  "caja",
  "reportes",
  "portal-del-paciente",
] as const;
export type ModuleSlug = (typeof MODULE_SLUGS)[number];

export const SEGMENT_SLUGS = [
  "profesionales-independientes",
  "consultorios",
  "clinicas",
  "kinesiologia",
  "osteopatia",
] as const;
export type SegmentSlug = (typeof SEGMENT_SLUGS)[number];

export const FUNCIONALIDADES_PATH = "/funcionalidades" as const;
export const PARA_PATH = "/para" as const;
export const PRECIOS_PATH = "/precios" as const;
export const SEGURIDAD_PATH = "/seguridad" as const;
export const AYUDA_PATH = "/ayuda" as const;
export const CONSULTORIOS_PATH = "/consultorios" as const;
/** GA WA2 LEGC-K (decisión 7 de Martin): condiciones de contratación (precios, prueba, oferta, baja y arrepentimiento). */
export const CONDICIONES_PATH = "/condiciones" as const;

export const modulePath = (slug: ModuleSlug): MarketingPath => `${FUNCIONALIDADES_PATH}/${slug}`;
export const segmentPath = (slug: SegmentSlug): MarketingPath => `${PARA_PATH}/${slug}`;

type ModuleDef = Pick<MarketingRoute, "label" | "title" | "description"> & {
  modules: readonly TenantModule[];
  vertical: TenantVertical | null;
};

/** Módulos (`/funcionalidades/<slug>`). La descripción larga del módulo vive SOLO en su página (§5.7). */
const MODULES: Record<ModuleSlug, ModuleDef> = {
  agenda: {
    label: "Agenda",
    title: "Agenda online para tu consultorio",
    description:
      "Agenda por profesional compartida con tu equipo: turnos, llegadas y el estado de cada paciente, actualizados en vivo.",
    // La agenda en vivo y «Llegó» son de todos los planes; salas y sala de espera suman en Consultorio y Clínica.
    modules: ["agenda", "salas", "salaEspera"],
    vertical: null,
  },
  "turnos-online": {
    label: "Turnos online",
    title: "Sistema de turnos online",
    description:
      "Un link para que tus pacientes reserven solos: eligen profesional, servicio y horario, y el turno entra directo a tu agenda.",
    modules: ["turneroPublico"],
    vertical: null,
  },
  "historia-clinica": {
    label: "Historia clínica",
    title: "Historia clínica digital",
    description:
      "Historia clínica con la ficha de cada consulta, antecedentes y archivos. La ve quien atiende y la ficha sale en PDF para el paciente.",
    modules: ["pacientes", "evoluciones"],
    vertical: null,
  },
  "planes-y-ejercicios": {
    label: "Planes y ejercicios",
    title: "Planes de tratamiento y ejercicios",
    description:
      "Planes de tratamiento con seguimiento de sesiones y una biblioteca de ejercicios con fotos para compartir con tus pacientes.",
    modules: ["planes", "sesiones", "ejercicios", "plantillas", "favoritos", "ejerciciosGlobales"],
    vertical: "KINESIOLOGY",
  },
  cobros: {
    label: "Cobros",
    title: "Cobro de copagos y obras sociales",
    description:
      "Cobrá el copago y registrá lo que paga la obra social en cada turno, con los cargos por ausencia y lo pendiente de cada paciente a la vista.",
    modules: ["facturacion", "obrasSociales"],
    vertical: null,
  },
  caja: {
    label: "Caja",
    title: "Caja diaria y reparto entre profesionales",
    description:
      "La caja del día por profesional: qué se cobró, con qué medio y cuánto le toca a cada uno según el reparto que configures.",
    // `/caja` cuelga del módulo de cobros (`moduleWall("facturacion")` en su layout).
    modules: ["facturacion"],
    vertical: null,
  },
  reportes: {
    label: "Reportes",
    title: "Reportes de ingresos, turnos y pacientes",
    description:
      "Reportes de ingresos, turnos y pacientes de tu consultorio, exportables a Excel, para ver cómo viene cada mes.",
    modules: ["reportes"],
    vertical: null,
  },
  "portal-del-paciente": {
    label: "Portal del paciente",
    title: "Portal del paciente",
    description:
      "Tus pacientes ven sus turnos, los cancelan o reprograman según tus reglas y reciben los ejercicios y fichas que compartís con ellos.",
    // Sin módulo propio: el portal es de todos los planes (lo que muestra depende de lo que el consultorio tenga).
    modules: [],
    vertical: null,
  },
};

type SegmentDef = Pick<MarketingRoute, "label" | "title" | "description"> & { recommendedPlan: SaasPlan | null };

/** Segmentos (`/para/<slug>`): introducción, plan recomendado y un resumen distinto que enlaza a cada módulo (§5.7). */
const SEGMENTS: Record<SegmentSlug, SegmentDef> = {
  "profesionales-independientes": {
    label: "Profesionales independientes",
    title: "Turnos y agenda para profesionales",
    description:
      "Agenda, turnos online e historia clínica para quien atiende solo: tus pacientes reservan desde tu link y vos tenés todo en un lugar.",
    recommendedPlan: "INDIVIDUAL",
  },
  consultorios: {
    label: "Consultorios",
    title: "Sistema de turnos para consultorios",
    description:
      "Para consultorios con varios profesionales y secretaría: agenda compartida, turnos online, cobros y la caja de cada profesional.",
    recommendedPlan: "CONSULTORIO",
  },
  clinicas: {
    label: "Clínicas",
    title: "Software de gestión para clínicas",
    description:
      "Para clínicas y centros de salud: agenda de muchos profesionales, salas, sala de espera con llamado de pacientes, cobros y reportes.",
    recommendedPlan: "CLINICA",
  },
  kinesiologia: {
    label: "Kinesiología",
    title: "Software para kinesiólogos",
    description:
      "Pensado para la kinesiología: planes de tratamiento, seguimiento de sesiones, biblioteca de ejercicios y turnos online para tus pacientes.",
    // Disciplina, no tamaño: el plan depende de cuántos atienden (la página muestra la escalera con la vertical Kine).
    recommendedPlan: null,
  },
  osteopatia: {
    label: "Osteopatía",
    title: "Software para osteópatas",
    description:
      "Para osteópatas: agenda, turnos online, historia clínica con la ficha de cada sesión, planes de tratamiento y terapia manual.",
    recommendedPlan: null,
  },
};

/**
 * Página de un bloque que todavía no existe (AYU, SIT), con `noindex` y fuera del sitemap (ver «`indexable` manda»
 * arriba). Al prenderla, su bloque cambia el spread por `indexable: true` y el `sitemap` anotado al lado.
 */
const NOINDEX_UNTIL_BLOCK = { indexable: false, sitemap: null } as const;

const STATIC_ROUTES: readonly MarketingRoute[] = [
  {
    path: "/",
    kind: "home",
    label: "Inicio",
    // La home pone la marca adelante (`brandFirst` en `routeMetadataInput`).
    title: "sistema de turnos para tu consultorio",
    description:
      "Agenda, turnos online, historia clínica, planes, cobros y caja para profesionales independientes, consultorios y clínicas.",
    indexable: true,
    sitemap: { priority: 1, changeFrequency: "weekly" },
    parent: null,
    block: "WEB",
    ga4: "exact",
  },
  {
    path: FUNCIONALIDADES_PATH,
    kind: "funcionalidades",
    label: "Funcionalidades",
    title: "Funcionalidades",
    description: `Todo lo que hace ${BRAND_NAME}: agenda, turnero online, historia clínica, planes y ejercicios, cobros, caja, reportes y portal del paciente.`,
    indexable: true,
    sitemap: { priority: 0.9, changeFrequency: "monthly" },
    parent: "/",
    block: "WEB",
    ga4: "exact",
  },
  {
    path: PRECIOS_PATH,
    kind: "precios",
    label: "Precios",
    title: "Precios y planes",
    description:
      "Planes para un profesional solo, un consultorio con equipo o una clínica. Compará qué incluye cada uno y elegí el tuyo.",
    indexable: true,
    sitemap: { priority: 0.9, changeFrequency: "weekly" },
    parent: "/",
    block: "WEB",
    ga4: "exact",
  },
  {
    path: SEGURIDAD_PATH,
    kind: "seguridad",
    label: "Seguridad",
    title: "Seguridad y datos de tus pacientes",
    description:
      "Cómo se cuidan los datos de tu consultorio: quién ve la historia clínica, permisos por rol y cómo te llevás tus datos cuando quieras.",
    indexable: true,
    sitemap: { priority: 0.6, changeFrequency: "monthly" },
    parent: "/",
    block: "WEB",
    ga4: "exact",
  },
  {
    path: AYUDA_PATH,
    kind: "ayuda",
    label: "Ayuda",
    title: "Centro de ayuda",
    description: `Guías paso a paso para usar ${BRAND_NAME} según tu rol: agenda, turnero, historia clínica, cobros y portal del paciente.`,
    // AYU: sitemap { priority: 0.7, changeFrequency: "weekly" }.
    ...NOINDEX_UNTIL_BLOCK,
    parent: "/",
    block: "AYU",
    // Los artículos (`/ayuda/<area>/<slug>`, `/ayuda/rol/<rol>`) los lista AYU-1 desde `lib/ayuda/`: acá va el árbol.
    ga4: "subtree",
  },
  {
    path: CONSULTORIOS_PATH,
    kind: "consultorios",
    label: "Consultorios",
    title: "Consultorios que atienden con turnos online",
    description: `Consultorios y profesionales que atienden con ${BRAND_NAME}. Encontrá el tuyo y sacá tu turno online.`,
    // SIT-WEB (corrida 6): la página existe. La página se pone `noindex` sola con menos de `SHOWCASE_INDEX_MIN` (3)
    // consultorios listados (Q-4) y `app/sitemap.ts` la saca con la misma regla.
    indexable: true,
    sitemap: { priority: 0.6, changeFrequency: "weekly" },
    parent: "/",
    // SIT (§2c): página de consultorios clientes con permiso propio. `/consultorios/<slug>` es del directorio (DIR).
    block: "SIT",
    // §5.8: no se miden los sitios de los consultorios; la lista es de ellos, no un paso del embudo.
    ga4: false,
  },
  {
    path: "/contacto",
    kind: "contacto",
    label: "Contacto",
    title: "Contacto",
    description:
      "Escribinos por dudas sobre los planes, para pedir el sitio web de tu consultorio o si necesitás ayuda con tu cuenta.",
    indexable: true,
    sitemap: { priority: 0.3, changeFrequency: "yearly" },
    parent: "/",
    block: "existente",
    ga4: "exact",
  },
  {
    path: TERMS_PATH,
    kind: "legal",
    label: "Términos y condiciones",
    title: "Términos y condiciones",
    description: `Términos y condiciones para usar ${BRAND_NAME}, tanto en tu consultorio como siendo paciente.`,
    indexable: true,
    sitemap: { priority: 0.2, changeFrequency: "yearly" },
    parent: "/",
    block: "existente",
    ga4: false,
  },
  {
    path: PRIVACY_PATH,
    kind: "legal",
    label: "Política de privacidad",
    title: "Política de privacidad",
    description: `Política de privacidad de ${BRAND_NAME}: qué datos se tratan, para qué y cómo ejercer tus derechos sobre ellos.`,
    indexable: true,
    sitemap: { priority: 0.2, changeFrequency: "yearly" },
    parent: "/",
    block: "existente",
    ga4: false,
  },
  {
    path: CONDICIONES_PATH,
    kind: "legal",
    label: "Condiciones de contratación",
    title: "Condiciones de contratación",
    description:
      "Precios finales de cada plan, prueba gratis, pago anual, oferta lanzamiento, cómo dar de baja la suscripción y el botón de arrepentimiento.",
    // Indexable y en el sitemap: es la página que cita el pie («Botón de arrepentimiento», «Darme de baja») y la que
    // tiene que encontrar quien busca cómo cancelar. Cambia con los precios (Plataforma › Precios): `monthly`.
    indexable: true,
    sitemap: { priority: 0.3, changeFrequency: "monthly" },
    parent: "/",
    block: "WEB",
    // Como los otros legales: no es un paso del embudo.
    ga4: false,
  },
  {
    path: "/login",
    kind: "acceso",
    label: "Ingresar",
    title: "Ingresar",
    description: `Ingresá a tu cuenta de ${BRAND_NAME} para ver tu agenda, tus pacientes y todo tu consultorio.`,
    indexable: true,
    sitemap: { priority: 0.3, changeFrequency: "yearly" },
    parent: "/",
    block: "existente",
    // §5.8: del login se entra a la app; GA4 no va (barrera 4: navegación dura al salir del embudo).
    ga4: false,
  },
  {
    path: "/signup",
    kind: "alta",
    label: "Probar gratis",
    title: "Creá la cuenta de tu consultorio",
    description:
      "Creá la cuenta de tu consultorio sin tarjeta y empezá a cargar tu agenda, tus pacientes y tu turnero online.",
    indexable: true,
    sitemap: { priority: 0.5, changeFrequency: "yearly" },
    parent: "/",
    block: "existente",
    ga4: "exact",
  },
  {
    path: "/onboarding",
    kind: "alta",
    label: "Primeros pasos",
    title: "Configurá tu consultorio",
    description:
      "Primeros pasos después de crear tu cuenta: los datos del consultorio, tu equipo y tus servicios para empezar a dar turnos.",
    // Detrás de sesión (robots lo bloquea): no se indexa.
    indexable: false,
    sitemap: null,
    parent: null,
    block: "existente",
    // GA4-MNT (decisión de Martin, 21-nov): GA4 mide SOLO el sitio público y el alta (`/signup`). `/onboarding` es
    // detrás de sesión y sale de la lista blanca (y de `GA4_CSP_ROUTES`); `[GA-GA4-MNT1]` lo fija.
    ga4: false,
  },
];

const MODULE_ROUTES: readonly MarketingRoute[] = MODULE_SLUGS.map((slug): MarketingRoute => {
  const m = MODULES[slug];
  return {
    path: modulePath(slug),
    kind: "modulo",
    label: m.label,
    title: m.title,
    description: m.description,
    indexable: true,
    sitemap: { priority: 0.8, changeFrequency: "monthly" },
    parent: FUNCIONALIDADES_PATH,
    block: "WEB",
    ga4: "exact",
    slug,
    modules: m.modules,
    vertical: m.vertical,
  };
});

const SEGMENT_ROUTES: readonly MarketingRoute[] = SEGMENT_SLUGS.map((slug): MarketingRoute => {
  const s = SEGMENTS[slug];
  return {
    path: segmentPath(slug),
    kind: "segmento",
    label: s.label,
    title: s.title,
    description: s.description,
    indexable: true,
    sitemap: { priority: 0.8, changeFrequency: "monthly" },
    // `/para` no tiene página propia (§5.7): las migas cuelgan de la home.
    parent: "/",
    block: "WEB",
    ga4: "exact",
    slug,
    recommendedPlan: s.recommendedPlan,
  };
});

/** Todas las rutas públicas del sitio de la marca, en orden de menú. */
export const MARKETING_ROUTES: readonly MarketingRoute[] = [
  STATIC_ROUTES[0],
  STATIC_ROUTES[1],
  ...MODULE_ROUTES,
  ...SEGMENT_ROUTES,
  ...STATIC_ROUTES.slice(2),
];

const BY_PATH = new Map<string, MarketingRoute>(MARKETING_ROUTES.map((r) => [r.path, r]));

/** Ruta registrada o `undefined`. */
export function findMarketingRoute(path: string): MarketingRoute | undefined {
  return BY_PATH.get(path);
}

/** Ruta registrada; tira si no existe (para páginas: un path mal escrito rompe el build, no publica metadata vacía). */
export function marketingRoute(path: MarketingPath): MarketingRoute {
  const r = BY_PATH.get(path);
  if (!r) throw new Error(`[marketing/routes] ruta no registrada: ${path}`);
  return r;
}

export const moduleRoutes = (): readonly MarketingRoute[] => MODULE_ROUTES;
export const segmentRoutes = (): readonly MarketingRoute[] => SEGMENT_ROUTES;

/** Para `generateStaticParams` de `/funcionalidades/[modulo]` y `/para/[tipo]`. */
export const moduleStaticParams = (): { modulo: ModuleSlug }[] => MODULE_SLUGS.map((modulo) => ({ modulo }));
export const segmentStaticParams = (): { tipo: SegmentSlug }[] => SEGMENT_SLUGS.map((tipo) => ({ tipo }));

export const isModuleSlug = (s: string): s is ModuleSlug => (MODULE_SLUGS as readonly string[]).includes(s);
export const isSegmentSlug = (s: string): s is SegmentSlug => (SEGMENT_SLUGS as readonly string[]).includes(s);

/** Migas desde la home hasta `path` (incluida). `[]` si la ruta no está registrada. */
export function breadcrumbTrail(path: string): { name: string; path: MarketingPath }[] {
  const out: { name: string; path: MarketingPath }[] = [];
  let cur = BY_PATH.get(path);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.path)) {
    seen.add(cur.path);
    out.unshift({ name: cur.label, path: cur.path });
    cur = cur.parent ? BY_PATH.get(cur.parent) : undefined;
  }
  if (out.length > 0 && out[0].path !== "/") {
    const home = BY_PATH.get("/");
    if (home) out.unshift({ name: home.label, path: home.path });
  }
  return out;
}

/** Entradas del sitemap (paths relativos; SEO-1 les pone el origen y filtra las que todavía no tienen página). */
export function sitemapEntries(): { path: MarketingPath; priority: number; changeFrequency: ChangeFrequency; block: MarketingBlock }[] {
  return MARKETING_ROUTES.filter((r) => r.indexable && r.sitemap !== null).map((r) => ({
    path: r.path,
    priority: r.sitemap!.priority,
    changeFrequency: r.sitemap!.changeFrequency,
    block: r.block,
  }));
}

/** Lista blanca de GA4 (§5.8 barrera 1), con el tipo de página para el `page_view`. */
export function ga4Routes(): { path: MarketingPath; subtree: boolean; pageType: MarketingPageKind }[] {
  return MARKETING_ROUTES.filter((r) => r.ga4 !== false).map((r) => ({
    path: r.path,
    subtree: r.ga4 === "subtree",
    pageType: r.kind,
  }));
}

/**
 * ¿GA4 puede medir este pathname? Exacto o subárbol de una ruta habilitada. Recibe el pathname SIN consulta ni hash.
 * El subárbol exige el separador (`/ayuda/…`, no `/ayudas`).
 */
export function isGa4Path(pathname: string): boolean {
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return ga4Routes().some((r) => p === r.path || (r.subtree && p.startsWith(`${r.path}/`)));
}

/** Insumo de `pageMetadata` para una ruta registrada (la home lleva la marca adelante). */
export function routeMetadataInput(path: MarketingPath): {
  path: MarketingPath;
  title: string;
  description: string;
  noindex: boolean;
  brandFirst: boolean;
} {
  const r = marketingRoute(path);
  return { path: r.path, title: r.title, description: r.description, noindex: !r.indexable, brandFirst: r.kind === "home" };
}
