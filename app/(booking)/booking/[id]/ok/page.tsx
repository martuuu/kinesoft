import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getPublicBookingStatus } from "@/lib/public-booking-read-internal";
import { confirmReturnedPayment, loadPublicPayRetry, returnedPaymentId } from "@/lib/public-booking-return-internal";
import { BookingResult } from "@/components/booking/booking-result";

export const dynamic = "force-dynamic";
// [VX2-d2] Página de UN turno (id en la URL): no se indexa.
export const metadata: Metadata = { title: "Turno confirmado", robots: { index: false, follow: false } };

export default async function BookingOkPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams?: Record<string, string | string[] | undefined>;
}) {
  // CF4 (E2, TPX): MP vuelve acá antes que el webhook. Con el `payment_id` de la URL el server CONSULTA el pago a MP y
  // confirma por el camino del webhook (idempotente); la URL nunca decide. Después se lee el estado ya resuelto.
  await confirmReturnedPayment(params.id, returnedPaymentId(searchParams));
  // BC3 C-AUS10 (AUS-TRN-H7): solo esta página pide el aviso de la política del profesional (+1 sentencia); `/pending`,
  // `/failed` y el poller (`/api/booking/[id]/status`) no.
  const status = await getPublicBookingStatus(params.id, { policyNotice: true });
  if (!status) notFound();
  const retry = await loadPublicPayRetry(params.id);
  return <BookingResult initial={status} variant="ok" retry={retry} />;
}
