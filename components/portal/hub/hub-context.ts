import "server-only";
/**
 * [PP-UI-HUB] Lecturas del hub memoizadas POR REQUEST (`cache()` de React).
 *
 * Por qué: el layout del hub (`app/(portal)/portal/(hub)/layout.tsx`) necesita el contexto para decidir el marco (con o
 * sin barra, con o sin `SwRegister`) y el manifest (`generateMetadata`, H-PWA-2), y la page de Inicio / Consultorios
 * necesita lo mismo para pintar. Sin el memo serían 3 × las 4 sentencias de `loadPortalHubContext` (presupuesto de
 * PP-ID: ≤ 4 por request). `cache()` solo vive dentro de un request de RSC: nunca comparte PHI entre pacientes (no es
 * `unstable_cache`, que el brief prohíbe con PHI).
 *
 * Las pages de Perfil y Ajustes (UI-PERFIL) pueden importar `loadHubContext` para no volver a leer.
 */
import { cache } from "react";
import { prismaService } from "@/lib/db";
import { loadPortalHubContext } from "@/lib/portal-identity-internal";
import { getVerifiedSessionUser } from "@/lib/session-user";
import { listPendingPortalLinkRequests } from "@/lib/portal-claim";

export const loadHubContext = cache(loadPortalHubContext);

/**
 * Nombre y email de quien mira (saludo, avatar, pie del riel, «con tu email …»). `getVerifiedSessionUser` ya está
 * memoizada por request y es la misma que usa `getPortalUser`: no suma idas a GoTrue.
 */
export const loadHubViewer = cache(async (): Promise<{ id: string; fullName: string | null; email: string } | null> => {
  const u = await getVerifiedSessionUser();
  if (!u?.email) return null;
  // W5-EA-1: el nombre que el paciente cargó en la incorporación manda sobre el de GoTrue (vacío con código, el de
  // Google con Google). Misma regla que la bienvenida. +1 lectura por PK, memoizada por request. Canal service: la
  // tabla es SERVICE_ONLY y la única barrera es el `userId` de la sesión verificada (nunca del navegador).
  const p = await prismaService.patientUserProfile.findUnique({ where: { userId: u.id }, select: { firstName: true } });
  return { id: u.id, fullName: p?.firstName?.trim() || u.fullName, email: u.email.toLowerCase() };
});

export type HubPendingLink = { slug: string; name: string };

/**
 * R1 (OTP#2): los pedidos de vínculo PENDING de la cuenta («Le pedimos a <Consultorio> que te vincule»), sin los de un
 * consultorio que ya aparece en el hub (ahí ya entra; el pedido de una segunda ficha lo resuelve el consultorio y no
 * hace falta inquietar al paciente) y uno por consultorio. +1 sentencia, solo en Inicio. Solo nombre y slug: nunca la
 * ficha ni el turno (lo garantiza `listPendingPortalLinkRequests`).
 */
export async function loadHubPendingLinks(userId: string, linkedSlugs: readonly string[]): Promise<HubPendingLink[]> {
  const rows = await listPendingPortalLinkRequests(userId);
  const seen = new Set(linkedSlugs);
  const out: HubPendingLink[] = [];
  for (const r of rows) {
    if (seen.has(r.tenantSlug)) continue;
    seen.add(r.tenantSlug);
    out.push({ slug: r.tenantSlug, name: r.tenantName });
  }
  return out;
}
