import { getTenantLedger } from "@/lib/platform-billing";
import { saasBillingMode } from "@/lib/env";
import { TenantLedgerView } from "@/components/plataforma/billing/ledger-view";
import { BillingModeNotice } from "@/components/plataforma/billing/billing-mode-notice";

export const dynamic = "force-dynamic";
export const metadata = { title: "Facturación · Consultorio · Plataforma" };

/**
 * /plataforma/consultorios/[id]/facturacion — ledger del consultorio (PL-3c): cargos y pagos, comprobantes a revisar,
 * «Registrar pago», condonar/anular y precio a medida. `getTenantLedger` re-chequea `requirePlatformAdmin` y devuelve
 * null para un id inexistente → el 404 lo da el layout (con la misma condición: el consultorio no existe).
 */
export default async function ConsultorioFacturacionPage({ params }: { params: { id: string } }) {
  const ledger = await getTenantLedger(params.id);
  // [GA LOAD-SKL] Sin `notFound()` acá: el 404 lo da `[id]/layout.tsx` con la misma condición (id mal formado o
  // consultorio inexistente; sin superadmin, `requirePlatformAdmin` tira). Ese layout NO queda fuera de un Suspense: lo
  // envuelven `consultorios/loading.tsx` y `plataforma/loading.tsx`, así que un id inválido responde su 404 dentro del
  // stream, como ya pasaba antes de `[id]/loading.tsx`. Lo que no se suma es un segundo `notFound()` bajo el Suspense
  // nuevo de `[id]/loading.tsx` (el patrón de React #310, AUDIT EJP-E2E-H1): `null` deja que mande el del layout.
  if (!ledger) return null;
  // MPS-4b: el modo decide qué partes de Mercado Pago, ajustes y re-anclaje se muestran (con `off`, nada a medio hacer).
  const mode = saasBillingMode();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <BillingModeNotice mode={mode} />
      <TenantLedgerView ledger={ledger} mode={mode} />
    </div>
  );
}
