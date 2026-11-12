"use client";

/**
 * [PP-UI-HUB] Error de una page del hub (prototipo «Error (hub)», `design_source/pp0/hub.html`). Queda DENTRO del marco
 * (header y barra siguen: el layout cargó, falló la page), así el paciente puede ir a otra pestaña.
 *
 * Como `RouteError`: nunca muestra `error.message` (puede traer texto de la base), sí lo reporta una vez (BO1-D) y da
 * «Probar de nuevo» (`reset`). No usa `RouteError` porque arrastra el `Button` del workspace y el copy es otro.
 */
import { useEffect } from "react";
import { reportClientError } from "@/lib/client-error-report";
import { HubErrorState } from "@/components/portal/hub/hub-error-state";

export default function HubError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    reportClientError(error, { kind: "portal" });
  }, [error]);
  return <HubErrorState onRetry={reset} digest={error?.digest} />;
}
