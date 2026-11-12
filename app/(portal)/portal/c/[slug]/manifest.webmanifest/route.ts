import { WEB_MANIFEST_CONTENT_TYPE, buildClinicPortalManifest } from "@/lib/portal-pwa";
import { loadClinicPwaBrand } from "@/lib/portal-pwa-internal";

/**
 * PP-PWA (§33 §5.1 «PWA por consultorio», D-PP-16): manifest de la PWA de UN consultorio,
 * `/portal/c/<slug>/manifest.webmanifest`. Nombre y colores del consultorio, íconos de su logo o de sus iniciales
 * (`./../icons/[name]`), `id` `/portal/c/<slug>/`. Forma y por qué del scope: `lib/portal-pwa.ts`.
 *
 * - Solo consultorios ACTIVOS (`loadClinicPwaBrand`): inexistente, alias, reservado, suspendido o de baja → 404 (sin
 *   manifest el navegador no ofrece instalar; el portal de ese consultorio tampoco se usa).
 * - Sin sesión y fuera del matcher de `middleware.ts` (como el del staff): el manifest no depende de quién lo pide y
 *   no lleva PHI (nombre y paleta son públicos, los muestran la sede y el turnero).
 * - Cache: 1 h en navegador y CDN (`s-maxage`, sin él el edge de Vercel no guarda la respuesta de una función). Un
 *   cambio de nombre o paleta tarda a lo sumo eso; los íconos cambian de URL (`?v=`). 404 cacheado 1 min, como el logo
 *   de la sede: lo repetido no consulta la base y un consultorio que se reactiva no queda colgado.
 */
export const dynamic = "force-dynamic";

const OK_CACHE = "public, max-age=3600, s-maxage=3600";
const NOT_FOUND_CACHE = "public, max-age=60, s-maxage=60";

export async function GET(_req: Request, ctx: { params: { slug: string } }): Promise<Response> {
  const brand = await loadClinicPwaBrand(ctx.params?.slug);
  if (!brand) return new Response(null, { status: 404, headers: { "cache-control": NOT_FOUND_CACHE } });
  return new Response(JSON.stringify(buildClinicPortalManifest(brand)), {
    headers: { "content-type": WEB_MANIFEST_CONTENT_TYPE, "cache-control": OK_CACHE },
  });
}
