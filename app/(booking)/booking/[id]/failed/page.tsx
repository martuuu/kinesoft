import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getPublicBookingStatus } from "@/lib/public-booking-read-internal";
import { confirmReturnedPayment, loadPublicPayRetry, returnedPaymentId } from "@/lib/public-booking-return-internal";
import { BookingResult } from "@/components/booking/booking-result";

export const dynamic = "force-dynamic";
// [VX2-d2] Página de UN turno (id en la URL): no se indexa.
export const metadata: Metadata = { title: "Pago no completado", robots: { index: false, follow: false } };

export default async function BookingFailedPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams?: Record<string, string | string[] | undefined>;
}) {
  // CF5 (F6, PUB): MP también vuelve acá con `?payment_id=` (rechazado, o «en proceso» si lo está revisando). Antes de
  // leer el estado se CONSULTA ese pago por el camino del webhook (como `/ok`): con un pago en revisión el cobro queda
  // AUTHORIZED y la pantalla deja de ofrecer «Intentar de nuevo» (sería un segundo pago, [CF5-PUB1]). La URL no decide.
  await confirmReturnedPayment(params.id, returnedPaymentId(searchParams));
  const status = await getPublicBookingStatus(params.id);
  if (!status) notFound();
  // CF4 (E2, TPX): «Te quedan N min para pagar» + «Intentar de nuevo» (la MISMA reserva) o «Elegir otro horario».
  const retry = await loadPublicPayRetry(params.id);
  // CF5 (H-PUB-1): `/pagar` vuelve con `?verify=1` cuando no pudo verificar el pago con Mercado Pago.
  return <BookingResult initial={status} variant="failed" retry={retry} verifyUnavailable={searchParams?.verify === "1"} />;
}
