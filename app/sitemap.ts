import type { MetadataRoute } from "next";
import { env } from "@/lib/env";
import { directoryMode } from "@/lib/directory-mode";
import { getDirectorySnapshot } from "@/lib/directory-internal";
import { listEnabledSiteSlugs } from "@/lib/clinic-site-internal";
import { sitemapEntries } from "@/lib/marketing/routes";
import { getClinicShowcase } from "@/lib/clinic-showcase-internal";
import { showcaseIndexable } from "@/lib/clinic-showcase-logic";

/**
 * BO1-D — `/sitemap.xml`: las páginas públicas fijas (landing, login, desde LG-P `/terminos` y `/privacidad`, y desde PV `/contacto`). Los turneros `/c/<slug>` quedan afuera a
 * propósito: listarlos es publicar qué consultorios usan la app, y eso es decisión del directorio (opt-in por
 * consultorio), no de este archivo.
 *
 * DIR-3b (C-DIR2): con `DIRECTORY_MODE=public` se suman `/profesionales`, cada perfil publicado y cada consultorio del
 * directorio, sacados del MISMO snapshot que leen las páginas (`getDirectorySnapshot`: opt-in + consentimiento +
 * reservable hoy). Así el sitemap nunca lista a alguien cuya página da 404, ni a un consultorio que no eligió aparecer.
 * Los paths son los canónicos del snapshot (`professionalPath`/`clinicPath` de `lib/directory-logic.ts`), los mismos
 * que las páginas ponen en `alternates.canonical`.
 *   • `off` y `preview`: exactamente lo de antes de DIR (preview es «accesible por link, fuera del sitemap», DIR-D22).
 *   • `revalidate = 600`: el mismo TTL que el snapshot; un retiro de consentimiento sale del sitemap en ≤ 10 min (la
 *     página ya da 404 en el próximo request por el tag).
 *   • Si el snapshot falla (base caída en el build o en una regeneración) se sirve lo fijo y se loguea: un sitemap sin
 *     el directorio es mejor que tirar el `next build` o un 500 en /sitemap.xml. Next reintenta a los 10 min.
 *   • Volumen: 200 consultorios × 5 profesionales ≈ 1.200 URLs, lejos del límite de 50.000 por sitemap.
 *
 * CF3 (SD-U, D-CF3-10): las sedes digitales `/<slug>` prendidas van SIEMPRE (no dependen de `DIRECTORY_MODE`: la sede
 * es opt-in propio del consultorio, `Tenant.siteEnabled`). Salen del snapshot de la página (`listEnabledSiteSlugs`:
 * prendida, superficies abiertas, slug no reservado), así nunca se lista una sede que da 404. Si ese snapshot falla, se
 * sirve el resto y se loguea (mismo criterio que el directorio).
 *
 * GA SEO-1 (plan «GA» §5.7, corrida 5): lo fijo sale del registro único de rutas públicas (`sitemapEntries()` de
 * `lib/marketing/routes.ts`: solo `indexable` con `sitemap`), en su orden y con su prioridad. Antes era una lista a mano
 * (landing, login, legales y contacto) que no veía las páginas nuevas del sitio de la marca. `/contacto` va pelado: sus
 * variantes `?motivo=`/`?plan=` dicen `noindex` en `generateMetadata`. `tests/unit/robots-sitemap.test.ts` exige que
 * cada entrada tenga su `page.tsx` en `app/` (nada de 404 en el sitemap) y que no haya consultas.
 */
export const revalidate = 600;

/**
 * GA SIT-WEB (corrida 6, Q-4): `/consultorios` entra al sitemap solo con ≥ `SHOWCASE_INDEX_MIN` consultorios listados,
 * la misma regla con la que la página se pone `noindex`. Si la lista no se puede leer, se saca (mismo criterio que el
 * directorio: un sitemap sin esa URL es mejor que tirar el build).
 */
async function showcaseInSitemap(): Promise<boolean> {
  try {
    return showcaseIndexable(await getClinicShowcase());
  } catch (err) {
    console.error("[sitemap] no se pudo leer /consultorios; se saca", err);
    return false;
  }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  const showcase = await showcaseInSitemap();
  const fixed: MetadataRoute.Sitemap = sitemapEntries()
    .filter((e) => e.path !== "/consultorios" || showcase)
    .map(({ path, priority, changeFrequency }) => ({
    url: path === "/" ? `${base}/` : `${base}${path}`,
    changeFrequency,
    priority,
  }));
  const siteSlugs = await enabledSiteSlugs();
  const sites = siteSlugs.map(
    (slug): MetadataRoute.Sitemap[number] => ({ url: `${base}/${slug}`, changeFrequency: "weekly", priority: 0.7 })
  );
  if (directoryMode() !== "public") return [...fixed, ...sites];
  // Con sede, `/consultorios/<slug>` tiene canonical `/<slug>`: el sitemap lista solo la canónica.
  const withSite = new Set(siteSlugs);

  try {
    const snap = await getDirectorySnapshot();
    return [
      ...fixed,
      ...sites,
      { url: `${base}/profesionales`, changeFrequency: "daily", priority: 0.8 },
      ...snap.professionals.map(
        (p): MetadataRoute.Sitemap[number] => ({ url: `${base}${p.path}`, changeFrequency: "weekly", priority: 0.6 })
      ),
      ...snap.clinics.filter((c) => !withSite.has(c.slug)).map(
        (c): MetadataRoute.Sitemap[number] => ({ url: `${base}${c.path}`, changeFrequency: "weekly", priority: 0.6 })
      ),
    ];
  } catch (err) {
    console.error("[sitemap] no se pudo leer el snapshot del directorio; se sirve solo lo fijo", err);
    return [...fixed, ...sites];
  }
}

/** CF3 (SD-U): slugs de las sedes prendidas (URL canónica `/<slug>`, la misma de `alternates.canonical`). */
async function enabledSiteSlugs(): Promise<string[]> {
  try {
    return await listEnabledSiteSlugs();
  } catch (err) {
    console.error("[sitemap] no se pudo leer el snapshot de las sedes; se sirve sin ellas", err);
    return [];
  }
}
