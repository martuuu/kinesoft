/**
 * CF5-U (§32, diseño UX §2) · claves y toasts de las acciones del equipo (`users-panel.tsx`). Puro, para el test
 * ([CF5-U1]).
 *
 * Por qué: antes la fila corría todo con UN `useTransition` (`run` propio, ~:282-289). Al cambiar un rol se
 * deshabilitaba la fila entera sin texto («¿tocó algo?») y, si salía bien, no se decía nada: el cambio aparecía cuando
 * llegaba el árbol revalidado, a veces segundos después. Ahora cada acción tiene su `key` (`useSaveAction`) y un toast
 * que confirma lo que pasó (§1d: confirmaciones con `useConfirm` que se cierran, borrar/suspender → toast).
 *
 * Toasts que dependen del resultado:
 * - Mail (link de contraseña, reenviar, link nuevo): el toast solo si el mail SALIÓ. Si no salió, la fila (o el modal
 *   de la invitación) ya muestra el motivo; un «Invitación reenviada» verde arriba de un «El mail no salió» se
 *   contradecía.
 * - Suspender con turnos futuros: el toast confirma y el aviso de la fila (que queda) dice qué hacer con los turnos.
 */
export const TEAM_ACTION_KEYS = [
  "role",
  "attends",
  "grant",
  "coOwner",
  "transfer",
  "suspend",
  "reactivate",
  "reset",
  "remove",
  "resend",
  "regen",
  "revoke",
  "invite",
] as const;

export type TeamActionKey = (typeof TEAM_ACTION_KEYS)[number];

/** Toast de éxito de cada acción. `who` = nombre visible (nunca el email, DIR-0). */
export const TEAM_TOAST = {
  role: "Rol actualizado",
  attends: (attends: boolean) => (attends ? "Listo: atendés pacientes" : "Listo: dejaste de atender pacientes"),
  grant: (given: boolean) => (given ? "Permiso dado" : "Permiso sacado"),
  coOwner: (who: string, next: boolean) => (next ? `${who} ahora es co-titular` : `${who} dejó de ser co-titular`),
  transfer: "Titularidad transferida",
  suspend: "Acceso suspendido",
  reactivate: "Acceso reactivado",
  reset: "Link para nueva contraseña enviado",
  remove: (who: string) => `${who} ya no está en el equipo`,
  resend: "Invitación reenviada",
  regen: "Link nuevo generado y enviado",
  revoke: "Invitación anulada",
  invite: "Invitación creada",
} as const;

/** Mail que salió (`sent`) → toast; si no, null (la fila / el modal muestran el motivo). */
export function emailToast(sent: boolean, title: string): string | null {
  return sent ? title : null;
}

/** Aviso que queda en la fila después de suspender: solo si quedan turnos futuros (el toast ya confirmó). */
export function suspendNotice(futureBookings: number): string | null {
  const n = futureBookings;
  if (n <= 0) return null;
  return `Tiene ${n} turno${n === 1 ? "" : "s"} futuro${n === 1 ? "" : "s"}: siguen agendados. Reasignalos o cancelalos si no los va a atender.`;
}

/**
 * Qué dice la fila mientras guarda. El selector de rol, los switches y el menú «⋯» no tienen un botón que pueda decir
 * «Guardando…», así que la fila lo dice con su texto (región viva) desde el clic: antes se deshabilitaba sin más.
 */
export const TEAM_BUSY_TEXT: Record<TeamActionKey, string> = {
  role: "Cambiando el rol…",
  attends: "Guardando…",
  grant: "Guardando el permiso…",
  coOwner: "Guardando…",
  transfer: "Transfiriendo…",
  suspend: "Suspendiendo el acceso…",
  reactivate: "Reactivando…",
  reset: "Mandando el link…",
  // BC4 ARC-U-CONF: la key sigue siendo "remove" pero la acción ahora archiva (`archiveMember`).
  remove: "Archivando…",
  resend: "Reenviando…",
  regen: "Generando el link…",
  revoke: "Anulando…",
  invite: "Creando…",
};

/** La acción en curso según `isBusy` del hook (la primera que da true), o null. */
export function activeTeamAction(isBusy: (key: string) => boolean): TeamActionKey | null {
  return TEAM_ACTION_KEYS.find((k) => isBusy(k)) ?? null;
}
