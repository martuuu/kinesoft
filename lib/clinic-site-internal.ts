import "server-only";
/**
 * CF3 (SD-K, §30 D-CF3-9/D-CF3-10): loader de la sede digital `/<slug>`. UNA entrada de data cache global
 * (`clinic-site:snapshot:v4`; v2 = CF3 SD-U suma paleta y horarios por profesional; v3 = CF3b PH-S suma `photoUrl` por
 * profesional; v4 = GA SIT-SNAP suma nivel, variante, estilo, Instagram, «Antes de venir», indicaciones por sede y las
 * fotos únicas; tags `global:directory` + `global:sites`, 10 min) con todas las sedes publicables y sus alias; la
 * página, el sitemap y el redirect de `/consultorios/<slug>` leen de acá y filtran en memoria.
 *
 * GA SIT-SNAP (corrida 6, W1b; C-SIT1, C-SIT3, C-SIT4, C-SIT13, §4.4 de `wip-20/ga-c6-design.md`):
 *   • Índice + detalle (C-SIT4). El índice (esta entrada global) lleva lo de siempre + lo nuevo que pesa poco; el
 *     DETALLE de un Sitio (presentaciones, extractos de servicios y galería) va en su propia entrada por slug
 *     (`clinic-site:rich:v1` + slug) y se pide SOLO para un slug que ya está en el índice con nivel Sitio. Por qué: el
 *     data cache de Next 14 no guarda entradas de más de 2 MB y no avisa (R-10); 200 sitios con 5 presentaciones de 400
 *     caracteres y 10 extractos de 200 lo empujaban cerca del tope.
 *   • El índice suma TRES sentencias para todas las sedes (`TenantSite`, `TenantSiteGrant`, `TenantSiteImage` de tipo
 *     único) y nada más: `saasPlan` y `arrivalNote` van en `select` que ya existían ([GA-SIT-SNAP7]).
 *   • El nivel se calcula (`siteTierFor`, C-SIT1): ninguna columna lo guarda. La bonificación anual cuenta solo con la
 *     suscripción al día (`publicSurfacesOpenFor`, modo EFECTIVO) y fuera de Individual.
 *   • Gate de publicación = `sitePublishable` (C-SIT13), con el modo REAL: el solo lectura por falta de pago ya NO
 *     despublica (§2c: «quien ya tiene el Sitio lo sigue mostrando»); suspendido y dado de baja siguen dando 404. Antes
 *     era `publicSurfacesOpenFor`, que con `enforce` daba 404 al solo lectura. El turnero sí sigue cerrado en solo
 *     lectura con `enforce` (`isPublicTurneroOpen` no cambia): `online.bookingOpen = false` y sin profesionales.
 *   • Recorte ANTES de cachear (C-SIT3): lo hace `assembleClinicSite`; lo que el nivel, el estilo o un interruptor no
 *     muestran no entra en ninguna entrada del cache.
 *
 * Por qué así (molde de `lib/directory-internal.ts`):
 *   • `import "server-only"` y NO `"use server"`: un export de `"use server"` es invocable como action anónima desde
 *     cualquier cliente. El snapshot no es un endpoint.
 *   • UNA entrada global y no una por slug: `/<slug>` es el primer nivel del sitio, así que cualquier URL basura
 *     (`/wp-admin`, `/xyz123`) cae en la página. Con una entrada por slug cada basura distinta sería una entrada de
 *     cache y ≈ 10 queries contra la base; acá es un lookup en memoria. El slug se valida ANTES de leer el cache. El
 *     detalle por slug no reabre eso: solo se pide para un slug que ya está en el índice con nivel Sitio.
 *   • Quién es reservable lo decide `getPublicClinic` (la misma regla que el turnero y el directorio, DIR-D14): switch
 *     EV0, acceso BO2-D, membresía aceptada, rol clínico, sin suspender, switch por profesional, ≥ 1 servicio enabled
 *     + PUBLIC. Lo que la sede suma (precios por profesional, `showPublicPrice`, OS, logo, frase) se lee acá.
 *   • Canal service (BYPASSRLS): visitante anónimo, sin Actor. Cada query filtra a mano por los tenants que ya pasaron
 *     el gate.
 *   • Sin cookies ni headers: dentro de `unstable_cache` una lectura dinámica rompe el ISR de la página.
 *   • Los `select` no traen email (ni `publicEmail`), notas, WhatsApp ni teléfono de profesionales, ni userId. Lo que
 *     igual entrara lo descarta `assembleClinicSite`, que copia campo por campo al DTO cerrado.
 */
