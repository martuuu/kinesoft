import "server-only";
// No-Actor surface (manifest e íconos públicos del portal, sin sesión: el middleware no corre sobre ellos) → service
// channel (BYPASSRLS). See lib/db.ts#prismaService.
import { prismaService } from "@/lib/db";
import { TENANT_ACCESS_SELECT } from "@/lib/tenant-access";
import { isSiteSlugShape } from "@/lib/clinic-site-logic";
import { publicSurfacesOpenFor } from "@/lib/public-booking-internal";
import { RESERVED_SLUGS } from "@/lib/onboarding-logic";
import { clinicPwaBrandOf, type ClinicPwaBrand } from "@/lib/portal-pwa";

/**
 * PP-PWA: marca de un consultorio ACTIVO para su manifest y sus íconos. null (→ 404) si el slug no tiene forma, no
 * existe (un alias viejo también: la página redirige al vigente y el layout pide el manifest del vigente), es
 * reservado o el consultorio está suspendido / de baja.
 *
 * «Activo» = la MISMA regla que el logo del portal (`portalClinicLogoUrl`, D-PP-15): slug no reservado +
 * `publicSurfacesOpenFor` (no suspendido ni de baja; prueba vencida según el enforcement). Si una cambia, la otra
 * también (lo fija `tests/integration/pp-pwa.test.ts`). 1 sentencia por el índice único de `slug`; sin cache (como
 * `getTurneroLogoRef`): con cache, cada slug basura con forma válida dejaría una entrada. El CDN absorbe lo repetido
 * (Cache-Control de las rutas).
 *
 * `logoKey` (clave del objeto en Storage) es solo para la ruta de íconos: nunca sale en una respuesta ni en un log.
 */
export async function loadClinicPwaBrand(slug: string): Promise<(ClinicPwaBrand & { logoKey: string | null }) | null> {
  if (typeof slug !== "string" || !isSiteSlugShape(slug)) return null;
  const t = await prismaService.tenant.findUnique({
    where: { slug },
    select: { slug: true, name: true, palette: true, logoStorageKey: true, logoUpdatedAt: true, ...TENANT_ACCESS_SELECT },
  });
  if (!t || RESERVED_SLUGS.has(t.slug) || !publicSurfacesOpenFor(t)) return null;
  const brand = clinicPwaBrandOf(t);
  return { ...brand, logoKey: brand.logoVersion ? t.logoStorageKey : null };
}
