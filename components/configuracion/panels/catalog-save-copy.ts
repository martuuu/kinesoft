/**
 * CF5-G (§32, diseño UX §1d) · el copy de los toasts de los catálogos de Configuración (obras sociales, servicios,
 * diagnósticos, sedes y salas) y del guardado de General. Antes el Modal/Drawer se cerraba sin decir nada: el
 * usuario no sabía si había guardado o si había cancelado. Regla §1d: Drawer o Modal que se cierra → toast; archivar →
 * toast. Lo que se edita en línea (General) dice «Guardado ✓» en el botón, sin toast.
 *
 * BC4 W3 (ARC-U-CONF, C-ARC3/C-ARC6, D-ARC-22): en la app nada se borra en duro. «Eliminar» pasó a «Archivar» en
 * servicios, obras sociales, diagnósticos propios, usuarios, excepciones, plantillas, «Mi agenda» y el alta; el toast
 * es «Movido a Archivados.» con [Deshacer] (= `restoreArchived` con el `archivedAt` que devolvió el archive* como CAS).
 * Se fueron `*Deleted` e `insurerDeleteToast`: `archiveInsurer` archiva siempre (antes la baja borraba o, con
 * pacientes, desactivaba) y el toast ya no depende de los pacientes.
 *
 * Puro (sin React): lo prueban `[CF5-G2]` y `[ARC-U-CONF1]` y lo importan los paneles.
 */
import { ARCHIVE_COPY } from "@/lib/archive-copy";
import type { ArchiveDone, ArchiveRef } from "@/lib/archive-types";

export const CATALOG_SAVE_COPY = {
  insurerCreated: "Obra social creada",
  insurerSaved: "Obra social guardada",
  serviceCreated: "Servicio creado",
  serviceSaved: "Servicio guardado",
  conditionCreated: "Diagnóstico creado",
  conditionSaved: "Diagnóstico guardado",
} as const;

/** Lo que dice el botón de archivar mientras corre (la fila o el drawer). */
export const ARCHIVE_BUSY_TEXT = "Archivando…";
/** W3-REV-5: «Archivar servicio» mientras cuenta los turnos futuros que avisa el confirm (lectura previa). */
export const IMPACT_BUSY_TEXT = "Revisando…";

/**
 * Toast de archivar con [Deshacer] (D-ARC-22: en las listas de Configuración; en `/agenda` no). `onUndo` lo corre el
 * componente que SIGUE montado (el panel, no la fila ni el drawer que se van con la revalidación).
 */
export function archivedToast(onUndo: () => void): { title: string; action: { label: string; onClick(): void } } {
  return { title: ARCHIVE_COPY.archivedToast, action: { label: ARCHIVE_COPY.undo, onClick: onUndo } };
}

/** El ref del [Deshacer]: el `archivedAt` que devolvió el archive* viaja como CAS (otro que ya lo restauró → copy). */
export function undoRefOf(done: ArchiveDone): ArchiveRef {
  return { kind: done.kind, id: done.id, expectedArchivedAt: done.archivedAt };
}

/**
 * El `useConfirm` de archivar: el copy del brief («Se mueve a Archivados, en Configuración. Lo podés restaurar.») y
 * «Archivar», sin tono de peligro (se restaura). `extra` va antes (p. ej. los turnos futuros de un servicio).
 */
export function archiveConfirm(
  title: string,
  extra?: string | null
): { title: string; message: string; confirmLabel: string } {
  return {
    title,
    message: extra ? `${extra} ${ARCHIVE_COPY.confirmArchive}` : ARCHIVE_COPY.confirmArchive,
    confirmLabel: ARCHIVE_COPY.archiveAction,
  };
}

/** D-ARC-7: un servicio con turnos futuros vivos se archiva igual; el confirm dice cuántos (y que siguen). */
export function serviceFutureBookingsLine(futureBookings: number): string | null {
  const n = futureBookings;
  if (!Number.isFinite(n) || n <= 0) return null;
  return n === 1 ? "Tiene 1 turno futuro: sigue en la agenda." : `Tiene ${n} turnos futuros: siguen en la agenda.`;
}

/**
 * Los stale de servicios («Otra persona cambió este servicio…»): el de guardar (`SERVICES_COPY.stale`) y el de archivar
 * (`SERVICES_COPY.staleArchive`, INT-W3). Con cualquiera de los dos el drawer refresca la página (la action no
 * revalidó). Se compara por prefijo para no traer `lib/services-types` a este módulo (lo importa `/onboarding`).
 */
export function isServiceStaleMessage(message: string): boolean {
  return message.startsWith("Otra persona cambió este servicio");
}

/**
 * W2-REV-6 (ARC-SVC-H3): `listServices()` trae también los archivados (los turnos y planes viejos los muestran). Los
 * pickers de Planes y Plantillas no los ofrecen, salvo el que el plan o la plantilla YA tenían al abrir (un plan viejo
 * con servicio archivado lo sigue mostrando; el alta igual lo rechaza con `ARCHIVE_COPY.serviceArchived`).
 */
export function pickableServices<T extends { id: string; archived?: boolean }>(
  rows: ReadonlyArray<T>,
  currentId: string | null | undefined
): T[] {
  return rows.filter((s) => !s.archived || s.id === currentId);
}
