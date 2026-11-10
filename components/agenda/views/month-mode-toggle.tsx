"use client";

/**
 * CF5-MES (D-CF5-MES1/7, cf5-design-mes §4) — «Qué ver en el mes»: «Turnos» | «Carga».
 *
 * Un `radiogroup` de verdad (no dos botones con `aria-pressed`): es UNA elección entre dos, el lector anuncia
 * «1 de 2, seleccionado» y las flechas cambian el valor (patrón ARIA del radio). Roving tabindex: solo el elegido entra
 * en el orden de Tab; ←/→/↑/↓/Home/End eligen y mueven el foco al nuevo (con `nextRadioValue`, que ya está en el first
 * load de la agenda: no suma bytes al chunk).
 *
 * SIN hooks a propósito: el estado (modo, guardado optimista, rollback) lo tiene `MonthView`, y así el render test lo
 * puede invocar como función y disparar sus handlers reales sin jsdom. Sin animación de pastilla (cf5-design-mes §4):
 * con `reducedMotion` el estado final ya se ve entero.
 *
 * `onPrefetch`: pasar el mouse o el foco por el modo INACTIVO lo precarga (§3), así el cambio se siente instantáneo.
 */
import type { KeyboardEvent } from "react";
import { nextRadioValue } from "@/lib/agenda-client-state";
import { AGENDA_MONTH_MODES, type AgendaMonthMode } from "@/lib/agenda-month-types";
import styles from "./month-view.module.css";

export const MONTH_MODE_LABEL: Record<AgendaMonthMode, string> = { turnos: "Turnos", carga: "Carga" };

export type MonthModeToggleProps = {
  value: AgendaMonthMode;
  onChange: (mode: AgendaMonthMode) => void;
  onPrefetch?: (mode: AgendaMonthMode) => void;
};

export function MonthModeToggle({ value, onChange, onPrefetch }: MonthModeToggleProps) {
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const next = nextRadioValue(AGENDA_MONTH_MODES, value, e.key);
    if (next === null) return;
    e.preventDefault();
    if (next !== value) onChange(next);
    // El foco sigue a la elección (patrón radio): el botón nuevo ya existe, solo cambia su tabindex en el re-render.
    const group = e.currentTarget.parentElement;
    group?.querySelector<HTMLButtonElement>(`[data-month-mode="${next}"]`)?.focus();
  };
  return (
    <div role="radiogroup" aria-label="Qué ver en el mes" className={styles.modes} data-month-modes>
      {AGENDA_MONTH_MODES.map((m) => {
        const checked = m === value;
        return (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            data-month-mode={m}
            className={styles.mode}
            onClick={() => {
              if (!checked) onChange(m);
            }}
            onKeyDown={onKeyDown}
            onMouseEnter={checked ? undefined : () => onPrefetch?.(m)}
            onFocus={checked ? undefined : () => onPrefetch?.(m)}
          >
            {MONTH_MODE_LABEL[m]}
          </button>
        );
      })}
    </div>
  );
}
