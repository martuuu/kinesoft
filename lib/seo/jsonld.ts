/**
 * [GA SEO-K · plan «GA» §5.7] Datos estructurados (schema.org, JSON-LD) del sitio de la marca. Constructores PUROS:
 * sin env, sin `next/*`, sin Prisma; el origen llega por parámetro (`siteOrigin()` de `lib/seo/metadata.ts`) y los
 * planes como `PublicPlan[]` ya leídos por la página (`getPublicPlanCatalog()`, que nunca tira).
 *
 * Reglas (las fija `[GA-SEO-K3]`/`[GA-SEO-K4]`):
 *   • Sin `aggregateRating`, `review` ni nada que parezca una valoración: no hay reseñas reales y el guard de claims
 *     (H-LAND) prohíbe inventarlas. Sin reseñas Google no muestra el «rich result» de SoftwareApplication; está bien:
 *     el marcado igual le dice qué es el producto, qué cuesta y de quién es.
 *   • Sin campos vacíos: todo pasa por `compact` (saca `undefined`, `null`, `""` y arrays vacíos). Un constructor que se
 *     queda sin contenido devuelve `null` (FAQ sin preguntas, migas sin ítems) y la página no emite el `<script>`.
 *   • Ofertas solo con precio: `priceCents === null` («Consultá», Libre «A medida») ⇒ ese plan no lleva `Offer`; si
 *     ninguno tiene precio, `offers` no se emite. El precio sale de centavos con aritmética entera (AGENTS §4).
 *   • Serialización: `jsonLdScript` del directorio (escapa `</script>`, `<`, `>`, `&`, U+2028/2029). No se reimplementa.
 *
 * Uso en una página (server component):
 *   <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdHtml(organizationJsonLd(o), …) }} />
 */
import { BRAND_NAME, BRAND_TAGLINE } from "@/lib/brand";
import { jsonLdScript } from "@/lib/directory-logic";
import type { PublicPlan } from "@/lib/saas-plans-public";

export const SCHEMA_CONTEXT = "https://schema.org";

export type JsonLdNode = { "@context": typeof SCHEMA_CONTEXT; "@type": string } & Record<string, unknown>;

/** Logo cuadrado para `Organization.logo` (Google pide ≥ 112 px y raster): el ícono del manifest. */
export const ORGANIZATION_LOGO_PATH = "/icons/icon-512.png";

const abs = (path: string, origin: string) => new URL(path, `${new URL(origin).origin}/`).toString();

function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);
}

/** Saca recursivamente lo vacío. Un objeto que queda sin claves (salvo `@type`) también se va. */
export function compact<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((v) => compact(v)).filter((v) => !isEmpty(v) && !isHollow(v)) as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const c = compact(v);
      if (!isEmpty(c) && !isHollow(c)) out[k] = c;
    }
    return out as T;
  }
  return value;
}

function isHollow(v: unknown): boolean {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const keys = Object.keys(v).filter((k) => k !== "@type" && k !== "@context");
  return keys.length === 0;
}

function node(type: string, body: Record<string, unknown>): JsonLdNode {
  return compact({ "@context": SCHEMA_CONTEXT, "@type": type, ...body }) as JsonLdNode;
}

/** `@id` estables para enlazar los nodos entre sí (la org es publisher del sitio y del software). */
export const orgId = (origin: string) => `${abs("/", origin)}#organization`;
export const websiteId = (origin: string) => `${abs("/", origin)}#website`;
export const softwareId = (origin: string) => `${abs("/", origin)}#software`;

