"use client";

import { RouteError } from "@/components/ui/route-error";
import { BookingFrame } from "@/components/booking/booking-unavailable";

/**
 * [F1 INT W2, W2-REV-8] Error del link público `/e/<code>`. Sin este archivo lo agarraba el de `(booking)`, que dice
 * «No pudimos cargar la reserva»: a quien abre un ejercicio compartido por WhatsApp le hablaba de un turno. Mismo marco
 * que el turnero (el nombre del consultorio no se conoce acá) y texto neutro. A propósito NO usa `ExerciseLinkFrame`:
 * arrastraría `lib/exercise-share-types` (zod) al bundle de cliente del segmento. El pathname que reporta `RouteError`
 * sale con el código tapado (`scrubTokenPaths` → `/e/[token]`, W2-REV-4).
 */
export default function ExerciseLinkError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <BookingFrame narrow>
      <RouteError kind="booking" headingAs="h1" {...props} title="No pudimos cargar el ejercicio" />
    </BookingFrame>
  );
}
