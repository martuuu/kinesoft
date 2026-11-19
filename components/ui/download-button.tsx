"use client";

import { useState, type ReactNode } from "react";
import { Button, type ButtonSize, type ButtonVariant } from "@/components/ui/button";

/**
 * [GA · LOAD-SUB] Botón que BAJA un archivo de una ruta del server (CSV de pacientes, Excel de Reportes, reporte del
 * import…) con «Preparando…» mientras el server lo arma (relevamiento LOAD-0 §2.e y §4.5; lo adoptan en W2 los 5 de
 * `downloadWithoutBusy`).
 *
 * Por qué `fetch` + blob y no `<a download>` / `target=_blank` / `window.open` (precedente: `components/fichas/
 * download.ts`, FC-3e2): con el link, el clic no muestra nada hasta que llega el archivo (y se repite), la pestaña en
 * blanco queda abierta, y un 413 / 429 / 503 navega a una página de texto plano o baja un archivo roto. Con `fetch` se
 * lee el status y se dice en castellano (`downloadErrorMessage`, el mismo que las fichas).
 *
 * **El código de la descarga se carga AL CLIC** (`import()`), no con la página: los mensajes y el parseo del nombre
 * viven en `ficha-share-download-logic` (que arrastra los copys de HC) y nada de eso hace falta para pintar el botón.
 * Así el botón no suma al first load más que su JSX (`[GA-LOAD-SUB5]`).
 *
 * Errores: si se pasa `onError` (p. ej. un toast de la pantalla), se le da el mensaje; si no, se muestra al lado del
 * botón en un `role="alert"` (sin depender de que haya un `ToastProvider` arriba).
 */
export type DownloadButtonProps = {
  /** Ruta que devuelve el archivo (`/api/…`). Mismo origen: viaja la cookie de sesión. */
  href: string;
  /** Nombre si el server no manda `Content-Disposition`. */
  filename: string;
  children: ReactNode;
  /** Texto mientras baja. */
  busyText?: ReactNode;
  /** `ghost` por default: una descarga es una acción secundaria de la pantalla. */
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  className?: string;
  disabled?: boolean;
  title?: string;
  "aria-label"?: string;
  onError?: (message: string) => void;
  onDone?: (filename: string) => void;
  /**
   * GA · 4b-ZF ([GA-4B-ZF-4]): status → mensaje propio de esta descarga, que pisa al de las fichas. El mapa por default
   * es el de C-FC7 (un 403 ahí es «no tenés acceso a esta nota»), que no corresponde a un CSV de pacientes.
   */
  statusMessages?: Partial<Record<number, string>>;
};

export function DownloadButton({
  href,
  filename,
  children,
  busyText = "Preparando…",
  variant = "ghost",
  onError,
  onDone,
  statusMessages,
  ...look
}: DownloadButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onClick = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await runDownload(href, filename, { statusMessages });
    setBusy(false);
    if (r.ok) onDone?.(r.filename);
    else if (onError) onError(r.error);
    else setError(r.error);
  };

  return (
    <>
      <Button type="button" variant={variant} {...look} busy={busy} busyText={busyText} onClick={onClick}>
        {children}
      </Button>
      {error ? (
        <span role="alert" style={{ color: "var(--danger-fg)", fontSize: "var(--fs-xs)" }}>
          {error}
        </span>
      ) : null}
    </>
  );
}

export type DownloadResult = { ok: true; filename: string } | { ok: false; error: string };

/** Lo que se carga al clic. Inyectable para el test (y para contar que NO se cargó antes del clic). */
export type DownloadRuntime = {
  downloadErrorMessage: (status: number, body: string | null) => string;
  filenameFromDisposition: (header: string | null, fallback: string) => string;
  networkError: string;
};

export function loadDownloadRuntime(): Promise<DownloadRuntime> {
  return Promise.all([
    import("@/components/fichas/ficha-share-download-logic"),
    import("@/components/fichas/fichas-copy"),
  ]).then(([logic, copy]) => ({
    downloadErrorMessage: logic.downloadErrorMessage,
    filenameFromDisposition: logic.filenameFromDisposition,
    networkError: copy.FICHA_CARD_COPY.downloadNetwork,
  }));
}

/** Por si el `import()` mismo falla (deploy nuevo con chunks viejos, sin red): no hay copy cargado todavía. */
const LOAD_FAILED = "No pudimos descargar el archivo. Revisá la conexión y probá de nuevo.";

export async function runDownload(
  href: string,
  fallbackName: string,
  deps: {
    fetch?: typeof fetch;
    save?: (blob: Blob, filename: string) => void;
    load?: () => Promise<DownloadRuntime>;
    statusMessages?: Partial<Record<number, string>>;
  } = {},
): Promise<DownloadResult> {
  let rt: DownloadRuntime;
  try {
    rt = await (deps.load ?? loadDownloadRuntime)();
  } catch {
    return { ok: false, error: LOAD_FAILED };
  }
  const doFetch = deps.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(href, { credentials: "same-origin", cache: "no-store" });
  } catch {
    return { ok: false, error: rt.networkError };
  }
  if (!res.ok) {
    let body: string | null = null;
    try {
      body = await res.text();
    } catch {
      body = null;
    }
    return { ok: false, error: deps.statusMessages?.[res.status] ?? rt.downloadErrorMessage(res.status, body) };
  }
  try {
    const blob = await res.blob();
    const name = rt.filenameFromDisposition(res.headers.get("Content-Disposition"), fallbackName);
    (deps.save ?? saveBlob)(blob, name);
    return { ok: true, filename: name };
  } catch {
    return { ok: false, error: rt.networkError };
  }
}

/**
 * Blob → descarga. El object URL se revoca después de un rato: revocarlo en el mismo turno que el click cancela la
 * descarga en Safari (mismo criterio que `fichas/download.ts`).
 */
function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
