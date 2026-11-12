import { clinicPayments } from "@/lib/portal-paths";

export const dynamic = "force-dynamic";

/**
 * [PP-UI-PAY] `clinicPlanPayment(slug)` (`/pagos/plan`, K-NAV) existe como URL de «Pagar el plan». La hoja vive en la
 * tarjeta del plan de Pagos (D-PP-18: una hoja con las opciones), así que esta URL solo lleva ahí. Sin esto caería en
 * `pagos/[id]` como un comprobante «plan» y daría 404.
 *
 * [PP-W4F3] W4R-3: route handler y no page, con el mismo molde que `cuenta/route.ts`. La page con `redirect()` corría
 * bajo el layout y el `loading.tsx` del consultorio: el redirect llegaba después de transmitir el layout, como redirect
 * del cliente o meta refresh (lo que abortaba la navegación en el E2E de `cuenta`). Acá es un 308 HTTP limpio, sin leer
 * nada: la page de Pagos (con su layout) decide ingreso, 404 o contenido.
 */
export function GET(req: Request, { params }: { params: { slug: string } }): Response {
  return new Response(null, {
    status: 308,
    headers: { Location: new URL(clinicPayments(params.slug), req.url).toString(), "Cache-Control": "no-store" },
  });
}
