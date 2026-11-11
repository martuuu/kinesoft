"use client";

/**
 * FC-3e1 (§24.7 «Inicio de la HC», FC-UI-D9) · Acción «Nueva ficha» ABAJO de 640 px.
 *
 * Por qué no el formulario inline también en mobile: a 390 px el formulario completo (tipo, título, turno,
 * diagnósticos, editor) empuja la primera ficha fuera de la pantalla, y lo que el profesional necesita ver al abrir
 * el paciente en el celular es la historia. Este botón abre `FichaDrawer` (en el teléfono, la ficha RÁPIDA de MB2-HC).
 * El Drawer NO vive acá: lo monta el inicio de la HC por `next/dynamic` (este archivo está en el first load y no puede
 * arrastrarlo, `hc-first-load-guard`).
 *
 * [MB2-HC · R-MB-18] Era una barra «Nueva ficha · Turno del…» con `position: sticky; bottom` (T4-Z, porque a 390 caía
 * abajo del pliegue): el sticky la corría hacia ARRIBA hasta la barra inferior y, con el hero arriba, quedaba encima del
 * buscador de la HC hasta scrollear. Ahora es el FAB extendido del área (`.k-fab`, como «Nuevo turno» y «Nuevo
 * paciente»; prototipo aprobado `design_source/mb2/ficha-390.html`): fijo sobre la barra inferior, sube sobre un toast,
 * se va con el teclado y `main` le reserva el lugar (globals.css, MB-1d), así no tapa ni el buscador ni la última ficha.
 * El turno que antes se leía en la barra lo dice el chip de la ficha rápida apenas abre; para el lector de pantalla
 * sigue en el `aria-describedby` del botón (QA 1 de FC-3e1). El borrador sin guardar se ve como un punto en el FAB.
 *
 * El turno que se anuncia es el mismo default que va a elegir el formulario (`pickDefaultComposerBooking`, FC-3c).
 */
import { useId } from "react";
import { IconPlus } from "@/components/ui/icons";
import { HC_HOME_COPY } from "@/components/fichas/fichas-copy";
import type { FichaBookingOption } from "@/components/fichas/fichas-ui-types";
import { bookingLabel } from "@/components/clinical-notes/clinical-notes-ui";
import { pickDefaultComposerBooking } from "@/lib/hc-composer-logic";
import styles from "./composer-bar.module.css";

/** El turno que el botón anuncia: el fijo (deep link) o el default del chip. Pura, con test. */
export function composerBarBooking(input: {
  candidates: readonly FichaBookingOption[];
  fixedBooking?: FichaBookingOption | null;
  viewerPractitionerId: string | null;
  now: Date;
}): FichaBookingOption | null {
  if (input.fixedBooking) return input.fixedBooking;
  const open = input.candidates.filter((b) => !b.hasLiveNote);
  if (open.length === 0) return null;
  try {
    return pickDefaultComposerBooking({ candidates: open, ownPractitionerId: input.viewerPractitionerId, now: input.now });
  } catch {
    // FC-3c todavía no la implementó: sin turno anunciado (el formulario hace lo mismo).
    return null;
  }
}

export type ComposerBarProps = {
  candidates: readonly FichaBookingOption[];
  fixedBooking?: FichaBookingOption | null;
  viewerPractitionerId: string | null;
  onOpen: () => void;
  /** Precarga del chunk de `FichaDrawer` (hover/foco/touchstart) para que abra sin esperar. */
  onPreload?: () => void;
  /** Hay un borrador sin guardar en el Drawer (se cerró sin guardar): el FAB lo marca con un punto. */
  dirty?: boolean;
  /** Envoltorio del FAB: el caller decide desde qué ancho se ve (evoluciones-view: < 640). */
  className?: string;
  /** Solo tests: reloj fijo. */
  now?: Date;
};

export function ComposerBar({
  candidates,
  fixedBooking = null,
  viewerPractitionerId,
  onOpen,
  onPreload,
  dirty = false,
  className,
  now,
}: ComposerBarProps) {
  const booking = composerBarBooking({ candidates, fixedBooking, viewerPractitionerId, now: now ?? new Date() });
  const label = bookingLabel(booking);
  const hintId = useId();
  const hint = dirty ? HC_HOME_COPY.draftDot : label;
  return (
    <span className={className}>
      <button
        type="button"
        className={`k-fab ${styles.fab}`}
        data-composer-bar=""
        onClick={onOpen}
        onPointerEnter={onPreload}
        onTouchStart={onPreload}
        onFocus={onPreload}
        aria-haspopup="dialog"
        // El turno (o «borrador sin guardar») es parte de lo que hace el botón: que el lector lo diga al enfocarlo.
        aria-describedby={hint ? hintId : undefined}
      >
        <IconPlus size={20} />
        <span>{HC_HOME_COPY.composerBar}</span>
        {dirty && <span className={styles.dot} aria-hidden="true" data-testid="composer-draft-dot" />}
      </button>
      {hint && (
        <span id={hintId} className="k-sr-only">
          {hint}
        </span>
      )}
    </span>
  );
}
