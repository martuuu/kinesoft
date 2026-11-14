/**
 * BC2 W3 · U-PLAN (ADR-046, C-HCR6) · lo clínico de UNA sesión en Seguimiento, puro (sin React ni server).
 *
 * El server ya decide y nulifica (`getSessionDetail` → `clinical: SessionClinicalView`, `lib/sessions-types.ts`): lo que
 * no se ve viaja en `null`. Esto solo traduce esas banderas a qué pinta la pantalla, para no ofrecer lo que el server
 * va a rechazar ni mostrar un panel vacío que parezca «sin anotaciones» cuando en realidad son de otro profesional:
 *   - la parte operativa (cerrar, reprogramar, ejercicios sin nota) sigue para quien abre la sesión;
 *   - la clínica (anotaciones, RPE, notas de ejercicio) la escribe el equipo del plan o quien atendió la sesión sobre lo
 *     suyo (`writable`); con `visible` y sin `writable` (lee por el atajo del responsable) es solo lectura; sin ninguna
 *     de las dos, el panel no se pinta;
 *   - «Pendiente de confirmar» / «Confirmar»: la cargó un suplente y la confirma el responsable o alguien del equipo.
 * Separado de `seguimiento-model.ts` a propósito: ese archivo lo importa también el Resumen del perfil.
 */
import type { SessionClinicalView } from "@/lib/sessions-types";

export const SESSION_CLINICAL_UI_COPY = {
  pendingTag: "Pendiente de confirmar",
  confirm: "Confirmar",
  confirming: "Confirmando…",
  confirmed: "Sesión confirmada",
  /** Para quien puede confirmar (responsable o equipo). Sin nombre de quién la cargó (C-HCR4: sin autor). */
  pendingHintTeam: "La cargó un profesional que no es del equipo del plan. Revisala y confirmala.",
  /** Para el suplente que la cargó: él no se confirma a sí mismo. */
  pendingHintAuthor: "La confirma el responsable del plan o alguien del equipo.",
  readOnly: "Solo lectura: las anotaciones las edita el equipo del plan.",
  closeWithNotes: "Se marca como realizada con las anotaciones y el RPE que cargaste. Los ejercicios pendientes quedan como hechos.",
  closeWithoutNotes: "Se marca como realizada. Los ejercicios pendientes quedan como hechos.",
} as const;

/** Qué se hace con las anotaciones de la sesión (RPE + texto) y con las notas de los ejercicios. */
export type SessionClinicalMode = "edit" | "read" | "hidden";

export type SessionClinicalUi = {
  /** Panel «Anotaciones del profesional». */
  notes: SessionClinicalMode;
  /** «+ Nota» / «Editar nota» de cada ejercicio (D-HCR-4: la nota del ejercicio es clínica). */
  exerciseNotes: SessionClinicalMode;
  /**
   * El tag «Sin ficha» se calcula sobre los campos clínicos: si no se ven, vienen en `null` y el tag mentiría (el
   * server cuenta todo, C-HCR4). Solo con `visible`.
   */
  probeEvolution: boolean;
  /** «Registrar sesión» escribe lo clínico: solo con `writable`. */
  canRecord: boolean;
  /**
   * Cerrar la sesión manda la meta del panel solo si quien cierra la puede escribir. Quien solo la lee la tiene en el
   * borrador (no vacía) y el server rechaza el cierre «con texto» de alguien que no escribe (`closingMetaInTx`).
   */
  sendMetaOnClose: boolean;
  pending: boolean;
  canConfirm: boolean;
};

/** Lado seguro si el DTO no trae `clinical` (no debería: el tipo lo exige): nada clínico, nada que confirmar. */
const NOTHING: SessionClinicalView = { visible: false, writable: false, pendingConfirmation: false, canConfirm: false };

export function sessionClinicalUi(clinical: SessionClinicalView | null | undefined): SessionClinicalUi {
  const c = clinical ?? NOTHING;
  const mode: SessionClinicalMode = c.writable ? "edit" : c.visible ? "read" : "hidden";
  // «Pendiente de confirmar» viene del server solo con `visible`; el AND lo repite por si un DTO viejo lo trae suelto.
  const pending = c.visible && c.pendingConfirmation;
  return {
    notes: mode,
    exerciseNotes: mode,
    probeEvolution: c.visible,
    canRecord: c.writable,
    sendMetaOnClose: c.writable,
    pending,
    canConfirm: pending && c.canConfirm,
  };
}

/**
 * Quitar un ejercicio CON nota borra la nota (D-HCR-4 + C-HCR4): lo hace solo quien escribe lo clínico. Sin nota (o sin
 * poder verla) se ofrece igual: es operativo, y si la nota estaba oculta el server rechaza con copy genérica.
 */
export function canRemoveSessionExercise(ui: Pick<SessionClinicalUi, "exerciseNotes">, exerciseNotes: string | null): boolean {
  return ui.exerciseNotes === "edit" || !exerciseNotes;
}
