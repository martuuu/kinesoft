"use client";

/**
 * CZ-EXP (CZ W1, ZA-8 de BC2; decisión 4 de Martin del 15-nov) · la descarga del export completo con step-up, parte
 * LIVIANA: la URL, el copy, la navegación y la variante en línea que usa `/suspendido`.
 *
 * Por qué hay dos archivos (este y `export-button.tsx`): Configuración pide el código con el modal de siempre
 * (`StepUpProvider` + `useStepUpAction`, components/account/step-up-modal.tsx), pero `/suspendido` es superficie
 * pública (C-F7, guard `tests/unit/public-surface-imports.test.ts`): no puede alcanzar `Modal` (→ framer-motion), ni
 * directo ni por un import transitivo. El brief decía «StepUpProvider también en /suspendido»; con el guard eso no
 * entra, así que ahí el mismo `TwoFactorChallenge` del modal se pinta EN LÍNEA debajo del botón (es el que usa
 * `/verificar-acceso`, otra superficie pública). Este archivo no importa nada con Modal/Toast/Drawer ([CZ-EXP-U5]); el
 * del modal importa de acá, nunca al revés.
 *
 * El flujo (igual en las dos variantes): clic → `confirmTenantExportStepUp` (solo `requireStepUp`) → si falta el código
 * se pide y se reintenta una vez → con `{ ok: true }` se navega a la ruta con un `<a download>` temporal (el navegador
 * baja el archivo en streaming, sin cargarlo entero en la pestaña, como el link de antes). La ruta vuelve a exigir el
 * step-up: el botón es UX, la barrera es la ruta (pegar la URL sin código → 403, [CZ-EXP2]).
 */
import { useState } from "react";
import dynamic from "next/dynamic";
import { Button } from "@/components/ui/button";
import { classifyStepUpError } from "@/lib/two-factor-logic";
import type { StepUpOptions } from "@/lib/two-factor-types";
import { confirmTenantExportStepUp } from "@/lib/tenant-export-stepup";

// Se carga recién cuando hay que pedir el código (como en el modal): no suma al first load de /suspendido.
const TwoFactorChallenge = dynamic(
  () => import("@/components/account/two-factor-challenge").then((m) => m.TwoFactorChallenge),
  { ssr: false }
);

export const EXPORT_ROUTE = "/api/consultorio/export";

/** `tenantId` va en la URL solo cuando el que monta el botón lo pasa (los consultorios bloqueados, /suspendido). */
export function exportHref(tenantId?: string | null): string {
  return tenantId ? `${EXPORT_ROUTE}?tenant=${encodeURIComponent(tenantId)}` : EXPORT_ROUTE;
}

export const EXPORT_COPY = {
  /** Contrato 35.4 (a), literal: por qué se pide el código. Va en el panel, en el modal y arriba del código en línea. */
  stepUpReason: "Te pedimos el código por seguridad clínica: el export incluye la historia clínica de todo el consultorio.",
  /**
   * = `STEP_UP_SETUP_REQUIRED` del modal (el «configurala» que ya existía; [CZ-EXP-U3] fija que no se separen). Se repite
   * en vez de importarlo porque importar step-up-modal traería el Modal a /suspendido.
   */
  setup: "Activá la verificación en dos pasos para hacer este cambio. Lo hacés en Seguridad de la cuenta.",
  /** El código se verificó pero la action lo vuelve a pedir: la cookie no quedó (= `STEP_UP_DIDNT_STICK` del modal). */
  didntStick: "No pudimos confirmar la verificación. Recargá la página y probá de nuevo.",
  failed: "No pudimos preparar la descarga. Revisá la conexión y probá de nuevo.",
  loadOptions: "No pudimos cargar tus métodos de verificación. Revisá la conexión.",
} as const;

/**
 * La action del paso previo. Import ESTÁTICO (INT-W1, [CZ-EXP-U6]): Next 14.2 no registra una action que el cliente solo
 * alcanza por `import()` (AUDIT:2333, CF-RT) y el botón habría dado «Failed to find Server Action» en prod. En el cliente
 * es solo la referencia (un id); la action carga `lib/session` recién al llamarla, así los render tests no lo arrastran.
 */
export async function confirmExportStepUp() {
  return confirmTenantExportStepUp();
}