import { unstable_cache } from "next/cache";
// No-Actor surface (sede pública, anónima) → service channel (BYPASSRLS). See lib/db.ts#prismaService.
import { prismaService as prisma } from "@/lib/db";
import { DIRECTORY_TAG } from "@/lib/cache-tags";
import { getPublicClinic } from "@/lib/public-booking-read-internal";
import {
  PUBLIC_BOOKING_SWITCH_SELECT,
  isPublicTurneroOpen,
  publicSurfacesOpenFor,
} from "@/lib/public-booking-internal";
import { toARDateKey } from "@/lib/datetime-ar";
import { publicOpeningRanges, type OpeningRange } from "@/lib/opening-hours-summary";
import {
  CLINIC_SITES_TAG,
  assembleClinicSite,
  clinicSiteRichOf,
  compactClinicSite,
  isSiteSlugShape,
  lookupClinicSite,
  sitePublishable,
  siteSlugsOf,
  withClinicSiteRich,
  type ClinicSiteImageInput,
  type ClinicSiteInsurerInput,
} from "@/lib/clinic-site-logic";
import {
  TENANT_SITE_DEFAULTS,
  type ClinicSite,
  type ClinicSiteLookup,
  type ClinicSiteRich,
  type ClinicSiteSnapshot,
  type TenantSiteSettings,
} from "@/lib/clinic-site-types";
import { siteTierFor, type SiteGrantRow, type SiteTier } from "@/lib/site-tier";
import type { SaasPlan } from "@prisma/client";

export { CLINIC_SITES_TAG };

/** Sedes resueltas en paralelo por tanda: 4 × ~8 queries de `getPublicClinic` no acapara el pool del canal service. */
const SITE_BATCH = 4;

