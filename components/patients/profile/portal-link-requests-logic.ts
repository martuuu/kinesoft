/**
 * PP-STAFF2 (W3; R1, fila 101): lógica pura de «Vincular» de la bandeja de pedidos de vínculo, fuera del componente
 * para el unit test (AGENTS §3). Sin React ni server: el componente le pasa el diálogo (`useConfirm`) y el envío
 * (`useSaveAction` + `resolvePortalLinkRequest`).
 */
import { PORTAL_LINK_REQUEST_COPY } from "@/lib/portal-link-requests-types";

export const LINK_REQUESTS_COPY = {
  title: "Pidió entrar al portal",
  region: "Pedidos de acceso al portal",
  accountEmail: "Cuenta que lo pide",
  patientEmail: "Email de la ficha",
  noPatientEmail: "(la ficha no tiene email)",
  mismatch: "El email no coincide con el de la ficha",
  booking: "Turno con el que lo intentó",
  link: "Vincular",
  dismiss: "Descartar",
  linked: "Cuenta vinculada al portal",
  dismissed: "Pedido descartado",
  cantLink: "Para vincular la cuenta hace falta acceso completo a este paciente (el profesional a cargo o el Titular).",
  readOnly: "Lo resuelve la recepción o el profesional a cargo.",
  confirmTitle: "Vincular una cuenta con otro email",
  confirmLabel: "Vincular igual",
} as const;

/** Texto del diálogo cuando los emails no coinciden: nombra los dos para que se vea a quién se le abre la ficha. */
export function mismatchConfirmMessage(accountEmail: string, patientEmail: string | null): string {
  const ficha = patientEmail ? `la ficha tiene ${patientEmail}` : "la ficha no tiene email";
  return (
    `${PORTAL_LINK_REQUEST_COPY.needsMismatchConfirm} La cuenta que lo pide es ${accountEmail} y ${ficha}. ` +
    "Si la vinculás, esa cuenta va a ver los turnos, pagos y documentos de este paciente en el portal."
  );
}

/** Lo que devolvió un envío de «Vincular»: hecho (ok o error ya mostrado) o el server pide confirmar el email. */
export type LinkSendResult = "done" | "needsConfirm";

/**
 * «Vincular» con la guarda del email (contrato de PP-W2-FIX, literal: con `emailMatches === false` se confirma y se
 * manda `confirmMismatch: true`; si el server igual vuelve `needsMismatchConfirm`, se pregunta y se reenvía):
 *  - emails distintos → se pregunta ANTES de llamar; «Cancelar» = no se manda nada;
 *  - emails iguales → se manda sin confirmar; si el server dice `needsConfirm` (la ficha cambió de email con la pantalla
 *    abierta), se pregunta en ese momento y, con OK, se reenvía con `confirmMismatch: true`.
 * Nunca se manda `confirmMismatch: true` sin que la persona haya dicho que sí en el diálogo.
 */
export async function linkWithMismatchGuard(args: {
  emailMatches: boolean;
  ask: () => Promise<boolean>;
  send: (confirmMismatch: boolean) => Promise<LinkSendResult>;
}): Promise<"sent" | "cancelled"> {
  if (!args.emailMatches) {
    if (!(await args.ask())) return "cancelled";
    await args.send(true);
    return "sent";
  }
  const first = await args.send(false);
  if (first !== "needsConfirm") return "sent";
  if (!(await args.ask())) return "cancelled";
  await args.send(true);
  return "sent";
}
