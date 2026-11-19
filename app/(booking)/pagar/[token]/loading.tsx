import { BookingFrame } from "@/components/booking/booking-unavailable";
import { PageSkeleton, Skel } from "@/components/ui/skeleton";

/**
 * [GA LOAD-SKL] Esqueleto de `/pagar/[token]` (el link de pago). La página arma su marco (`BookingFrame`, sin layout
 * en `(booking)`); acá va angosto y con el logo de la app porque el consultorio todavía no se conoce. Forma de
 * `PayLinkView`: ícono de estado, título, bajada, el detalle (monto, concepto, vence) y el botón de pagar.
 *
 * Seguro con loading: la página no tira `notFound()` ni `redirect()` (un token inválido o vencido se RENDERIZA como
 * «unavailable»). Server-safe y sin providers: cumple el guard de superficies públicas. `[GA-LOAD-SKL1]`.
 */
export default function PagarLoading() {
  return (
    <BookingFrame narrow>
      <PageSkeleton label="Cargando el link de pago">
        <div aria-hidden="true" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
          <Skel w={56} h={56} r={999} />
          <Skel w={220} h={24} style={{ maxWidth: "100%" }} />
          <Skel w="80%" h={12} />
        </div>
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} aria-hidden="true" style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
            <Skel w={90} h={12} />
            <Skel w={`${36 - i * 6}%`} h={14} />
          </div>
        ))}
        <Skel h={48} r={999} />
      </PageSkeleton>
    </BookingFrame>
  );
}
