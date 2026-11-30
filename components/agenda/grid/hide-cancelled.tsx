"use client";

import { createContext, type CSSProperties, type ReactNode } from "react";
import type { BookingDTO } from "../agenda-utils";
import styles from "./hide-cancelled.module.css";

/**
 * [HF-HIDE] La X «No mostrar» de un turno CANCELADO en la agenda (pedido de Martin del 29-nov; M42e,
 * `hideCancelledBookingFromAgenda`). Esto es lo que entra al first load de /agenda (está a < 1 kB del tope de 180): el
 * contexto, la regla de cuándo se dibuja y el botón. La confirmación, la escritura (`useSaveAction` + la action) y su copy
 * van en un chunk aparte (`hide-cancelled-run.tsx`) que `AgendaClient` monta al tocar la X (y precarga en idle).
 *
 * Lo provee `AgendaClient` (como `BookingFlashContext`) para no pasar el handler por cada vista. Sin provider (tests,
 * otras pantallas que reusan la card) → `null` → sin X: el markup de siempre.
 */
export const AgendaHideContext = createContext<((b: BookingDTO) => void) | null>(null);

/** Copy de la X (la confirmación y el toast viven en `hide-cancelled-run.tsx`, fuera del first load). */
export const HIDE_COPY = { aria: "No mostrar en la agenda", tooltip: "No mostrar" } as const;

/**
 * El handler, si ESTE turno lleva X: cancelado y operable por el viewer (`canOperate` lo calcula el server con la misma
 * regla que la action; sin el campo, falla cerrado). Un turno vivo nunca tiene X.
 */
export function hideFor(
  hide: ((b: BookingDTO) => void) | null,
  b: Pick<BookingDTO, "status" | "canOperate">
): ((b: BookingDTO) => void) | null {
  return hide && b.status === "CANCELLED" && b.canOperate === true ? hide : null;
}

/**
 * Contenedor del turno + la X superpuesta (el turno es un <button>: la X no puede ir adentro). `style`/`className` =
 * lo que antes tenía el turno para ubicarse en su vista (el turno llena el contenedor). `place`: `corner` arriba a la
 * derecha (cards), `end` centrada al costado (líneas y filas). `stopPropagation`: tocar la X no abre el drawer. El
 * dibujo es el glifo «×» (sin SVG: cada byte del first load cuenta) y el nombre accesible va en `aria-label`.
 */
export function HideCancelledHost({
  b,
  hide,
  place = "corner",
  size,
  className,
  style,
  children,
}: {
  b: BookingDTO;
  hide: (b: BookingDTO) => void;
  place?: "corner" | "end";
  size?: "sm";
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div className={className ? `${styles.host} ${className}` : styles.host} style={style} data-hide-host>
      {children}
      <button
        type="button"
        className={styles.x}
        data-place={place}
        data-size={size}
        aria-label={HIDE_COPY.aria}
        title={HIDE_COPY.tooltip}
        onClick={(e) => {
          e.stopPropagation();
          hide(b);
        }}
      >
        ×
      </button>
    </div>
  );
}
