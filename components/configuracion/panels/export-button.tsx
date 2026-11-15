"use client";

/**
 * CZ-EXP (CZ W1, ZA-8 de BC2; decisión 4 de Martin del 15-nov) · el botón «Descargar export» de Configuración.
 *
 * Antes era un `<a href="/api/consultorio/export" download>`. Desde CZ la ruta pide la 2FA prendida y el código fresco de
 * esta sesión (403 si falta), y una descarga es una navegación: el modal del código no tenía dónde engancharse. Ahora el
 * botón corre `confirmTenantExportStepUp` (solo `requireStepUp`) con `useStepUpAction`: si falta el código abre
 * «Confirmá que sos vos» (necesita el `StepUpProvider` que monta `ExportPanel`), deja la cookie de 10 min y reintenta;
 * sin 2FA abre el «Activá la verificación…» de siempre. Recién con `{ ok: true }` navega a la URL (`startExportDownload`).
 *
 * No usa `useSaveAction`: no es una escritura (no hay toast de «guardado» ni revalidación), y el hook exige
 * `ToastProvider`; el panel se renderiza también en tests sin providers. Cumple lo mismo que importa: el botón se apaga
 * con `busy` desde el clic (sin doble descarga), cancelar el código no muestra nada (diseño §1a) y un error queda en un
 * `role="alert"`, nunca en el error boundary.
 *
 * La variante sin modal (para /suspendido, superficie pública) vive en `export-download.tsx`; este archivo importa de
 * allá, nunca al revés (ver la cabecera de ese archivo).
 */
import { useState, type CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import { STEP_UP_CANCELLED, useStepUpAction } from "@/components/account/step-up-modal";
import { EXPORT_COPY, confirmExportStepUp, exportHref, startExportDownload } from "./export-download";

export function ExportButton({
  tenantId,
  label,
  primary,
  marker,
  style,
}: {
  tenantId?: string | null;
  label: string;
  primary: boolean;
  /** `data-export-download`: el id del consultorio bloqueado; vacío = el consultorio activo (como el link de antes). */
  marker?: string;
  style?: CSSProperties;
}) {
  const runStepUp = useStepUpAction();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await runStepUp(confirmExportStepUp);
      if (r.ok) startExportDownload(exportHref(tenantId));
      // Cancelar el modal del código = sin feedback (diseño §1a, CF5-ZF2): no se descargó nada y la persona lo sabe.
      else if (r.error !== STEP_UP_CANCELLED) setError(r.error);
    } catch {
      setError(EXPORT_COPY.failed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <span style={{ display: "inline-grid", gap: 6, maxWidth: "100%" }}>
      <Button
        type="button"
        variant={primary ? "primary" : "ghost"}
        busy={busy}
        onClick={() => void go()}
        data-export-download={marker ?? ""}
        style={{ maxWidth: "100%", whiteSpace: "normal", ...style }}
      >
        {label}
      </Button>
      {error && (
        <span role="alert" style={{ color: "var(--danger-fg)", fontSize: 13, lineHeight: 1.4 }}>
          {error}
        </span>
      )}
    </span>
  );
}
