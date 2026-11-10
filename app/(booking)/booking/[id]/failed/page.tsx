import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getPublicBookingStatus } from "@/lib/public-booking-read-internal";
import { loadPublicPayRetry } from "@/lib/public-booking-return-internal";
import { BookingResult } from "@/components/booking/booking-result";

export const dynamic = "force-dynamic";
// [VX2-d2] Página de UN turno (id en la URL): no se indexa.
export const metadata: Metadata = { title: "Pago no completado", robots: { index: false, follow: false } };

export default async function BookingFailedPage({ params }: { params: { id: string } }) {
  const status = await getPublicBookingStatus(params.id);
  if (!status) notFound();
  // CF4 (E2, TPX): «Te quedan N min para pagar» + «Intentar de nuevo» (la MISMA reserva) o «Elegir otro horario».
  const retry = await loadPublicPayRetry(params.id);
  return <BookingResult initial={status} variant="failed" retry={retry} />;
}
