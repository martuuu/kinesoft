// load-ok: la página solo hace redirect() a «Mi perfil» del hub (no pinta nada); con loading.tsx iría en el stream (#310, AUDIT:3491).
import { redirect } from "next/navigation";
import { hubProfile } from "@/lib/portal-paths";

/*
 * [PP-UI-PERFIL] «Mis datos» (ES4 S24d) pasó al Perfil del hub (plan §33 §5.1, K-NAV `portalLegacyRedirect`): los links
 * viejos (mails, marcadores, la PWA instalada antes de PP) siguen andando. Lo que tenía esta página quedó repartido:
 *   - el pedido de cambio por consultorio → Perfil de cada consultorio (`/portal/c/<slug>/perfil`);
 *   - «Cerrar sesión» y «Cerrar sesión en todos lados» → Ajustes;
 *   - «Sacar un turno» → Consultorios del hub.
 */
export const dynamic = "force-dynamic";

// Async como el resto de las pages: quien la monta (la matriz de autorización del portal) espera una promesa y
// trata el NEXT_REDIRECT como un resultado más.
export default async function PortalMe(): Promise<never> {
  redirect(hubProfile());
}
