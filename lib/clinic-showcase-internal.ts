import "server-only";
/**
 * GA · SIT-SHOW (corrida 6, W1b; §4.4 y §4.10 del diseño, C-SIT17): loader de `/consultorios`. UNA entrada global del
 * data cache (`clinic-showcase:v1`, tags `global:directory` + `global:sites`, 10 min), molde de
 * `lib/clinic-site-internal.ts`:
 *   • `import "server-only"` y NO `"use server"`: un export de `"use server"` es invocable como action anónima.
 *   • Canal service (BYPASSRLS): visitante anónimo, sin Actor. Cada sentencia filtra a mano por los consultorios que
 *     ya prendieron el permiso; `TenantSite` tiene FORCE RLS y el canal de la app no la vería sin GUC.
 *   • Tres sentencias para toda la lista: permisos (`TenantSite`), consultorios (`Tenant`) y la sede principal
 *     activa (`Location`). Sin cookies ni headers (dentro de `unstable_cache` rompen el ISR).
 *   • Los `select` no traen teléfono, mail, WhatsApp, descripción ni nada de profesionales; lo que se colara igual lo
 *     descarta `assembleShowcase`, que copia campo por campo.
 *   • No depende de `directoryListed` ni de `DIRECTORY_MODE` (C-SIT17): `/consultorios` no es el directorio.
 *
 * Quién entra (C-SIT17), con las reglas de siempre y no con copias: `sitePublishable` (C-SIT13: el solo lectura no
 * despublica), `isPublicTurneroOpen` (switch + acceso efectivo), `isTenantBlocked(tenantAccessFor(…))` con el modo
 * REAL (suspendido o dado de baja con cualquier `TENANT_ACCESS_ENFORCEMENT`) y slug con forma de sede y no reservado.
 *
 * Revalidan `global:sites`: `setShowcaseListing` y la moderación de Plataforma (después del commit), y todo lo que ya
 * revalidaba la sede (switch, contacto, ciclo de vida del consultorio vía `tenantEntitlementTags` → `global:directory`).
 */
import { unstable_cache } from "next/cache";
// No-Actor surface (lista pública, anónima) → service channel (BYPASSRLS). See lib/db.ts#prismaService.
import { prismaService as prisma } from "@/lib/db";
import { CLINIC_SITES_TAG, DIRECTORY_TAG } from "@/lib/cache-tags";
import { PUBLIC_BOOKING_SWITCH_SELECT, isPublicTurneroOpen } from "@/lib/public-booking-internal";
import { RESERVED_SLUGS } from "@/lib/onboarding-logic";
import { isTenantBlocked, tenantAccessFor } from "@/lib/tenant-access";
import { isSiteSlugShape, sitePublishable } from "@/lib/clinic-site-logic";
import {
  SHOWCASE_CACHE_KEY,
  assembleShowcase,
  expandShowcase,
  type ClinicShowcase,
  type CompactShowcase,
  type ShowcaseCandidate,
} from "@/lib/clinic-showcase-logic";

/** Arma la lista SIN cache. La usan `getClinicShowcase` y el test de integración (función real). */
export async function buildClinicShowcase(now: Date = new Date()): Promise<CompactShowcase> {
  // 1. Permiso prendido y sin moderación. El resto de las condiciones se mira con la fila del consultorio.
  const sites = await prisma.tenantSite.findMany({
    where: { showcaseListed: true, showcaseHiddenAt: null },
    select: { tenantId: true, showcaseLabel: true },
  });
  if (sites.length === 0) return assembleShowcase([], now);
  const ids = sites.map((s) => s.tenantId);

  // 2 y 3. `tenantId` a mano: canal sin RLS.
  const [tenants, locations] = await Promise.all([
    prisma.tenant.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        slug: true,
        name: true,
        siteEnabled: true,
        logoStorageKey: true,
        logoUpdatedAt: true,
        ...PUBLIC_BOOKING_SWITCH_SELECT,
      },
    }),
    prisma.location.findMany({
      where: { tenantId: { in: ids }, active: true },
      select: { tenantId: true, city: true, province: true },
      // La principal primero, como la sede y el turnero.
      orderBy: [{ isPrimary: "desc" }, { sortOrder: "asc" }, { name: "asc" }],
    }),
  ]);

  const labelOf = new Map(sites.map((s) => [s.tenantId, s.showcaseLabel]));
  const placeOf = new Map<string, { city: string | null; province: string | null }>();
  for (const l of locations) if (!placeOf.has(l.tenantId)) placeOf.set(l.tenantId, { city: l.city, province: l.province });

  const cands: ShowcaseCandidate[] = tenants.map((t) => ({
    slug: t.slug,
    name: t.name,
    vertical: t.vertical,
    listed: true,
    hidden: false,
    blocked: isTenantBlocked(tenantAccessFor(t, now).mode),
    reservedOrInvalidSlug: !isSiteSlugShape(t.slug) || RESERVED_SLUGS.has(t.slug),
    sitePublished: sitePublishable(t, now),
    turneroOpen: isPublicTurneroOpen(t, now),
    label: labelOf.get(t.id) ?? null,
    logoStorageKey: t.logoStorageKey,
    logoUpdatedAt: t.logoUpdatedAt,
    city: placeOf.get(t.id)?.city ?? null,
    province: placeOf.get(t.id)?.province ?? null,
  }));
  return assembleShowcase(cands, now);
}

const cachedShowcase = unstable_cache(async () => buildClinicShowcase(new Date()), [SHOWCASE_CACHE_KEY], {
  tags: [DIRECTORY_TAG, CLINIC_SITES_TAG],
  revalidate: 600,
});

/** La lista de `/consultorios` (DTO cerrado). La página es ISR de 600 s, `force-static`. */
export async function getClinicShowcase(): Promise<ClinicShowcase> {
  return expandShowcase(await cachedShowcase());
}