/**
 * La «navegación» a la ruta: un `<a download>` temporal, el mismo mecanismo del link de antes (streaming del
 * navegador, la pestaña no se va). Con `window.location` un 429 o un 403 reemplazaría la pantalla por el texto plano.
 */
export function startExportDownload(href: string): void {
  const a = document.createElement("a");
  a.href = href;
  a.download = "";
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

type Ask = { kind: "setup" } | { kind: "step_up"; options: StepUpOptions | null; loadError: string | null };

/**
 * `/suspendido`: el botón con el código EN LÍNEA (sin modal; ver la cabecera). Mismo contrato que `useStepUpAction`:
 * `StepUpRequiredError` → pide el código y reintenta UNA vez; `TwoFactorSetupRequiredError` → el «configurala» con el
 * link a Seguridad (que vuelve acá con `?next=`); cualquier otro error → mensaje, nunca un throw al boundary.
 */
export function ExportButtonInline({
  tenantId,
  label,
  primary = true,
}: {
  tenantId?: string | null;
  label: string;
  primary?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);

  const loadOptions = () => {
    import("@/lib/two-factor")
      .then(({ getStepUpOptions }) => getStepUpOptions())
      .then((r) =>
        setAsk(r.ok ? { kind: "step_up", options: r.data, loadError: null } : { kind: "step_up", options: null, loadError: r.error })
      )
      .catch(() => setAsk({ kind: "step_up", options: null, loadError: EXPORT_COPY.loadOptions }));
  };

  // `afterCode`: es el reintento después de verificar. Si la action vuelve a pedir el código no se abre otro en loop.
  const go = async (afterCode: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await confirmExportStepUp();
      if (r.ok) {
        setAsk(null);
        startExportDownload(exportHref(tenantId));
      } else {
        setError(r.error);
      }
    } catch (err) {
      const k = classifyStepUpError(err);
      if (k?.kind === "setup") {
        setAsk({ kind: "setup" });
      } else if (k?.kind === "step_up" && !afterCode) {
        setAsk({ kind: "step_up", options: null, loadError: null });
        loadOptions();
      } else {
        setAsk(null);
        setError(k?.kind === "step_up" ? EXPORT_COPY.didntStick : EXPORT_COPY.failed);
      }
    } finally {
      setBusy(false);
    }
  };

  const securityHref =
    typeof window === "undefined"
      ? "/cuenta/seguridad"
      : `/cuenta/seguridad?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;

  return (
    <span style={{ display: "grid", gap: 8, marginTop: 10 }}>
      <Button
        type="button"
        variant={primary ? "primary" : "ghost"}
        size="md"
        block
        busy={busy}
        onClick={() => void go(false)}
        data-export-download={tenantId ?? ""}
        style={{ whiteSpace: "normal", textAlign: "center" }}
      >
        {label}
      </Button>
      {ask?.kind === "step_up" && (
        <span
          role="group"
          aria-label="Confirmá que sos vos"
          data-export-step-up
          style={{ display: "grid", gap: 10, padding: 14, borderRadius: "var(--r-md)", background: "var(--sky-50)" }}
        >
          <span style={{ fontSize: 13.5, lineHeight: 1.5, color: "var(--navy-700)" }}>{EXPORT_COPY.stepUpReason}</span>
          {ask.loadError ? (
            <span role="alert" style={{ color: "var(--danger-fg)", fontSize: 13 }}>
              {ask.loadError}
            </span>
          ) : ask.options ? (
            <TwoFactorChallenge
              purpose="step_up"
              methods={ask.options.methods}
              emailMasked={ask.options.emailMasked}
              submitLabel="Confirmar y descargar"
              onDone={() => void go(true)}
            />
          ) : (
            <span role="status" style={{ fontSize: 13, color: "var(--navy-500)" }}>
              Cargando…
            </span>
          )}
          <Button type="button" variant="ghost" onClick={() => setAsk(null)} style={{ justifySelf: "end" }}>
            Cancelar
          </Button>
        </span>
      )}
      {ask?.kind === "setup" && (
        <span role="alert" style={{ fontSize: 13.5, lineHeight: 1.5, color: "var(--navy-700)" }}>
          {EXPORT_COPY.setup}{" "}
          <a href={securityHref} style={{ fontWeight: 600 }}>
            Activarla
          </a>
        </span>
      )}
      {error && (
        <span role="alert" style={{ color: "var(--danger-fg)", fontSize: 13 }}>
          {error}
        </span>
      )}
    </span>
  );
}
