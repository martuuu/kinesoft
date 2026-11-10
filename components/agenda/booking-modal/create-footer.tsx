"use client";

import { Button } from "@/components/ui/button";
import { IconArrow } from "@/components/ui/icons";
import styles from "./booking-modal.module.css";

/**
 * CF5-M (§32): el pie del turno nuevo (G7: apilado, full-width, una sola primaria). Sale de `index.tsx` para poder
 * afirmar en un render test [CF5-M2] que el submit en vuelo se ve: antes el botón solo se deshabilitaba (sin
 * `aria-busy`) y con la red lenta parecía que el click no había entrado.
 *  - `busy`: ESTE botón está creando (la `key` `create` de `useSaveAction`) → «Creando…» + `aria-busy`.
 *  - `pending`: hay otra escritura en vuelo (un aviso de fuerza): deshabilita sin decir «Creando…» acá.
 */
export function CreateFooter({
  label,
  busy,
  pending,
  onCancel,
}: {
  /** `submitLabel(mode, count, busy)` («Crear turno», «Crear 6 sesiones», «Creando…»). */
  label: string;
  busy: boolean;
  pending: boolean;
  onCancel: () => void;
}) {
  return (
    <div className={styles.footer} data-drawer-footer="">
      <Button type="submit" variant="primary" busy={busy} disabled={pending} style={{ justifyContent: "center" }}>
        {label} <IconArrow size={12} />
      </Button>
      <Button type="button" variant="ghost" onClick={onCancel} disabled={pending} style={{ justifyContent: "center" }}>
        Cancelar
      </Button>
    </div>
  );
}
