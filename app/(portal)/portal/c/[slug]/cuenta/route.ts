import { clinicPayments } from "@/lib/portal-paths";

export const dynamic = "force-dynamic";

/**
 * [PP-UI-PAY] §5.5: el «Estado de cuenta» de ES4 pasa a la pestaña «Pagos» (`/portal/c/<slug>/pagos`). Esta URL queda
 * como alias (`portalLegacyRedirect`, K-NAV) porque los mails y los links guardados de ES4 apuntan acá.
 *
 * Un route handler y no una page con `permanentRedirect`: una page corre DENTRO del layout del consultorio (identidad,
 * contexto, incorporación: ~10 sentencias) solo para redirigir, y el redirect de una page que ya empezó a transmitir el
 * layout llega como redirect del cliente (en el E2E abortaba la navegación). Acá es un 308 HTTP limpio, sin leer nada
 * ni confirmar que el consultorio exista: la page de Pagos (con su layout) decide ingreso, 404 o contenido. La tarjeta
 * «Avisos por WhatsApp» que vivía acá pasó al Perfil del consultorio (UI-PERFIL).
 */
export function GET(req: Request, { params }: { params: { slug: string } }): Response {
  return new Response(null, {
    status: 308,
    headers: { Location: new URL(clinicPayments(params.slug), req.url).toString(), "Cache-Control": "no-store" },
  });
}