async function mapInBatches<T, R>(items: T[], size: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

/** Lo del consultorio que lee el loader (las columnas del acceso vienen en `PUBLIC_BOOKING_SWITCH_SELECT`). */
const SITE_TENANT_SELECT = {
  id: true,
  slug: true,
  name: true,
  siteEnabled: true,
  palette: true,
  // SD-U: red de seguridad del motor para el profesional sin franjas (como `getPublicClinic`).
  businessHoursStart: true,
  businessHoursEnd: true,
  siteTagline: true,
  publicDescription: true,
  phone: true,
  whatsapp: true,
  logoStorageKey: true,
  logoUpdatedAt: true,
  // GA SIT-SNAP (C-SIT1): la bonificación anual no cuenta en Individual.
  saasPlan: true,
  ...PUBLIC_BOOKING_SWITCH_SELECT,
} as const;

/** Lo de `TenantSite` que usa el DTO (sin el pedido, el nonce ni `showcase*`: no viajan, §4.3). */
export const TENANT_SITE_SETTINGS_SELECT = {
  tenantId: true,
  baseLayout: true,
  template: true,
  instagram: true,
  visitNote: true,
  showPractitioners: true,
  showBios: true,
  showServices: true,
  showServiceDescriptions: true,
  showHours: true,
  showLocations: true,
  showCoverages: true,
  showVisitNote: true,
  showGallery: true,
  showPrices: true,
} as const;

/** Fila de `TenantSite` → configuración del armado (sin fila = los DEFAULT de M42: la tabla es perezosa). */
export function tenantSiteSettingsOf(row: (TenantSiteSettings & { tenantId?: string }) | null | undefined): TenantSiteSettings {
  if (!row) return TENANT_SITE_DEFAULTS;
  const { tenantId: _omit, ...cfg } = row;
  return cfg;
}

export const SITE_GRANT_SELECT = { tenantId: true, source: true, startsAt: true, endsAt: true, revokedAt: true } as const;

/**
 * Nivel efectivo de UN consultorio (C-SIT1): `subscriptionCurrent` con el modo EFECTIVO (`publicSurfacesOpenFor`),
 * así la bonificación «se cae el mismo día que el acceso» y no antes. Lo usan el loader y la ruta de fotos.
 */
export function siteTierOfTenant(
  t: Parameters<typeof publicSurfacesOpenFor>[0] & { saasPlan: SaasPlan },
  grants: ReadonlyArray<SiteGrantRow>,
  now: Date
): SiteTier {
  return siteTierFor(grants, now, { saasPlan: t.saasPlan, subscriptionCurrent: publicSurfacesOpenFor(t, now) });
}

type SiteTenantRow = Awaited<ReturnType<typeof readSiteTenants>>[number];

function readSiteTenants(where: { siteEnabled: true; slug?: string }) {
  return prisma.tenant.findMany({ where, select: SITE_TENANT_SELECT, orderBy: { slug: "asc" } });
}

/**
 * Arma las sedes (ya publicables) completas. `rich = false` (el índice): fotos de tipo único, sin presentaciones ni
 * galería (no se leen: no hay sentencia ni columna de más). `rich = true` (el detalle de UN Sitio): la presentación
 * va en el mismo `select` de `Practitioner` que ya existía y la galería en la misma lectura de `TenantSiteImage`.
 */
async function assembleSites(tenants: SiteTenantRow[], now: Date, rich: boolean): Promise<ClinicSite[]> {
  if (tenants.length === 0) return [];
  // Reservables = `getPublicClinic` (null con el turnero apagado: la sede igual existe, sin profesionales).
  const clinics = await mapInBatches(tenants, SITE_BATCH, async (t) =>
    isPublicTurneroOpen(t, now) ? getPublicClinic(t.slug) : null
  );
  const tenantIds = tenants.map((t) => t.id);
  const practitionerIds = clinics.flatMap((c) => c?.practitioners.map((p) => p.id) ?? []);

  // Lo que la sede suma al turnero: 6 queries de CF3 (la 7.ª, los alias, solo la necesita el índice) + 3 de GA
  // SIT-SNAP, para todas las sedes. `tenantId` a mano: canal sin RLS.
  const [locations, insurers, particulars, pros, prices, schedules, siteRows, grants, imageRows] = await Promise.all([
    prisma.location.findMany({
      where: { tenantId: { in: tenantIds }, active: true },
      select: { tenantId: true, name: true, address: true, addressLine2: true, city: true, province: true, arrivalNote: true },
      // Mismo orden que `getPublicClinic`: la principal primero.
      orderBy: [{ isPrimary: "desc" }, { sortOrder: "asc" }, { name: "asc" }],
    }),
    // OS activas, sin montos. Nombre del catálogo si está vinculada y vigente (como el directorio).
    prisma.insurer.findMany({
      where: { tenantId: { in: tenantIds }, active: true, isParticular: false },
      select: { id: true, tenantId: true, name: true, payer: { select: { name: true, archivedAt: true } } },
    }),
    // Copago de Particular, aunque la fila esté inactiva: la misma lectura que `getParticularCopagoCents` (AUDIT §5.5).
    prisma.insurer.findMany({
      where: { tenantId: { in: tenantIds }, isParticular: true },
      select: { tenantId: true, copagoCents: true },
    }),
    practitionerIds.length
      ? prisma.practitioner.findMany({
          where: { id: { in: practitionerIds }, tenantId: { in: tenantIds } },
          // GA SIT-SNAP: la presentación (`Practitioner.bio`, C6-H6) solo en el detalle.
          select: { id: true, showPublicPrice: true, ...(rich ? { bio: true } : {}) },
        })
      : [],
    practitionerIds.length
      ? prisma.practitionerService.findMany({
          where: { practitionerId: { in: practitionerIds }, tenantId: { in: tenantIds }, priceCents: { not: null } },
          select: { practitionerId: true, serviceId: true, priceCents: true },
        })
      : [],
    // SD-U («Quién atiende cada día»): TODAS las franjas de los reservables (también de sedes inactivas y con cualquier
    // vigencia), como `getPublicClinic`: «tiene alguna franja» decide la red de seguridad. Solo día y horario: sin sede,
    // sala ni nada del profesional.
    practitionerIds.length
      ? prisma.practitionerSchedule.findMany({
          where: { tenantId: { in: tenantIds }, practitionerId: { in: practitionerIds } },
          select: {
            practitionerId: true,
            dow: true,
            startMin: true,
            endMin: true,
            validFrom: true,
            validUntil: true,
            location: { select: { active: true } },
          },
        })
      : [],
    // GA SIT-SNAP (1/3): configuración del sitio (perezosa: sin fila = los DEFAULT).
    prisma.tenantSite.findMany({ where: { tenantId: { in: tenantIds } }, select: TENANT_SITE_SETTINGS_SELECT }),
    // GA SIT-SNAP (2/3): otorgamientos sin revocar (un revocado nunca cuenta; el vencido lo descarta `grantLive`).
    prisma.tenantSiteGrant.findMany({ where: { tenantId: { in: tenantIds }, revokedAt: null }, select: SITE_GRANT_SELECT }),
    // GA SIT-SNAP (3/3): fotos. El índice solo las únicas (lateral y portada); la galería, en el detalle. Sin las claves
    // de Storage: no viajan (C-SIT7), las resuelve la ruta de fotos con su propio lookup.
    prisma.tenantSiteImage.findMany({
      where: { tenantId: { in: tenantIds }, ...(rich ? {} : { kind: { in: ["BASE_SIDE", "COVER"] } }) },
      select: { id: true, tenantId: true, kind: true, position: true, width: true, height: true, focusX: true, focusY: true, caption: true },
    }),
  ]);
  const today = toARDateKey(now);

  const showPublicPrice: Record<string, boolean> = Object.fromEntries(pros.map((p) => [p.id, p.showPublicPrice]));
  const practitionerBios: Record<string, string | null> = rich
    ? Object.fromEntries(pros.map((p) => [p.id, (p as { bio?: string | null }).bio ?? null]))
    : {};
  const practitionerPrices: Record<string, number> = {};
  for (const r of prices) if (r.priceCents != null) practitionerPrices[`${r.practitionerId}:${r.serviceId}`] = r.priceCents;

  return tenants.map((t, i) => {
    const clinic = clinics[i];
    const practitionerHours: Record<string, OpeningRange[]> = {};
    for (const p of clinic?.practitioners ?? []) {
      practitionerHours[p.id] = publicOpeningRanges({
        practitionerIds: [p.id],
        rows: schedules
          .filter((r) => r.practitionerId === p.id)
          .map((r) => ({ ...r, locationActive: r.location.active })),
        tenant: t,
      });
    }
    const tenantInsurers: ClinicSiteInsurerInput[] = insurers
      .filter((x) => x.tenantId === t.id)
      .map((x) => ({
        id: x.id,
        name: x.payer && x.payer.archivedAt === null ? x.payer.name : x.name,
        isParticular: false,
      }));
    const images: ClinicSiteImageInput[] = imageRows.filter((x) => x.tenantId === t.id);
    // `Service.description` ya la trae `getPublicClinic` (es pública en el turnero): 0 sentencias. Solo en el detalle.
    const serviceDescriptions: Record<string, string | null> = rich
      ? Object.fromEntries((clinic?.services ?? []).map((svc) => [svc.id, svc.description ?? null]))
      : {};
    return assembleClinicSite({
      tenant: {
        slug: t.slug,
        name: t.name,
        palette: t.palette,
        siteTagline: t.siteTagline,
        publicDescription: t.publicDescription,
        phone: t.phone,
        whatsapp: t.whatsapp,
        logoStorageKey: t.logoStorageKey,
        logoUpdatedAt: t.logoUpdatedAt,
      },
      clinic,
      locations: locations.filter((l) => l.tenantId === t.id),
      insurers: tenantInsurers,
      showPublicPrice,
      practitionerPrices,
      particularCopagoCents: particulars.find((p) => p.tenantId === t.id)?.copagoCents ?? null,
      practitionerHours,
      today,
      tier: siteTierOfTenant(t, grants.filter((g) => g.tenantId === t.id), now),
      site: tenantSiteSettingsOf(siteRows.find((r) => r.tenantId === t.id)),
      images,
      practitionerBios,
      serviceDescriptions,
    });
  });
}

/** Arma el snapshot SIN caché. Lo usan `getClinicSiteSnapshot` y el test de integración (función real). */
export async function buildClinicSiteSnapshot(now: Date = new Date()): Promise<ClinicSiteSnapshot> {
  // 1. Opt-in del consultorio (D-CF3-10, nace apagado) + C-SIT13 (`sitePublishable`: slug con forma y no reservado —un
  //    slug reservado tiene la sede tapada por una ruta fija de la app, `pre.M22.reservedSlugs`— y el consultorio sin
  //    suspender ni dar de baja; el solo lectura NO despublica).
  const candidates = await readSiteTenants({ siteEnabled: true });
  const tenants = candidates.filter((t) => sitePublishable(t, now));
  if (tenants.length === 0) return { version: 1, builtAt: now.toISOString(), sites: [], aliases: {} };

  const [full, aliases] = await Promise.all([
    assembleSites(tenants, now, false),
    // `TenantSlugAlias` es SERVICE_ONLY (BO2-D): el slug viejo redirige a la sede vigente.
    prisma.tenantSlugAlias.findMany({ where: { tenantId: { in: tenants.map((t) => t.id) } }, select: { slug: true, tenantId: true } }),
  ]);
  const sites = full.map(compactClinicSite);
  const slugById = new Map(tenants.map((t) => [t.id, t.slug]));
  const aliasMap: Record<string, string> = {};
  for (const a of aliases) {
    const target = slugById.get(a.tenantId);
    if (target && isSiteSlugShape(a.slug)) aliasMap[a.slug] = target;
  }
  return { version: 1, builtAt: now.toISOString(), sites, aliases: aliasMap };
}

/**
 * GA SIT-SNAP (C-SIT4): el DETALLE de UN Sitio, SIN caché. null si el slug no es una sede publicable o si hoy está en
 * Base (el detalle de un Sitio caído no se arma). Re-chequea el gate él mismo: no confía en quien lo llame.
 */
export async function buildClinicSiteRich(slug: string, now: Date = new Date()): Promise<ClinicSiteRich | null> {
  if (typeof slug !== "string" || !isSiteSlugShape(slug)) return null;
  const tenants = (await readSiteTenants({ siteEnabled: true, slug })).filter((t) => sitePublishable(t, now));
  if (tenants.length !== 1) return null;
  const [site] = await assembleSites(tenants, now, true);
  return site ? clinicSiteRichOf(site) : null;
}

/**
 * Entrada del data cache. La invalidan `revalidateTag(DIRECTORY_TAG)` (todo lo que cambia quién es reservable, vía
 * `tenantEntitlementTags` y los escritores del directorio) y `revalidateTag(CLINIC_SITES_TAG)` (lo propio de la sede,
 * los otorgamientos y las fotos), siempre DESPUÉS del commit. Sin revalidar, a los 10 minutos.
 */
const getClinicSiteSnapshotCached = unstable_cache(
  async () => buildClinicSiteSnapshot(),
  // v4 (GA SIT-SNAP): la forma compacta suma nivel, variante, estilo, Instagram, «Antes de venir», `arrivalNote` y las
  // fotos únicas; una entrada v3 vieja no los trae (y `expandClinicSite` la leería como el clásico de antes).
  ["clinic-site:snapshot:v4"],
  { tags: [DIRECTORY_TAG, CLINIC_SITES_TAG], revalidate: 600 }
);

/** El detalle por slug (la clave lleva el slug como argumento). Mismos tags y vida que el índice. */
const getClinicSiteRichCached = unstable_cache(
  async (slug: string) => buildClinicSiteRich(slug),
  ["clinic-site:rich:v1"],
  { tags: [DIRECTORY_TAG, CLINIC_SITES_TAG], revalidate: 600 }
);

/**
 * Sede pública por slug: el DTO cerrado, `{ redirectTo }` (alias viejo o mayúsculas → `permanentRedirect`) o null
 * (404 estático): inexistente, `siteEnabled` apagado, consultorio suspendido/de baja o slug reservado.
 * La forma del slug se valida antes de tocar el cache. El detalle se pide SOLO para una sede del índice en nivel Sitio
 * (C-SIT4): un slug basura, un alias o una sede Base no crean entradas de detalle.
 */
export async function getClinicSite(slug: string): Promise<ClinicSiteLookup> {
  if (typeof slug !== "string" || !isSiteSlugShape(slug.toLowerCase())) return null;
  const found = lookupClinicSite(await getClinicSiteSnapshotCached(), slug);
  if (!found || "redirectTo" in found || found.tier !== "sitio") return found;
  return withClinicSiteRich(found, await getClinicSiteRichCached(found.slug));
}

/** Slugs de las sedes publicadas, para `app/sitemap.ts` (D-CF3-10: prendida = indexable y en el sitemap). */
export async function listEnabledSiteSlugs(): Promise<string[]> {
  return siteSlugsOf(await getClinicSiteSnapshotCached());
}
