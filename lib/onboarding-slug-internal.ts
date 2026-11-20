import "server-only";

/**
 * GA · SLUG-UX (decisión de Martin del 20-nov, plan «GA», «Dirección pública»): ¿la dirección pública que eligió el
 * alta está libre? Y si no, 2 o 3 sugerencias que SÍ lo estén.
 *
 * Lo usan `checkOnboardingSlug` (el aviso en línea del paso Consultorio) y `saveOnboardingClinic` (la validación final
 * antes de crear). La lógica pura (normalización, reservados, candidatas, cuáles mostrar) vive en
 * `lib/onboarding-logic.ts`; acá solo está la consulta.
 *
 * Tomada = existe un `Tenant` con ese slug (cualquiera: activo, suspendido, dado de baja o con el alta abierta; un
 * consultorio no se borra, BC4) o un `TenantSlugAlias` (un slug VIEJO que sigue redirigiendo a su consultorio: si un alta
 * nueva lo tomara, los QR y links impresos llevarían a otro, BO-D9). Canal service: el tenant todavía no existe (no hay
 * GUC) y `TenantSlugAlias` es SERVICE_ONLY, igual que `freeSlugFor` (`lib/tenant-bootstrap.ts`).
 *
 * Oráculo: responde «libre/tomada» sobre la dirección pedida y sus candidatas, nada más (ni a quién pertenece). Es lo
 * mismo que ya dice abrir `/<slug>` en el navegador; el rate limit del caller acota el barrido.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import {
  normalizeSlug,
  pickSlugSuggestions,
  slugProblem,
  slugSuggestionCandidates,
  type SlugStatus,
} from "@/lib/onboarding-logic";

type Db = PrismaClient | Prisma.TransactionClient;

export type SlugAvailability = {
  /** La dirección normalizada (lo que se guardaría). */
  slug: string;
  status: SlugStatus;
  /** Libres y verificadas en la base; vacío si `status === "free"`. */
  suggestions: string[];
};

export async function slugAvailability(
  db: Db,
  requested: string,
  opts: { vertical?: "KINESIOLOGY" | "GENERAL" | null; city?: string | null } = {}
): Promise<SlugAvailability> {
  const slug = normalizeSlug(requested);
  const problem = slugProblem(slug);
  const candidates = slugSuggestionCandidates(slug, opts);
  // Una sola vuelta por tabla para la pedida y todas sus candidatas (≤ 23 slugs, por PK / único).
  const probe = problem ? candidates : [slug, ...candidates];
  const [tenants, aliases] = await Promise.all([
    db.tenant.findMany({ where: { slug: { in: probe } }, select: { slug: true } }),
    db.tenantSlugAlias.findMany({ where: { slug: { in: probe } }, select: { slug: true } }),
  ]);
  const taken = new Set([...tenants.map((t) => t.slug), ...aliases.map((a) => a.slug)]);
  const status: SlugStatus = problem ?? (taken.has(slug) ? "taken" : "free");
  return { slug, status, suggestions: status === "free" ? [] : pickSlugSuggestions(candidates, taken) };
}
