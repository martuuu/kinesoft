"use client";

import { Button } from "@/components/ui/button";
import { IconArrow } from "@/components/ui/icons";
import styles from "./booking-modal.module.css";
import type { CreateSummary } from "./create-summary";

/**
 * CF5-M (§32): el pie del turno nuevo (G7: apilado, full-width, una sola primaria). Sale de `index.tsx` para poder
 * afirmar en un render test [CF5-M2] que el submit en vuelo se ve: antes el botón solo se deshabilitaba (sin
 * `aria-busy`) y con la red lenta parecía que el click no había entrado.
 *  - `busy`: ESTE botón está creando (la `key` `create` de `useSaveAction`) → «Creando…» + `aria-busy`.
 *  - `pending`: hay otra escritura en vuelo (un aviso de fuerza): deshabilita sin decir «Creando…» acá.
 *
 * MB2-BOOK (C-MB2-SCR, prototipo aprobado): en el celular el pie es «resumen + Crear turno» fijo (la safe-area la pone
 * globals.css sobre `[data-drawer-footer]`); «Cancelar» se oculta bajo 768 (`.footerCancel`): la × del encabezado
 * cierra con el mismo aviso de cambios sin guardar. `summary` es solo texto (`aria-live`): no deshabilita nada.
 */
export function CreateFooter({
  label,
  busy,
  pending,
  onCancel,
  summary = null,
}: {
  /** `submitLabel(mode, count, busy)` («Crear turno», «Crear 6 sesiones», «Creando…»). */
  label: string;
  busy: boolean;
  pending: boolean;
  onCancel: () => void;
  /** `createSummary(...)`: la línea de arriba del botón en el celular. */
  summary?: CreateSummary | null;
}) {
  return (
    <div className={styles.footer} data-drawer-footer="">
      {summary && (
        // `<p>` y no `<div>`: [PF1-Z-F1] fija que entre el pie marcado y el submit no se cierre ningún div.
        <p className={styles.summary} aria-live="polite" data-tone={summary.tone}>
          <span className={summary.tone === "miss" ? styles.summaryMiss : undefined}>{summary.text}</span>
        </p>
      )}
      <Button type="submit" variant="primary" busy={busy} disabled={pending} style={{ justifyContent: "center" }}>
        {label} <IconArrow size={12} />
      </Button>
      <Button
        type="button"
        variant="ghost"
        onClick={onCancel}
        disabled={pending}
        className={styles.footerCancel}
        style={{ justifyContent: "center" }}
      >
        Cancelar
      </Button>
    </div>
  );
}
