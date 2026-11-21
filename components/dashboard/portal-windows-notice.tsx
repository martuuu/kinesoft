"use client";

/**
 * [PP-STAFF1] R10 (E9) · aviso único en Inicio: «Configurá los plazos del portal».
 *
 * Al deploy de PP los plazos de cancelar y reprogramar del portal arrancan en NULL (apagados): los pacientes no se
 * autogestionan y ven «Escribile al consultorio». Martin le carga a TMP sus plazos; el resto de los consultorios ve este
 * aviso hasta prender alguno (`portalWindowsNeedSetup`) o descartarlo.
 *
 * Descartar = `dismissReminder` (la fila `DismissedReminder` del usuario, el mismo mecanismo que «Más tarde» del
 * recordatorio de altas) por `PORTAL_WINDOWS_NOTICE_HOURS` (30 días, el tope de la action): si a los 30 días sigue todo
 * apagado vuelve a aparecer una vez. Optimista: se esconde al tocar y, si el server rechaza, vuelve con el error
 * (`useSaveAction`, toast).
 *
 * Lo monta Inicio (dueño de `components/screens/dashboard-screen.tsx` + `lib/dashboard.ts`, handoff de PP-STAFF1): el
 * server decide si se muestra (`show`: con `tenant.sensitive`, plazos en NULL y sin descarte vigente); este componente
 * no lee nada.
 */
import { useState } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { useSaveAction } from "@/hooks/use-save-action";
import { dismissReminder } from "@/lib/notifications";
import { configTabHref } from "@/lib/path-hints";
// INT-W3: del módulo SIN zod (no de `portal-settings-logic`): medido, ese import sumaba ~31 kB al first load de Inicio.
import {
  PORTAL_WINDOWS_NOTICE_COPY as COPY,
  PORTAL_WINDOWS_NOTICE_HOURS,
  PORTAL_WINDOWS_NOTICE_KEY,
} from "@/lib/portal-windows-notice";

/**
 * Adónde lleva el aviso. GA SET-2X (§2.4, hogar `plazos`): los plazos del portal viven en «Cancelaciones, seña y
 * ausencias» (`politica#plazos`, C-SET9); antes en la tarjeta del portal de General (`general#portal-paciente`, que
 * queda como alias del cliente para los links viejos). Con `configTabHref` y no con `PATH_HINTS`: es el mismo módulo
 * (`lib/path-hints`), ya en el chunk de Inicio, y el botón no nombra el lugar.
 */
export const PORTAL_WINDOWS_NOTICE_HREF = configTabHref("politica", "plazos");

export function PortalWindowsNotice() {
  const [hidden, setHidden] = useState(false);
  const save = useSaveAction();
  if (hidden) return null;

  const dismiss = async () => {
    if (save.busy) return;
    setHidden(true);
    const out = await save.run(
      () => dismissReminder({ key: PORTAL_WINDOWS_NOTICE_KEY, hours: PORTAL_WINDOWS_NOTICE_HOURS }),
      { key: "portalNotice" }
    );
    if (out.kind === "rejected" || out.kind === "thrown") setHidden(false);
  };

  return (
    <section
      role="note"
      aria-labelledby="pp-portal-windows-title"
      data-portal-windows-notice=""
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 12,
        padding: "12px 14px",
        borderRadius: "var(--r-sm)",
        background: "var(--warn-bg)",
        border: "1px solid var(--warn-border)",
        color: "var(--warn-fg)",
      }}
    >
      <div style={{ flex: "1 1 260px", minWidth: 0 }}>
        <div id="pp-portal-windows-title" style={{ fontSize: 14, fontWeight: 700 }}>
          {COPY.setupTitle}
        </div>
        <div style={{ fontSize: 12.5, lineHeight: 1.45, marginTop: 2 }}>{COPY.setupBody}</div>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {/* INT-W3: `md` = 44 px de alto en todo tamaño (el `.k-btn` base mide 42): el audit de MB2 (`mb2-tap-audit`)
            no admite targets nuevos < 44 px en Inicio, que tenía 0. */}
        {/* C-SET6: enlace al hogar `plazos` (no lo cambia acá). */}
        <ButtonLink href={PORTAL_WINDOWS_NOTICE_HREF} variant="primary" size="md" data-set-link="plazos">
          {COPY.setupCta}
        </ButtonLink>
        <Button
          type="button"
          variant="ghost"
          size="md"
          onClick={() => void dismiss()}
          disabled={save.busy}
          busy={save.isBusy("portalNotice")}
        >
          {COPY.dismiss}
        </Button>
      </div>
    </section>
  );
}
