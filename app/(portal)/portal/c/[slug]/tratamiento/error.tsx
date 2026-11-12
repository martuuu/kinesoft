"use client";

/**
 * [PP-UI-TRT] Error de la pantalla (dentro del marco del consultorio). Como `RouteError`: reporta una vez (BO1-D) y da
 * «Probar de nuevo» (`reset`), pero sin el `Button` del workspace (superficie pública, presupuesto del portal).
 */
import { useEffect } from "react";
import { reportClientError } from "@/lib/client-error-report";
import { TreatmentErrorState } from "@/components/portal/treatment/treatment-error-state";

export default function TreatmentError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    reportClientError(error, { kind: "portal" });
  }, [error]);
  return <TreatmentErrorState onRetry={reset} digest={error?.digest} />;
}