/** Centavos → «12345.67» sin flotantes (schema.org quiere punto decimal y sin separador de miles). */
export function centsToSchemaPrice(cents: number): string {
  if (!Number.isInteger(cents) || cents < 0) throw new Error(`[seo/jsonld] precio inválido: ${cents}`);
  return `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

// ──────────────────────────────────────────────────────────────────────
// Constructores
// ──────────────────────────────────────────────────────────────────────

export type OrganizationInput = {
  origin: string;
  /** Email de soporte público (`NEXT_PUBLIC_SUPPORT_EMAIL`), si está. */
  email?: string | null;
  /** Perfiles oficiales (Instagram, etc.). Solo los que existen de verdad. */
  sameAs?: readonly string[];
};

export function organizationJsonLd(i: OrganizationInput): JsonLdNode {
  return node("Organization", {
    "@id": orgId(i.origin),
    name: BRAND_NAME,
    url: abs("/", i.origin),
    logo: abs(ORGANIZATION_LOGO_PATH, i.origin),
    description: BRAND_TAGLINE,
    areaServed: { "@type": "Country", name: "Argentina" },
    ...(i.email
      ? { contactPoint: { "@type": "ContactPoint", contactType: "customer support", email: i.email, availableLanguage: "es" } }
      : {}),
    sameAs: i.sameAs ? [...i.sameAs] : undefined,
  });
}

/** Sin `SearchAction`: el sitio no tiene buscador propio (el de la ayuda es por página, no por URL). */
export function websiteJsonLd(i: { origin: string }): JsonLdNode {
  return node("WebSite", {
    "@id": websiteId(i.origin),
    name: BRAND_NAME,
    url: abs("/", i.origin),
    inLanguage: "es-AR",
    publisher: { "@id": orgId(i.origin) },
  });
}

export type SoftwareApplicationInput = {
  origin: string;
  plans: readonly PublicPlan[];
  /** Descripción de la página (la meta descripción de la home o de /precios). */
  description: string;
  /** Página de precios a la que apuntan las ofertas. */
  offersPath?: string;
};

/** Una `Offer` por plan con precio (mensual, ARS). Sin precio ⇒ sin oferta. */
export function planOffers(plans: readonly PublicPlan[], origin: string, offersPath = "/precios"): Record<string, unknown>[] {
  return plans
    .filter((p) => p.priceCents !== null && p.period === "mes")
    .map((p) => {
      const price = centsToSchemaPrice(p.priceCents as number);
      return {
        "@type": "Offer",
        name: `Plan ${p.label}`,
        price,
        priceCurrency: "ARS",
        url: abs(offersPath, origin),
        availability: "https://schema.org/InStock",
        priceSpecification: {
          "@type": "UnitPriceSpecification",
          price,
          priceCurrency: "ARS",
          unitCode: "MON",
          referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode: "MON" },
        },
      };
    });
}

export function softwareApplicationJsonLd(i: SoftwareApplicationInput): JsonLdNode {
  const offers = planOffers(i.plans, i.origin, i.offersPath);
  return node("SoftwareApplication", {
    "@id": softwareId(i.origin),
    name: BRAND_NAME,
    url: abs("/", i.origin),
    description: i.description,
    applicationCategory: "BusinessApplication",
    applicationSubCategory: "Gestión de consultorios de salud",
    operatingSystem: "Web",
    inLanguage: "es-AR",
    publisher: { "@id": orgId(i.origin) },
    offers: offers.length > 0 ? offers : undefined,
  });
}

/** `FAQPage` desde `{q, a}` (la fuente es `faqItems()` de `components/landing/faq.tsx`). `null` si no queda ninguna. */
export function faqPageJsonLd(items: readonly { q: string; a: string }[]): JsonLdNode | null {
  const qs = items.filter((it) => it.q.trim() !== "" && it.a.trim() !== "");
  if (qs.length === 0) return null;
  return node("FAQPage", {
    mainEntity: qs.map((it) => ({
      "@type": "Question",
      name: it.q.trim(),
      acceptedAnswer: { "@type": "Answer", text: it.a.trim() },
    })),
  });
}

/** `BreadcrumbList` (usar con `breadcrumbTrail(path)` del registro). `null` con menos de dos niveles. */
export function breadcrumbJsonLd(trail: readonly { name: string; path: string }[], origin: string): JsonLdNode | null {
  if (trail.length < 2) return null;
  return node("BreadcrumbList", {
    itemListElement: trail.map((t, idx) => ({
      "@type": "ListItem",
      position: idx + 1,
      name: t.name,
      item: abs(t.path, origin),
    })),
  });
}

export type ArticleInput = {
  origin: string;
  path: string;
  headline: string;
  description?: string;
  /** ISO 8601 (`YYYY-MM-DD` alcanza). */
  datePublished?: string;
  dateModified?: string;
  imagePath?: string;
  /** `TechArticle` para la ayuda (pasos de uso del producto); `Article` para lo demás. */
  type?: "Article" | "TechArticle";
};

/** Artículo de la ayuda. Autor y editor = la organización (no se inventan autores). Titular ≤ 110 (Google). */
export function articleJsonLd(i: ArticleInput): JsonLdNode {
  const headline = i.headline.trim();
  return node(i.type ?? "TechArticle", {
    headline: headline.length > 110 ? `${headline.slice(0, 109).trimEnd()}…` : headline,
    description: i.description,
    url: abs(i.path, i.origin),
    mainEntityOfPage: abs(i.path, i.origin),
    inLanguage: "es-AR",
    datePublished: i.datePublished,
    dateModified: i.dateModified ?? i.datePublished,
    image: i.imagePath ? abs(i.imagePath, i.origin) : undefined,
    author: { "@type": "Organization", name: BRAND_NAME, url: abs("/", i.origin) },
    publisher: { "@id": orgId(i.origin) },
  });
}

/** `ItemList` (los consultorios de `/consultorios`, la lista de módulos). `null` si está vacía. */
export function itemListJsonLd(
  items: readonly { name: string; path: string }[],
  origin: string,
  name?: string
): JsonLdNode | null {
  const list = items.filter((it) => it.name.trim() !== "");
  if (list.length === 0) return null;
  return node("ItemList", {
    name,
    numberOfItems: list.length,
    itemListElement: list.map((it, idx) => ({
      "@type": "ListItem",
      position: idx + 1,
      name: it.name.trim(),
      url: abs(it.path, origin),
    })),
  });
}

// ──────────────────────────────────────────────────────────────────────
// Serialización
// ──────────────────────────────────────────────────────────────────────

/**
 * Junta los nodos en un solo bloque (`@graph` con un único `@context`) y lo serializa escapado con `jsonLdScript`.
 * Los `null` se ignoran; `""` si no queda ninguno (la página no emite el `<script>`).
 */
export function jsonLdHtml(...nodes: (JsonLdNode | null | undefined)[]): string {
  const list = nodes.filter((n): n is JsonLdNode => n != null);
  if (list.length === 0) return "";
  if (list.length === 1) return jsonLdScript(list[0]);
  const graph = list.map(({ "@context": _ctx, ...rest }) => rest);
  return jsonLdScript({ "@context": SCHEMA_CONTEXT, "@graph": graph });
}

export { jsonLdScript };
