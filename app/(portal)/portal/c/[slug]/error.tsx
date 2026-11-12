"use client";

/**
 * [PP-ZF2-1] (ZB-3) Error de cualquier pantalla del consultorio que no tenga el suyo (Inicio, Turnos, detalle,
 * reprogramar, Pagos, Perfil): queda DENTRO del layout del consultorio (marca, paleta y barra), no sube al
 * `app/(portal)/error.tsx` con el `Button` del workspace. Molde de `tratamiento/error.tsx`: reporta una vez (BO1-D) y da
 * «Probar de nuevo» (`reset`). Un error del LAYOUT (no de la page) no llega acá: ese sí lo atrapa `(portal)/error.tsx`.
 */
import { useEffect } from "react";
import { reportClientError } from "@/lib/client-error-report";
import { ClinicErrorState } from "@/components/portal/clinic/clinic-error-state";

export default function ClinicError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    reportClientError(error, { kind: "portal" });
  }, [error]);
  return <ClinicErrorState onRetry={reset} digest={error?.digest} />;
}
