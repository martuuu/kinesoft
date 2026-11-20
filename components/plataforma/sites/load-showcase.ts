import "server-only";
/**
 * GA · SIT-UP (corrida 6, W2b; §4.10, C-SIT17): lectura de Plataforma › Sitios, «Consultorios listados». No es una
 * server action (sin "use server": no tiene por qué ser invocable con un POST desde el browser); la llama la página.
 *
 * Lista los consultorios que prendieron el permiso de `/consultorios` o que Plataforma ocultó (los demás no son asunto
 * de la moderación), con su estado de hoy. «Aparece» sale de la MISMA función que arma la lista pública
 * (`buildClinicShowcase`, sin cache): así el superadmin ve exactamente lo que ve un visitante, sin copiar las reglas.
 *
 * Seguridad: `requirePlatformAdmin("platform.read")` primero (canal service, BYPASSRLS: es la única barrera); DTO
 * cerrado armado campo por campo; sin teléfonos, mails ni profesionales.
 */
import { prismaService } from "@/lib/db";
import { requirePlatformAdmin } from "@/lib/platform-actor";
import { buildClinicShowcase } from "@/lib/clinic-showcase-internal";
import type { ShowcaseAdminRow } from "@/components/plataforma/sites/site-grant-logic";

export const SHOWCASE_ADMIN_LIMIT = 300;

const collator = new Intl.Collator("es", { sensitivity: "base", numeric: true });

export async function loadShowcaseAdmin(now: Date = new Date()): Promise<{ rows: ShowcaseAdminRow[]; truncated: boolean }> {
  await requirePlatformAdmin("platform.read");
  const sites = await prismaService.tenantSite.findMany({
    where: { OR: [{ showcaseListed: true }, { showcaseHiddenAt: { not: null } }] },
    select: {
      tenantId: true,
      showcaseListed: true,
      showcaseListedAt: true,
      showcaseLabel: true,
      showcaseHiddenAt: true,
      showcaseHiddenReason: true,
    },
    orderBy: { tenantId: "asc" },
    take: SHOWCASE_ADMIN_LIMIT + 1,
  });
  const truncated = sites.length > SHOWCASE_ADMIN_LIMIT;
  const page = sites.slice(0, SHOWCASE_ADMIN_LIMIT);
  if (page.length === 0) return { rows: [], truncated: false };

  const [tenants, publicList] = await Promise.all([
    prismaService.tenant.findMany({ where: { id: { in: page.map((s) => s.tenantId) } }, select: { id: true, name: true, slug: true } }),
    buildClinicShowcase(now),
  ]);
  const tenantOf = new Map(tenants.map((t) => [t.id, t]));
  const visibleSlugs = new Set(publicList.rows.map((r) => r[0]));

  const rows: ShowcaseAdminRow[] = [];
  for (const s of page) {
    const t = tenantOf.get(s.tenantId);
    if (!t) continue;
    rows.push({
      tenantId: t.id,
      name: t.name,
      slug: t.slug,
      listed: s.showcaseListed,
      listedAt: s.showcaseListedAt?.toISOString() ?? null,
      label: s.showcaseLabel,
      hidden: s.showcaseHiddenAt ? { at: s.showcaseHiddenAt.toISOString(), reason: s.showcaseHiddenReason ?? "" } : null,
      visible: visibleSlugs.has(t.slug),
    });
  }
  rows.sort((a, b) => collator.compare(a.name, b.name) || (a.slug < b.slug ? -1 : 1));
  return { rows, truncated };
}
