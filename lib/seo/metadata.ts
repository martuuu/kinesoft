/**
 * [GA SEO-K · plan «GA» §5.7] `pageMetadata`: la `Metadata` de Next de cada página pública del sitio de la marca.
 *
 * Por qué existe: hoy `metadataBase` vive solo en `app/page.tsx` (sin él, Next arma `og:url`/`og:image` con
 * localhost) y cada página escribe a mano su canónica, su OG y su Twitter. Con las ~20 páginas nuevas de GA eso es
 * una canónica olvidada o un OG con el título de otra página. Acá sale todo de un solo lugar:
 *   • `metadataBase` y la canónica ABSOLUTA desde `NEXT_PUBLIC_APP_URL` (el `env` parseado, igual que la landing, el
 *     sitemap y robots). El dominio canónico de prod es `https://www.consultorio-online.com`: lo fija la variable en
 *     Vercel, no este archivo (confirmar el `www` es tarea de Martin, §5.7).
 *   • Título con la marca de `lib/brand.ts`: `<título> · <marca>` (o `<marca>: <título>` en la home). Va como
 *     `title.absolute` para que el template del root (`%s · <marca>`) no la duplique, y el mismo texto va a OG y Twitter.
 *   • `noindex` → `robots: { index: false, follow: true }` (los links de la página se siguen igual).
 *
 * La imagen para compartir (Next 14.2, `resolve-metadata.js` `mergeStaticMetadata`): un `opengraph-image.tsx` de un
 * segmento solo se usa si la metadata de ESE nivel no trae `openGraph.images`; y si una página hija define `openGraph`
 * sin `images`, la imagen del root NO se hereda (el objeto se reemplaza entero). Por eso:
 *   • sin `ogImage` → la imagen del root (`/opengraph-image`) va explícita, así ninguna página queda sin imagen;
 *   • `ogImage: "segment-file"` → no se pone `images`: la página tiene su propio `opengraph-image.tsx` (la home, y las
 *     que WEB sume con «imagen para compartir por página»);
 *   • `ogImage: { src, alt }` → esa imagen.
 * Twitter no lleva `images`: Next las completa desde OG.
 */
import type { Metadata } from "next";
import { env } from "@/lib/env";
import { BRAND_NAME } from "@/lib/brand";
import { routeMetadataInput, type MarketingPath } from "@/lib/marketing/routes";

/** Imagen del root (`app/opengraph-image.tsx`, 1200×630). */
export const DEFAULT_OG_IMAGE = { src: "/opengraph-image", alt: BRAND_NAME, width: 1200, height: 630 } as const;

export type OgImageInput = { src: string; alt?: string; width?: number; height?: number } | "segment-file";

export type PageMetadataInput = {
  /** Path canónico, empieza con `/`, sin consulta ni hash. */
  path: string;
  /** Título SIN la marca. */
  title: string;
  description: string;
  noindex?: boolean;
  ogImage?: OgImageInput;
  /** Home: `<marca>: <título>` en vez de `<título> · <marca>`. */
  brandFirst?: boolean;
  /** `article` para los artículos de la ayuda; el resto `website`. */
  ogType?: "website" | "article";
};

/** Origen del sitio (`https://www.consultorio-online.com` en prod), sin barra final. */
export function siteOrigin(baseUrl: string = env.NEXT_PUBLIC_APP_URL): string {
  return new URL(baseUrl).origin;
}

/** URL absoluta de un path del sitio. */
export function absoluteUrl(path: string, baseUrl: string = env.NEXT_PUBLIC_APP_URL): string {
  return new URL(path, `${siteOrigin(baseUrl)}/`).toString();
}

/** Título completo con la marca. */
export function formatPageTitle(title: string, brandFirst = false): string {
  const t = title.trim();
  if (brandFirst) return `${BRAND_NAME}: ${t}`;
  return `${t.charAt(0).toUpperCase()}${t.slice(1)} · ${BRAND_NAME}`;
}

function assertPath(path: string): void {
  if (!path.startsWith("/") || /[?#]/.test(path) || (path.length > 1 && path.endsWith("/"))) {
    throw new Error(`[seo/metadata] path canónico inválido: ${path}`);
  }
}

/**
 * `Metadata` completa de una página pública. Pura salvo el default de `baseUrl` (el env); los tests lo pasan.
 */
export function pageMetadata(input: PageMetadataInput, baseUrl: string = env.NEXT_PUBLIC_APP_URL): Metadata {
  assertPath(input.path);
  const origin = siteOrigin(baseUrl);
  const url = absoluteUrl(input.path, origin);
  const fullTitle = formatPageTitle(input.title, input.brandFirst);
  const description = input.description.trim();

  const og = input.ogImage ?? DEFAULT_OG_IMAGE;
  const images =
    og === "segment-file"
      ? undefined
      : [
          {
            url: absoluteUrl(og.src, origin),
            alt: og.alt ?? BRAND_NAME,
            ...(og.width ? { width: og.width } : {}),
            ...(og.height ? { height: og.height } : {}),
          },
        ];

  return {
    metadataBase: new URL(`${origin}/`),
    title: { absolute: fullTitle },
    description,
    alternates: { canonical: url },
    ...(input.noindex ? { robots: { index: false, follow: true } } : {}),
    openGraph: {
      type: input.ogType ?? "website",
      locale: "es_AR",
      siteName: BRAND_NAME,
      title: fullTitle,
      description,
      url,
      ...(images ? { images } : {}),
    },
    twitter: { card: "summary_large_image", title: fullTitle, description },
  };
}

/**
 * Atajo para las páginas del registro (`lib/marketing/routes.ts`): título, descripción, `noindex` y marca adelante
 * salen de la ruta; `overrides` deja a la página cambiar la imagen o un texto puntual sin salir del registro.
 */
export function marketingPageMetadata(
  path: MarketingPath,
  overrides: Partial<Omit<PageMetadataInput, "path">> = {},
  baseUrl: string = env.NEXT_PUBLIC_APP_URL
): Metadata {
  return pageMetadata({ ...routeMetadataInput(path), ...overrides }, baseUrl);
}
